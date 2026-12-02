// 监听网络请求，记录每个标签页出现过的媒体地址
const KEY = 'dl_media';
const wxKeys = new Map();

function rememberWxKey(url, decodeKey) {
  const key = String(decodeKey || '').trim();
  if (!url || !/^\d{1,20}$/.test(key)) return;
  wxKeys.set(url, key);
  try {
    const enc = new URL(url).searchParams.get('encfilekey');
    if (enc) wxKeys.set('enc:' + enc, key);
  } catch (e) {}
}

function wxKeyFor(url) {
  if (wxKeys.has(url)) return wxKeys.get(url);
  try {
    const enc = new URL(url).searchParams.get('encfilekey');
    if (enc && wxKeys.has('enc:' + enc)) return wxKeys.get('enc:' + enc);
  } catch (e) {}
  return '';
}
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
      list.push({ url: d.url, size, ct, kind, frameId: d.frameId, documentId: d.documentId, ts: Date.now(), decodeKey: wxKeyFor(d.url) });
      map[d.tabId] = list.slice(-30);
      await save(map);
      return duplicate < 0;
    });
    if (firstSeen && kind !== 'other') {
      await fetch('http://127.0.0.1:17890/sniff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-DL-Token': 'fastsave-local' },
        body: JSON.stringify({
          src: d.url,
          pageUrl: /^https?:\/\//i.test(d.initiator || '') ? d.initiator : '',
          decodeKey: wxKeyFor(d.url),
        }),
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
        .sort((a, b) => score(b) - score(a) || b.ts - a.ts)
        .map(item => ({ ...item, decodeKey: item.decodeKey || wxKeyFor(item.url) }));
    }).then(list => sendResponse({ list }), () => sendResponse({ list: [] }));
    return true;
  }
  // 点「下载」→ 交给主程序（17899 单实例端口），主程序会弹到前台并直接开下
  if (msg && msg.type === 'wx-key') {
    rememberWxKey(msg.url, msg.decodeKey);
    return;
  }
  if (msg && msg.type === 'grab') {
    grab(msg).then(sendResponse);
    return true;
  }
  if (msg && msg.type === 'claim-download') {
    rememberClaim(msg.url);
    return;
  }
  if (msg && msg.type === 'release-download') {
    forgetClaim(msg.url);
    return;
  }
  if (msg && msg.type === 'allow-browser-download') {
    bypassDownloadUntil = Date.now() + 4000;
  }
});

