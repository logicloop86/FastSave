// 页面脚本抓到解密密钥后，立刻交给后台。必须在页面自己的请求发出前装好。
window.addEventListener('message', event => {
  const data = event.data;
  if (!data || data.source !== 'fastsave-wx' || event.source !== window) return;
  if (!data.url || !data.decodeKey) return;
  chrome.runtime.sendMessage({ type: 'wx-key', url: String(data.url), decodeKey: String(data.decodeKey) }).catch(() => {});
});
