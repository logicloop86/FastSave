// 监听网络请求，记录每个标签页出现过的媒体地址
const KEY = 'dl_media';
let mediaQueue = Promise.resolve();

async function load() {
  const s = await chrome.storage.session.get(KEY);
  return s[KEY] || {};
}
async function save(map) {
  await chrome.storage.session.set({ [KEY]: map });
}

// 多个音视频响应可能同时到达，串行更新避免覆盖彼此的抓取结果。
function withMediaStore(action) {
  const pending = mediaQueue.then(async () => action(await load()));
  mediaQueue = pending.catch(() => {});
  return pending;
}

// 扩展名只是线索：大量站点的视频地址没有后缀（/video?id=xxx、videoplayback?...），
// 真正靠谱的是响应头的 content-type，所以两套规则都要认
const MEDIA_RE = /\.(m3u8|mpd|mp4|webm|m4v|m4a|mp3|flac|aac|flv|mkv|mov)(\?|$|#)/i;
const FRAG_RE = /\.(ts|m4s)(\?|$|#)/i;
// 网页里的按钮音效、加载提示音通常只有几 KB：这种「音频」绝不能当成视频交给下载器
const MIN_AUDIO = 32 * 1024;

function isMediaType(ct) {
  if (!ct) return false;
  const t = ct.toLowerCase();
  return t.startsWith('video/') || t.startsWith('audio/') ||
    t.includes('mpegurl') || t.includes('dash+xml');
}

function kindOf(url, ct) {
  const t = (ct || '').toLowerCase();
  if (/mpegurl|dash\+xml/i.test(t) || /\.(m3u8|mpd)(\?|$|#)/i.test(url)) return 'stream';
  if (t.startsWith('video/') || /\.(mp4|webm|m4v|mkv|mov|flv)(\?|$|#)/i.test(url)) return 'video';
  if (t.startsWith('audio/') || /\.(m4a|mp3|flac|aac|opus|wav)(\?|$|#)/i.test(url)) return 'audio';
  return 'other';
}

// 排序时用整条记录：流 > 视频 > 音频，体积只做同档内的次要因子
function score(item) {
  const { url, size, ct, kind } = item;
  if (kind === 'stream' || /mpegurl|dash\+xml/i.test(ct || '')) return 100000 + (size || 0) / 1e9;
  if (kind === 'video' || /^video\//i.test(ct || '')) return 1000 + (size || 0) / 1e9;
  if (kind === 'audio' || /^audio\//i.test(ct || '')) return 10 + (size || 0) / 1e9;
  return 1;
}

chrome.webRequest.onResponseStarted.addListener(async (d) => {
  try {
    if (d.tabId < 0 || d.statusCode < 200 || d.statusCode >= 300) return;
    // YouTube 的音、画分轨通过视频 ID 交给解析器，不能当作独立视频下载。
    const host = new URL(d.url).hostname;
    if (host === 'googlevideo.com' || host.endsWith('.googlevideo.com')) return;
    // ts / m4s 是 HLS、DASH 的切片，记下来只会让用户下一堆碎片，直接不记
    if (FRAG_RE.test(d.url)) return;
    let size = 0;
    let ct = '';
    for (const h of d.responseHeaders || []) {
      const name = h.name.toLowerCase();
      if (name === 'content-length') size = parseInt(h.value, 10) || 0;
      if (name === 'content-type') ct = h.value || '';
    }
    if (!MEDIA_RE.test(d.url) && !isMediaType(ct) && d.type !== 'media') return;
    const kind = kindOf(d.url, ct);
    // 几 KB 的音频是页面音效，不是用户要下的东西
    if (kind === 'audio' && size > 0 && size < MIN_AUDIO) return;
    const firstSeen = await withMediaStore(async map => {
      const list = map[d.tabId] || [];
      const duplicate = list.findIndex(x => x.url === d.url && x.frameId === d.frameId && x.documentId === d.documentId);
      if (duplicate >= 0) list.splice(duplicate, 1);
      list.push({ url: d.url, size, ct, kind, frameId: d.frameId, documentId: d.documentId, ts: Date.now() });
      map[d.tabId] = list.slice(-30);
      await save(map);
      return duplicate < 0;
    });
    if (firstSeen && kind !== 'other') {
      await fetch('http://127.0.0.1:17890/sniff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-DL-Token': 'fastsave-local' },
        body: JSON.stringify({ src: d.url, pageUrl: /^https?:\/\//i.test(d.initiator || '') ? d.initiator : '' }),
      });
    }
  } catch (e) {}
}, { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object', 'sub_frame'] }, ['responseHeaders']);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'get-media') {
    const tabId = sender.tab ? sender.tab.id : -1;
    withMediaStore(map => {
      const cutoff = Date.now() - 15 * 60 * 1000;
      return (map[tabId] || []).filter(item => item.ts >= cutoff &&
        item.frameId === sender.frameId && item.documentId === sender.documentId)
        .sort((a, b) => score(b) - score(a) || b.ts - a.ts);
    }).then(list => sendResponse({ list }), () => sendResponse({ list: [] }));
    return true;
  }
  // 点「下载」→ 交给主程序（17899 单实例端口），主程序会弹到前台并直接开下
  if (msg && msg.type === 'grab') {
    grab(msg).then(sendResponse);
    return true;
  }
});

async function grab(msg) {
  const body = JSON.stringify({
    pageUrl: (msg.pageUrl || '').slice(0, 4000),
    src: (msg.src || '').slice(0, 4000),
    title: (msg.title || '').slice(0, 500),
  });
  const deadline = Date.now() + (msg.waitForApp ? 20000 : 0);
  while (true) {
    try {
      const res = await fetch('http://127.0.0.1:17899/grab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      return await res.json();
    } catch (error) {
      if (Date.now() >= deadline) {
        return { ok: false, error: '连不上 FastSave，请确认程序已安装并允许浏览器打开它' };
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}

chrome.tabs.onRemoved.addListener(id => {
  withMediaStore(async map => {
    delete map[id];
    await save(map);
  }).catch(() => {});
});
