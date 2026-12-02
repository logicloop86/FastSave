// 跑在视频号页面自己的环境里。播放地址和解密密钥在同一次接口响应中，
// 只抓到地址时，下下来的 mp4 开头是乱码。
(function () {
  if (window.__fastsaveWxHook) return;
  window.__fastsaveWxHook = true;

  function absolute(url) {
    try { return new URL(url, location.href).href; } catch (e) { return ''; }
  }

  function publish(url, key) {
    const href = absolute(url);
    const text = String(key == null ? '' : key).trim();
    if (!href || !/^\d{1,20}$/.test(text)) return;
    const urls = [href];
    try {
      const parsed = new URL(href);
      if (parsed.hostname === 'wxapp.tc.qq.com') {
        parsed.hostname = 'finder.video.qq.com';
        parsed.protocol = 'https:';
        urls.push(parsed.href);
      }
    } catch (e) {}
    for (const item of urls) {
      window.postMessage({ source: 'fastsave-wx', url: item, decodeKey: text }, '*');
    }
  }

  function walk(node, depth) {
    if (!node || typeof node !== 'object' || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    const key = node.decodeKey ?? node.decode_key ?? node.decodekey;
    const token = typeof node.urlToken === 'string' ? node.urlToken : (typeof node.url_token === 'string' ? node.url_token : '');
    for (const name of ['url', 'videoUrl', 'fullUrl', 'mediaUrl', 'playUrl']) {
      const value = node[name];
      if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) continue;
      publish(value, key);
      if (!token) continue;
      const extra = token.replace(/^[?&]/, '');
      const joiner = value.includes('?') ? '&' : '?';
      publish(value + joiner + extra, key);
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') walk(value, depth + 1);
    }
  }

  function inspect(text) {
    if (!text || text.length > 8000000 || !/decode[_]?[Kk]ey|videoUrl|stodownload/.test(text)) return;
    try { walk(JSON.parse(text), 0); } catch (e) {}
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function () {
      return originalFetch.apply(this, arguments).then(response => {
        try { response.clone().text().then(inspect).catch(() => {}); } catch (e) {}
        return response;
      });
    };
  }

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__fastsaveUrl = url;
    return originalOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    this.addEventListener('load', () => {
      try { inspect(typeof this.responseText === 'string' ? this.responseText : ''); } catch (e) {}
    });
    return originalSend.apply(this, arguments);
  };
})();
