// 监听网络请求，记录每个标签页出现过的媒体地址
const KEY = 'dl_media';

async function load() {
  const s = await chrome.storage.session.get(KEY);
  return s[KEY] || {};
}
async function save(map) {
  await chrome.storage.session.set({ [KEY]: map });
}

// 扩展名只是线索：大量站点的视频地址没有后缀（/video?id=xxx、videoplayback?...），
// 真正靠谱的是响应头的 content-type，所以两套规则都要认
const MEDIA_RE = /\.(m3u8|mpd|mp4|webm|m4v|m4a|mp3|flac|aac|flv|mkv|mov)(\?|$|#)/i;
const FRAG_RE = /\.(ts|m4s)(\?|$|#)/i;

function isMediaType(ct) {
  if (!ct) return false;
  const t = ct.toLowerCase();
  return t.startsWith('video/') || t.startsWith('audio/') ||
    t.includes('mpegurl') || t.includes('dash+xml');
}

function score(url, size, ct) {
  if (/\.(m3u8|mpd)(\?|$|#)/i.test(url) || /mpegurl|dash\+xml/i.test(ct || '')) return 100000 + (size || 0) / 1e9;
  if (/\.(mp4|webm|m4v|mkv|mov)(\?|$|#)/i.test(url) || /^video\//i.test(ct || '')) return 1000 + (size || 0) / 1e9;
  if (/^audio\//i.test(ct || '') || /\.(m4a|mp3|flac|aac)(\?|$|#)/i.test(url)) return 10 + (size || 0) / 1e9;
  return 1;
}

chrome.webRequest.onResponseStarted.addListener(async (d) => {
  try {
    if (d.tabId < 0) return;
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
    const map = await load();
    const list = map[d.tabId] || [];
    if (list.some(x => x.url === d.url)) return; // 同一地址只留一条，别让轮询请求把列表挤爆
    list.push({ url: d.url, size, ct, ts: Date.now() });
    map[d.tabId] = list.slice(-30);
    await save(map);
  } catch (e) {}
}, { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other', 'object', 'sub_frame'] }, ['responseHeaders']);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'get-media') {
    const tabId = sender.tab ? sender.tab.id : -1;
    load().then(map => {
      const list = (map[tabId] || []).slice().sort((a, b) => score(b.url, b.size, b.ct) - score(a.url, a.size, a.ct));
      sendResponse({ list });
    });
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
  try {
    const res = await fetch('http://127.0.0.1:17899/grab', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: '连不上 FastSave（把程序打开再点一次）' };
  }
}

chrome.tabs.onRemoved.addListener(async (id) => {
  const map = await load();
  delete map[id];
  await save(map);
});
