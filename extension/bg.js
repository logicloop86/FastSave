// 监听网络请求，记录每个标签页出现过的媒体地址
const KEY = 'dl_media';

async function load() {
  const s = await chrome.storage.session.get(KEY);
  return s[KEY] || {};
}
async function save(map) {
  await chrome.storage.session.set({ [KEY]: map });
}

const MEDIA_RE = /\.(m3u8|mpd|mp4|webm|m4v|m4a|mp3|flv|ts)(\?|$)/i;

function score(url, size) {
  if (/\.(m3u8|mpd)(\?|$)/i.test(url)) return 100000 + (size || 0) / 1e9;
  if (/\.(mp4|webm|m4v)(\?|$)/i.test(url)) return 1000 + (size || 0) / 1e9;
  if (/\.(m4a|mp3|flv|ts)(\?|$)/i.test(url)) return 10 + (size || 0) / 1e9;
  return 1;
}

chrome.webRequest.onResponseStarted.addListener(async (d) => {
  try {
    if (d.tabId < 0 || !MEDIA_RE.test(d.url)) return;
    let size = 0;
    for (const h of d.responseHeaders || []) {
      if (h.name.toLowerCase() === 'content-length') size = parseInt(h.value, 10) || 0;
    }
    const map = await load();
    const list = map[d.tabId] || [];
    list.push({ url: d.url, size, ts: Date.now() });
    map[d.tabId] = list.slice(-40);
    await save(map);
  } catch (e) {}
}, { urls: ['<all_urls>'] }, ['responseHeaders']);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'get-media') {
    const tabId = sender.tab ? sender.tab.id : -1;
    load().then(map => {
      const list = (map[tabId] || []).slice().sort((a, b) => score(b.url, b.size) - score(a.url, a.size));
      sendResponse({ list });
    });
    return true;
  }
});

chrome.tabs.onRemoved.addListener(async (id) => {
  const map = await load();
  delete map[id];
  await save(map);
});
