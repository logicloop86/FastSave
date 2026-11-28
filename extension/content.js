(function () {
  const ENDPOINT = 'http://127.0.0.1:17890/sniff';
  const TOKEN = 'fastsave-local';
  const attached = new WeakSet();
  const shadowRoots = new Set();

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
    const found = list.find(x => x && !x.startsWith('blob:'));
    return found || '';
  }

  async function bestMedia() {
    try {
      const r = await chrome.runtime.sendMessage({ type: 'get-media' });
      return (r && r.list && r.list[0]) || null;
    } catch (e) { return null; }
  }

  async function send(video) {
    try {
      const media = await bestMedia();
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-DL-Token': TOKEN },
        body: JSON.stringify({
          pageUrl: location.href,
          src: (media && media.url) || (video ? pickSource(video) : ''),
          title: document.title,
        }),
      });
      const j = await res.json();
      toast(j.ok ? '已交给 FastSave 下载' : ('失败：' + (j.error || '未知错误')));
    } catch (e) {
      toast('连不上 FastSave，先把程序打开');
    }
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

    function place() {
      if (!video.isConnected) { btn.remove(); return; }
      const r = video.getBoundingClientRect();
      const visible = r.width >= 100 && r.height >= 60 && r.bottom > 0 && r.top < innerHeight;
      if (!visible) { btn.style.display = 'none'; return; }
      btn.style.display = 'block';
      btn.style.top = Math.round(r.top + 10) + 'px';
      btn.style.left = Math.round(Math.min(r.right - btn.offsetWidth - 10, innerWidth - btn.offsetWidth - 8)) + 'px';
    }
    place();
    setInterval(place, 400);
  }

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
      const v = document.querySelector('video');
      await send(v || null);
    }, true);
    (document.body || document.documentElement).appendChild(b);
  }

  function scan() {
    const found = [];
    try { document.querySelectorAll('video').forEach(v => found.push(v)); } catch (e) {}
    shadowRoots.forEach(root => { try { root.querySelectorAll('video').forEach(v => found.push(v)); } catch (e) {} });
    found.forEach(v => attach(v));
    cornerBadge();
  }

  scan();
  addEventListener('scroll', scan, true);
  addEventListener('resize', scan);
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(scan, 1500);
})();