async function grab(msg) {
  const body = JSON.stringify({
    pageUrl: (msg.pageUrl || '').slice(0, 4000),
    src: (msg.src || '').slice(0, 4000),
    title: (msg.title || '').slice(0, 500),
    prefer: msg.prefer === 'src' ? 'src' : '',
    decodeKey: msg.decodeKey || wxKeyFor(msg.src || ''),
  });
  const deadline = Date.now() + ((msg.waitForApp || msg.launch) ? 20000 : 1500);
  let triedLaunch = false;
  while (true) {
    try {
      const res = await fetch('http://127.0.0.1:17899/grab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      const data = await res.json();
      if (data && data.ok) return data;
      if (Date.now() >= deadline) return data;
    } catch (error) {
      // 右键菜单和浏览器下载发生在 service worker 里，没有页面可以点 fastsave://。
      // 拉起协议之后继续等主程序起来，再把同一条地址补交给它。
      if (msg.launch && !triedLaunch) {
        triedLaunch = true;
        await openProtocol(msg);
      }
      if (Date.now() >= deadline) {
        return { ok: false, error: '连不上 FastSave，请确认程序已安装并允许浏览器打开它' };
      }
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}

function toastTab(tabId, text) {
  if (tabId == null || tabId < 0 || !text) return;
  chrome.tabs.sendMessage(tabId, { type: 'toast', text }).catch(() => {});
}

async function openProtocol(msg) {
  const query = new URLSearchParams({
    pageUrl: msg.pageUrl || '',
    src: msg.src || '',
    title: (msg.title || '').slice(0, 500),
    prefer: msg.prefer === 'src' ? 'src' : '',
    decodeKey: msg.decodeKey || wxKeyFor(msg.src || ''),
  });
  try {
    const tab = await chrome.tabs.create({ url: 'fastsave://grab?' + query.toString(), active: false });
    if (tab && tab.id != null) setTimeout(() => chrome.tabs.remove(tab.id).catch(() => {}), 1500);
    return true;
  } catch (e) {
    return false;
  }
}

const claimedDownloads = new Map();
let bypassDownloadUntil = 0;

function canonicalUrl(url) {
  const raw = (url || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw);
    u.hash = '';
    return u.href;
  } catch (e) {
    return raw;
  }
}

function rememberClaim(url) {
  const key = canonicalUrl(url);
  if (key) claimedDownloads.set(key, Date.now() + 10000);
}

function forgetClaim(url) {
  const key = canonicalUrl(url);
  if (key) claimedDownloads.delete(key);
}

function downloadClaimed(url) {
  const key = canonicalUrl(url);
  if (!key) return false;
  const until = claimedDownloads.get(key) || 0;
  if (until < Date.now()) {
    claimedDownloads.delete(key);
    return false;
  }
  return true;
}

function usableHttp(url) {
  return /^https?:\/\//i.test(url || '');
}

function urlFromSelection(text) {
  const match = (text || '').trim().match(/^(?:https?:\/\/|magnet:\?)\S+/i);
  return match ? match[0].replace(/[),.;，。；]+$/, '') : '';
}

function youtubePage(page) {
  let host = '';
  try { host = new URL(page).hostname.toLowerCase(); } catch (e) { return false; }
  return ['youtube.com', 'youtu.be', 'youtube-nocookie.com'].some(domain => host === domain || host.endsWith('.' + domain));
}

function menuTarget(info, tab) {
  const page = info.pageUrl || (tab && tab.url) || '';
  const title = (tab && tab.title) || '';
  const id = info.menuItemId === 'fastsave-root' ? menuIdFor(info) : info.menuItemId;
  if (id === 'fastsave-link') {
    if (/^magnet:\?/i.test(info.linkUrl || '') || usableHttp(info.linkUrl)) {
      return { pageUrl: page, src: info.linkUrl, title, prefer: 'src' };
    }
    return null;
  }
  if (id === 'fastsave-image') {
    if (!usableHttp(info.srcUrl)) return null;
    return { pageUrl: page, src: info.srcUrl, title, prefer: 'src' };
  }
  if (id === 'fastsave-media') {
    if (youtubePage(page) && usableHttp(page)) return { pageUrl: page, src: '', title };
    if (usableHttp(info.srcUrl)) return { pageUrl: page, src: info.srcUrl, title, prefer: 'src' };
    if (usableHttp(page)) return { pageUrl: page, src: '', title };
    return null;
  }
  if (id === 'fastsave-selection') {
    const picked = urlFromSelection(info.selectionText);
    if (!picked) return null;
    return { pageUrl: page, src: picked, title, prefer: 'src' };
  }
  if (id === 'fastsave-page' && usableHttp(page)) {
    return { pageUrl: page, src: '', title };
  }
  return null;
}

function menuIdFor(info) {
  if (/^magnet:\?/i.test(info.linkUrl || '') || usableHttp(info.linkUrl)) return 'fastsave-link';
  if (info.mediaType === 'image' && usableHttp(info.srcUrl)) return 'fastsave-image';
  if (info.mediaType === 'video' || info.mediaType === 'audio') return 'fastsave-media';
  if (urlFromSelection(info.selectionText)) return 'fastsave-selection';
  if (usableHttp(info.pageUrl)) return 'fastsave-page';
  return '';
}

const MENU_CONTEXTS = ['page', 'link', 'selection', 'image', 'video', 'audio'];
const MENU_ITEMS = [
  { id: 'fastsave-root', title: '使用 FastSave 下载', contexts: MENU_CONTEXTS },
  { id: 'fastsave-link', parentId: 'fastsave-root', title: '下载链接', contexts: ['link'] },
  { id: 'fastsave-media', parentId: 'fastsave-root', title: '下载媒体', contexts: ['video', 'audio'] },
  { id: 'fastsave-image', parentId: 'fastsave-root', title: '下载图片', contexts: ['image'] },
  { id: 'fastsave-selection', parentId: 'fastsave-root', title: '下载选中链接', contexts: ['selection'] },
  { id: 'fastsave-page', parentId: 'fastsave-root', title: '下载此页', contexts: MENU_CONTEXTS },
];

function createMenus() {
  const pages = ['http://*/*', 'https://*/*'];
  const [root, ...children] = MENU_ITEMS;
  chrome.contextMenus.create({ ...root, documentUrlPatterns: pages }, () => {
    void chrome.runtime.lastError;
    for (const item of children) {
      chrome.contextMenus.create({ ...item, documentUrlPatterns: pages }, () => void chrome.runtime.lastError);
    }
  });
}

function installMenus() {
  chrome.contextMenus.removeAll(() => createMenus());
}

function onMenuClick(info, tab) {
  const target = menuTarget(info, tab);
  if (!target) {
    toastTab(tab && tab.id, info.menuItemId === 'fastsave-selection' ? '选中的文字不是链接' : '没有可用的下载链接');
    return;
  }
  if (target.prefer === 'src') rememberClaim(target.src);
  grab({ ...target, launch: true }).then(result => {
    const ok = result && result.ok;
    if (!ok && target.src) forgetClaim(target.src);
    toastTab(tab && tab.id, ok ? '已交给 FastSave 下载' : ((result && result.error) || '连不上 FastSave，请确认程序已安装并允许浏览器打开它'));
  });
}

function leaveInBrowser(item) {
  const mime = String(item.mime || '').toLowerCase().split(';')[0].trim();
  // 普通网页和“图片另存为”仍留给浏览器；真正的附件下载继续交给 FastSave。
  return mime === 'text/html' || mime === 'application/xhtml+xml' || mime.startsWith('image/');
}

async function onBrowserDownload(item) {
  try {
    if (!item || item.byExtensionId || item.state === 'complete') return;
    if (bypassDownloadUntil > Date.now()) {
      bypassDownloadUntil = 0;
      return;
    }
    const url = item.finalUrl || item.url || '';
    if (!usableHttp(url)) return;
    // 点击时已经交给 FastSave 的，等主程序确认收到后再取消浏览器里的那一份。
    const claimed = downloadClaimed(item.url) || downloadClaimed(item.finalUrl);
    if (!claimed && leaveInBrowser(item)) return;
    const name = String(item.filename || '').split(/[\\/]/).pop();
    const result = await grab({
      pageUrl: item.referrer || '',
      src: url,
      title: name || '',
      prefer: 'src',
      launch: !claimed,
      waitForApp: true,
    });
    if (!result || !result.ok) return;
    await chrome.downloads.cancel(item.id);
    await chrome.downloads.erase({ id: item.id });
  } catch (e) {}
}

// 安装或更新时整表重建。平时服务工作者被唤醒不要 removeAll：
// 右键菜单画出来之前会被清掉，页面上就看不到 FastSave。
chrome.runtime.onInstalled.addListener(installMenus);
createMenus();
chrome.contextMenus.onClicked.addListener(onMenuClick);
if (chrome.downloads && chrome.downloads.onCreated) {
  chrome.downloads.onCreated.addListener(onBrowserDownload);
}

chrome.tabs.onRemoved.addListener(id => {
  withMediaStore(async map => {
    delete map[id];
    await save(map);
  }).catch(() => {});
});
