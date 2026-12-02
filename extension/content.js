(function () {
  // 统一交给后台 service worker 去发本地请求：扩展页面不受页面 CORS / https→http 混内容限制，
  // 而且 17899 是主程序的单实例端口，能把窗口弹到前台并直接开始下载。
  const attached = new WeakSet();
  const shadowRoots = new Set();
  const buttons = new Map();
  let hoverVideo = null;
  let hoverRect = null;
  let pointer = { x: -1, y: -1 };
  let hideTimer = 0;
  let lastHit = 0;

  // 这些站点把页面地址交给 yt-dlp。播放器里的 CDN 地址经常只有画面、没有声音，或者只是预览。
  const PAGE_FIRST = ['youtube.com', 'youtu.be', 'bilibili.com', 'b23.tv', 'douyin.com', 'iesdouyin.com',
    'xiaohongshu.com', 'xhslink.com', 'ixigua.com', 'weibo.com', 'tiktok.com', 'vimeo.com', 'twitch.tv',
    'twitter.com', 'x.com', 'instagram.com', 'facebook.com', 'dailymotion.com', 'acfun.cn', 'douyu.com',
    'huya.com', 'youku.com', 'iqiyi.com', 'v.qq.com', 'sohu.com', 'pearvideo.com', 'cctv.com'];
  // 微信视频号和快手还没有页面提取器，只能抓正在播放的地址。
  const SNIFF_SITES = ['kuaishou.com', 'gifshow.com', 'weixin.qq.com'];
  const VIDEO_SITES = PAGE_FIRST.concat(SNIFF_SITES);

  function hostIn(list) {
    const h = (location.hostname || '').toLowerCase();
    return list.some(x => h === x || h.endsWith('.' + x));
  }
  function onVideoSite() { return hostIn(VIDEO_SITES); }
  function onPageFirstSite() { return hostIn(PAGE_FIRST); }
  function onSniffSite() { return hostIn(SNIFF_SITES); }

  // 记录页面里创建的所有 shadow root（很多播放器把 <video> 藏在里面）
  try {
    const orig = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = orig.call(this, init);
      shadowRoots.add(root);
      return root;
    };
    document.querySelectorAll('*').forEach(el => { if (el.shadowRoot) shadowRoots.add(el.shadowRoot); });
  } catch (e) {}

  function toast(text) {
    const el = document.createElement('div');
    el.className = '__dl_toast';
    el.textContent = text;
    (document.body || document.documentElement).appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  function pickSource(video) {
    const list = [video.currentSrc, video.src];
    const s = video.querySelector('source');
    if (s) list.push(s.src);
    const found = list.find(x => /^https?:\/\//i.test(x || ''));
    return found || '';
  }

  function youtubeHost(host) {
    return ['youtube.com', 'youtu.be', 'youtube-nocookie.com'].some(
      domain => host === domain || host.endsWith('.' + domain),
    );
  }

  function youtubeWatchUrl(href) {
    if (!URL.canParse(href, location.href)) return '';
    const url = new URL(href, location.href);
    if (!youtubeHost(url.hostname)) return '';
    const [, section, pathId] = url.pathname.split('/');
    let id;
    if (url.hostname === 'youtu.be') id = section;
    else if (section === 'watch') id = url.searchParams.get('v');
    else if (['shorts', 'live', 'embed', 'v'].includes(section)) id = pathId;
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? 'https://www.youtube.com/watch?v=' + id : '';
  }

  function youtubeTarget(video, pageUrl) {
    const card = video && video.closest(
      'yt-lockup-view-model, ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytm-video-with-context-renderer',
    );
    if (card) {
      for (const link of card.querySelectorAll('a[href]')) {
        const watch = youtubeWatchUrl(link.href);
        if (watch) return watch;
      }
    }
    return youtubeWatchUrl(pageUrl);
  }

  async function bestMedia() {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'get-media' });
      return (r && r.list && r.list[0]) || null;
    } catch (e) { return null; }
  }

  window.addEventListener('message', event => {
    const data = event.data;
    if (!data || data.source !== 'fastsave-wx' || !data.url || !data.decodeKey) return;
    chrome.runtime.sendMessage({ type: 'wx-key', url: data.url, decodeKey: String(data.decodeKey) }).catch(() => {});
  });

  function protocolUrl(target) {
    if (!target) return 'fastsave://open';
    const query = new URLSearchParams({
      pageUrl: target.pageUrl || '',
      src: target.src || '',
      title: (target.title || '').slice(0, 500),
      prefer: target.prefer === 'src' ? 'src' : '',
      decodeKey: target.decodeKey || '',
    });
    return 'fastsave://grab?' + query.toString();
  }

  // 必须在这次点击里用真实的 <a> 触发。location.assign 走的是扩展隔离环境，
  // Chrome 会把它当成没有用户手势的外链协议，FastSave 经常根本不会被拉起来。
  function launchApp(target) {
    const url = protocolUrl(target);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.target = '_blank';
    anchor.rel = 'noreferrer';
    anchor.style.display = 'none';
    (document.documentElement || document.body).appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  async function send(video) {
    try {
      const pageUrl = location.href;
      const title = document.title;
      const youtube = youtubeHost(location.hostname);
      const page = youtube ? youtubeTarget(video, pageUrl) : pageUrl;
      if (youtube && !page) {
        toast('未识别到具体的 YouTube 视频，请打开视频播放页后重试');
        return;
      }
      const pageFirst = youtube || onPageFirstSite();
      const windows = /^win/i.test(navigator.userAgentData?.platform || navigator.platform);
      if (pageFirst) {
        const target = { pageUrl: page, src: '', title };
        // 在原始点击事件内请求打开协议，保留浏览器所需的用户手势。
        if (windows) launchApp(target);
        const result = await chrome.runtime.sendMessage({ type: 'grab', ...target, waitForApp: windows });
        if (result?.ok) toast(windows && !result ? '已交给 FastSave' : '已交给 FastSave 解析');
        else if (windows) toast('已请求打开 FastSave。若没有弹出，请在浏览器提示里允许打开 FastSave');
        else toast(result?.error || '连不上 FastSave，请确认程序已安装并允许浏览器打开它');
        return;
      }
      // 快手、微信视频号：页面链接不能解析，改用已经嗅到的播放地址。
      let source = '';
      const media = await bestMedia();
      if (media && !(media.kind === 'audio' && (video || onVideoSite()))) source = media.url;
      if (!source && video) source = pickSource(video);
      if (!source) {
        toast(onSniffSite() ? '请先播放视频，再点下载。这类网站要抓正在播放的地址' : '没有找到可下载的视频');
        return;
      }
      const target = { pageUrl: page, src: source, title, prefer: 'src', decodeKey: (media && media.decodeKey) || '' };
      if (windows) launchApp(target);
      const result = await chrome.runtime.sendMessage({ type: 'grab', ...target, launch: !windows, waitForApp: true });
      if (result?.ok) toast('已交给 FastSave 下载');
      else if (windows) toast('已请求打开 FastSave。若没有弹出，请在浏览器提示里允许打开 FastSave');
      else toast(result?.error || '连不上 FastSave，请确认程序已安装并允许浏览器打开它');
    } catch (error) {
      toast('无法交给 FastSave，请确认程序已安装并允许浏览器打开它');
    }
  }

  /* ---------------- 点击下载链接：直接交给 FastSave，不再走浏览器自己的下载 ---------------- */

  const sentAt = new Map();
  const DOWNLOAD_EXT = new Set([
    'zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'tgz', 'iso', 'img', 'dmg', 'pkg',
    'exe', 'msi', 'apk', 'deb', 'rpm', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
    'mp4', 'mkv', 'webm', 'avi', 'mov', 'flv', 'wmv', 'm4v', 'mp3', 'flac', 'm4a', 'wav',
    'aac', 'ogg', 'opus', 'gguf', 'bin', 'torrent', 'epub', 'srt',
  ]);
  const PAGE_EXT = new Set([
    'html', 'htm', 'php', 'asp', 'aspx', 'jsp', 'js', 'css', 'json',
    'm3u8', 'mpd', 'ts', 'm4s', 'xml', 'svg',
  ]);

  function fileExt(name) {
    const leaf = String(name || '').split(/[\\/]/).pop().split(/[?#]/)[0];
    const dot = leaf.lastIndexOf('.');
    return dot > 0 ? leaf.slice(dot + 1).toLowerCase() : '';
  }

  function isDownloadHref(href, anchor) {
    if (/^magnet:\?/i.test(href || '')) return true;
    let url;
    try { url = new URL(href, location.href); } catch (e) { return false; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const ext = fileExt(url.pathname);
    if (DOWNLOAD_EXT.has(ext)) return true;
    if (anchor && anchor.hasAttribute('download')) {
      const suggested = fileExt(anchor.getAttribute('download') || '');
      if (suggested && PAGE_EXT.has(suggested)) return false;
      if (!suggested && PAGE_EXT.has(ext)) return false;
      return true;
    }
    return false;
  }

  function isLinkNode(node) {
    if (!node || !node.tagName || !node.href) return false;
    const tag = node.tagName.toLowerCase();
    return tag === 'a' || tag === 'area';
  }

  function linkNodeFrom(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    for (const node of path) if (isLinkNode(node)) return node;
    return null;
  }

  function linkTitle(anchor) {
    const named = (anchor.getAttribute('download') || '').trim();
    if (named) return named.slice(0, 500);
    return (anchor.textContent || anchor.alt || '').trim().replace(/\s+/g, ' ').slice(0, 500);
  }

  function recentlyHanded(url) {
    const now = Date.now();
    const prev = sentAt.get(url) || 0;
    sentAt.set(url, now);
    return now - prev < 1200;
  }

  function onWindows() {
    return /^win/i.test(navigator.userAgentData?.platform || navigator.platform);
  }

  async function handoff(target) {
    if (!target.src || recentlyHanded(target.src)) return;
    chrome.runtime.sendMessage({ type: 'claim-download', url: target.src }).catch(() => {});
    const windows = onWindows();
    // Windows 必须在这次点击里拉起协议，软件没开时才会跳出来。
    // 后台再把同一条地址交给已经在跑的程序；协议被浏览器拦住时，这条仍然有效。
    if (windows) launchApp(target);
    try {
      const result = await chrome.runtime.sendMessage({ type: 'grab', ...target, launch: !windows });
      if (result && result.ok) toast('已交给 FastSave 下载');
      else if (windows) toast('已请求打开 FastSave。若没有弹出，请在浏览器提示里允许打开 FastSave');
      else {
        chrome.runtime.sendMessage({ type: 'release-download', url: target.src }).catch(() => {});
        toast((result && result.error) || '连不上 FastSave，改由浏览器下载');
        location.assign(target.src);
      }
    } catch (e) {
      if (windows) toast('已请求打开 FastSave。若没有弹出，请在浏览器提示里允许打开 FastSave');
      else {
        chrome.runtime.sendMessage({ type: 'release-download', url: target.src }).catch(() => {});
        toast('连不上 FastSave，改由浏览器下载');
        location.assign(target.src);
      }
    }
  }

  function onDownloadClick(event) {
    const anchor = linkNodeFrom(event);
    if (!anchor || !isDownloadHref(anchor.href, anchor)) return;
    // Alt 按住再点：这次留给浏览器自己下，算作一个出口。
    if (event.altKey) {
      chrome.runtime.sendMessage({ type: 'allow-browser-download', url: anchor.href }).catch(() => {});
      return;
    }
    const activated = event.type === 'auxclick' ? event.button === 1 : event.button === 0 || event.button == null;
    if (!activated) return;
    event.preventDefault();
    event.stopPropagation();
    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    handoff({
      pageUrl: location.href,
      src: anchor.href,
      title: linkTitle(anchor),
      prefer: 'src',
    });
  }

  /* ---------------- 视频右上角按钮：只在悬停 / 正在播放的那个视频上出现 ---------------- */

  function rectOf(video) {
    const r = video.getBoundingClientRect();
    return { top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }
  function visibleRect(r) {
    return r.width >= 100 && r.height >= 60 && r.bottom > 0 && r.top < innerHeight;
  }
  function hideAllButtons() {
    for (const b of buttons.values()) b.style.display = 'none';
  }
  function playingFallback() {
    let best = null, area = 0;
    for (const video of buttons.keys()) {
      if (!video.isConnected || video.paused) continue;
      const r = rectOf(video);
      if (!visibleRect(r)) continue;
      const a = r.width * r.height;
      if (a > area) { area = a; best = video; }
    }
    return best;
  }
  // 有些播放器在 video 上面盖了一层控件，pointerenter 收不到；用坐标兜底
  function videoAtPoint(x, y) {
    if (x < 0 || y < 0) return null;
    let els = [];
    try { els = document.elementsFromPoint(x, y); } catch (e) { return null; }
    for (const el of els) if (el && el.tagName === 'VIDEO' && buttons.has(el)) return el;
    return null;
  }
  function placeActive() {
    const video = hoverVideo || playingFallback();
    if (!video) { hideAllButtons(); return; }
    const btn = buttons.get(video);
    if (!btn) return;
    if (!video.isConnected) {
      btn.remove();
      buttons.delete(video);
      if (hoverVideo === video) { hoverVideo = null; hoverRect = null; }
      return;
    }
    const r = (video === hoverVideo && hoverRect) ? hoverRect : rectOf(video);
    for (const [v, b] of buttons) if (v !== video) b.style.display = 'none';
    if (!visibleRect(r)) { btn.style.display = 'none'; return; }
    btn.style.display = 'block';
    // 手已经放到按钮上：位置钉死，别从手底下跑掉（YouTube 首页的悬停预览会自己动）
    if (btn.matches(':hover')) return;
    btn.style.top = Math.round(r.top + 10) + 'px';
    btn.style.left = Math.round(Math.min(r.right - btn.offsetWidth - 10, innerWidth - btn.offsetWidth - 8)) + 'px';
  }
  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      const v = videoAtPoint(pointer.x, pointer.y);
      if (v) {
        if (v !== hoverVideo) { hoverVideo = v; hoverRect = rectOf(v); }
        placeActive();
        return;
      }
      if (hoverVideo) {
        const b = buttons.get(hoverVideo);
        if (b && b.matches(':hover')) return;
      }
      hoverVideo = null;
      hoverRect = null;
      hideAllButtons();
    }, 260);
  }

  function attach(video) {
    if (attached.has(video)) return;
    attached.add(video);
    const btn = document.createElement('div');
    btn.className = '__dl_btn';
    btn.textContent = '下载当前视频';
    btn.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation();
      btn.textContent = '发送中…'; btn.classList.add('__dl_busy');
      await send(video);
      btn.textContent = '下载当前视频'; btn.classList.remove('__dl_busy');
    }, true);
    (document.body || document.documentElement).appendChild(btn);
    buttons.set(video, btn);

    video.addEventListener('pointerenter', () => {
      hoverVideo = video;
      // 悬停时先把位置钉住：预览自己放大/移动时不跟着跑
      hoverRect = rectOf(video);
      placeActive();
    }, true);
    video.addEventListener('pointerleave', scheduleHide, true);
    btn.addEventListener('pointerenter', () => {
      hoverVideo = video;
      if (!hoverRect) hoverRect = rectOf(video);
      placeActive();
    }, true);
    btn.addEventListener('pointerleave', scheduleHide, true);
    placeActive();
  }

  document.addEventListener('pointermove', (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    const now = Date.now();
    if (now - lastHit < 90) return;
    lastHit = now;
    const v = videoAtPoint(e.clientX, e.clientY);
    if (v) {
      if (v !== hoverVideo) { hoverVideo = v; hoverRect = rectOf(v); placeActive(); }
      else if (!hoverRect) hoverRect = rectOf(v);
    } else {
      scheduleHide();
    }
  }, true);

  // 兜底入口：每个页面右下角都有一个「DL」小圆钮
  function cornerBadge() {
    if (window.top !== window.self) return;           // 只在顶层页面显示，避免 iframe 里冒出一堆
    if (document.getElementById('__dl_corner')) return;
    const b = document.createElement('div');
    b.id = '__dl_corner';
    b.className = '__dl_corner';
    b.textContent = 'DL';
    b.title = '用 FastSave 下载此页视频';
    b.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation();
      const v = hoverVideo || playingFallback() || document.querySelector('video');
      await send(v || null);
    }, true);
    (document.body || document.documentElement).appendChild(b);
  }

  function scan() {
    // SPA 换页后把已经移除的 video 和按钮清掉，避免越攒越多
    for (const [v, b] of [...buttons]) {
      if (!v.isConnected) {
        b.remove();
        buttons.delete(v);
        if (hoverVideo === v) { hoverVideo = null; hoverRect = null; }
      }
    }
    const found = [];
    try { document.querySelectorAll('video').forEach(v => found.push(v)); } catch (e) {}
    shadowRoots.forEach(root => { try { root.querySelectorAll('video').forEach(v => found.push(v)); } catch (e) {} });
    found.forEach(v => attach(v));
    cornerBadge();
    placeActive();
  }

  document.addEventListener('click', onDownloadClick, true);
  document.addEventListener('auxclick', onDownloadClick, true);
  if (window.top === window.self) {
    chrome.runtime.onMessage.addListener(msg => {
      if (msg && msg.type === 'toast' && msg.text) toast(msg.text);
    });
  }

  scan();
  addEventListener('scroll', () => {
    if (hoverVideo) hoverRect = rectOf(hoverVideo);
    placeActive();
  }, true);
  addEventListener('resize', () => {
    if (hoverVideo) hoverRect = rectOf(hoverVideo);
    placeActive();
  });
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(scan, 1500);
  // 没悬停时跟“正在播放的最大视频”走（观看页）；悬停时位置已经钉住，不会再追着预览跑
  setInterval(() => { if (!hoverVideo) placeActive(); }, 400);
})();
