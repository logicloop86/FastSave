/* FastSave · 嗅探与极速下载控制台（左栏任务视图 + 顶栏导航 + 主控制台） */

const TAURI = window.__TAURI__ || null;
const inv = (cmd, args) => (TAURI ? TAURI.core.invoke(cmd, args) : Promise.reject(new Error('no-tauri')));

const state = {
  tasks: [],
  stats: null,
  settings: null,
  sniff: [],
  analysis: null,
  sel: 0,
  limit: 40,
  page: 'queue',          // queue | sniff | trash
  view: 'all',            // all | downloading | done
  kinds: new Set(),       // video | audio | doc
  query: '',
  sniffMuted: false,      // 用户点了「这批先忽略」
};

/* ---------------- 演示数据（浏览器直接打开预览用） ---------------- */
const DEMO_TASKS = [
  {
    id: 'd1', name: '深蓝之夜_EP01_极渊深处_2160p_AV1_DolbyAtmos.mp4', fmt: 'MP4', kind: 'video',
    status: 'active', total: 4102000000, done: 2953000000, speed: 40265318, dir: '/Users/admin/Downloads',
    url: 'https://www.bilibili.com/video/BV1kYLq1y7wx', res: '2160P', source: 'fast',
    segments: Array.from({ length: 16 }, (_, i) => ({ idx: i, done: i < 11 ? 100 : (i === 11 ? 60 : 0), total: 100, status: i < 11 ? 'done' : (i === 11 ? 'active' : 'waiting'), speed: i === 11 ? 2516582 : 0 })),
  },
  {
    id: 'd2', name: 'ubuntu-24.04.1-desktop-amd64.iso', fmt: 'ISO', kind: 'iso',
    status: 'active', total: 6198000000, done: 4420000000, speed: 65116279, dir: '/Users/admin/Downloads',
    url: 'https://releases.ubuntu.com/24.04/ubuntu-24.04.1-desktop-amd64.iso', source: 'fast',
    segments: Array.from({ length: 16 }, (_, i) => ({ idx: i, done: i < 11 ? 100 : 0, total: 100, status: i < 11 ? 'done' : (i === 11 ? 'active' : 'waiting'), speed: 0 })),
  },
  {
    id: 'd3', name: 'Hans Zimmer - Interstellar (Live Master Tape 24bit-192kHz).flac', fmt: 'FLAC', kind: 'audio',
    status: 'done', total: 509607936, done: 509607936, speed: 0, dir: '/Users/admin/Downloads',
    url: 'https://example.com/interstellar.flac', source: 'fast', segments: [],
  },
  {
    id: 'd4', name: '2025_全球数字媒体设计趋势白皮书.pdf', fmt: 'PDF', kind: 'doc',
    status: 'done', total: 50960794, done: 50960794, speed: 0, dir: '/Users/admin/Downloads',
    url: 'https://example.com/whitepaper.pdf', source: 'fast', segments: [],
  },
];

/* ---------------- 工具 ---------------- */
const KB = 1024;
function bytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = Math.floor(Math.log(n) / Math.log(KB));
  i = Math.min(i, u.length - 1);
  const v = n / Math.pow(KB, i);
  return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(v >= 10 ? 1 : 2)) + ' ' + u[i];
}
function speed(n) { return bytes(n) + '/s'; }
function eta(remain, sp) {
  if (!sp || sp <= 0) return '--:--';
  const s = Math.floor(remain / sp);
  if (s <= 0) return '00:00';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const p = (x) => String(x).padStart(2, '0');
  return h > 0 ? `${p(h)}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`;
}
function pct(t) {
  if (!t.total) return t.status === 'done' ? 100 : 0;
  return Math.min(100, Math.max(0, (t.done / t.total) * 100));
}
/* 单个分片格里的百分比：0 不写成 0.0%，满格写 100% */
function pctLabel(v) {
  if (!(v > 0)) return '0%';
  if (v >= 99.5) return '100%';
  return v >= 10 ? Math.round(v) + '%' : v.toFixed(1) + '%';
}
/* 整卡百分比：保留一位小数，收尾时才是 100% */
function totalPctLabel(v) {
  return v >= 99.95 ? '100%' : v.toFixed(1) + '%';
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }
function baseDir(p) { const s = String(p || '').replace(/\/+$/, ''); return s.split(/[\\/]/).pop() || s; }
function shortPath(p) { return String(p || '').replace(/^\/Users\/[^/]+/, '~').replace(/^([A-Za-z]):\\Users\\[^\\]+/, '$1:\\Users\\…'); }
function groupOf(t) {
  if (t.kind === 'video') return 'video';
  if (t.kind === 'audio') return 'audio';
  return 'doc';
}

/* 渲染缓存：列表只改变化的行，避免每秒把整页 innerHTML 重造一遍 */
let taskNodes = new Map();
let taskOrderKey = '';
let refreshInFlight = false;
let lastRefreshAt = 0;
let lastSniffSig = '';
let lastTrashSig = '';
const DIR_RENDER_LIMIT = 120;

function setText(id, v) {
  const el = document.getElementById(id);
  if (!el) return;
  const s = String(v);
  if (el.textContent !== s) el.textContent = s;
}

const ICON = {
  video: '<svg viewBox="0 0 24 24"><rect x="3" y="5.4" width="13" height="13.2" rx="2.4"/><path d="m16 11.2 4.2-2.6v6.8L16 12.8"/></svg>',
  audio: '<svg viewBox="0 0 24 24"><path d="M9.4 17.6V7.2l8-1.6v8.6"/><circle cx="6.8" cy="17.8" r="2.6"/><circle cx="14.8" cy="14.2" r="2.6"/></svg>',
  doc: '<svg viewBox="0 0 24 24"><path d="M7 3.8h6.6L19 9.2v11H7z"/><path d="M13.4 3.9v5.3h5.2"/><path d="M9.6 14.6h5.6M9.6 17.2h4"/></svg>',
  iso: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.6"/></svg>',
  torrent: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 4l3 3.4h-6z"/><path d="M12 20l-3-3.4h6z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" class="ico"><rect x="7.2" y="5.6" width="3" height="12.8" rx=".8"/><rect x="13.8" y="5.6" width="3" height="12.8" rx=".8"/></svg>',
  play: '<svg viewBox="0 0 24 24" class="ico"><path d="M8 5.6v12.8L18.8 12z"/></svg>',
  folder: '<svg viewBox="0 0 24 24" class="ico"><path d="M3.8 7.6h5.2l1.8 2.2h9.4v8.6H3.8z"/></svg>',
  link: '<svg viewBox="0 0 24 24" class="ico"><path d="M10.2 13.8a3.4 3.4 0 0 0 4.8 0l2.3-2.3a3.4 3.4 0 0 0-4.8-4.8l-1.1 1.1"/><path d="M13.8 10.2a3.4 3.4 0 0 0-4.8 0l-2.3 2.3a3.4 3.4 0 0 0 4.8 4.8l1.1-1.1"/></svg>',
  close: '<svg viewBox="0 0 24 24" class="ico"><path d="M6.4 6.4 17.6 17.6M17.6 6.4 6.4 17.6"/></svg>',
  grid: '<svg viewBox="0 0 24 24" class="ico"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>',
  restore: '<svg viewBox="0 0 24 24" class="ico"><path d="M4.6 12a7.4 7.4 0 1 0 2.2-5.2"/><path d="M4.4 4.2v3.4h3.4"/></svg>',
  plus: '<svg viewBox="0 0 24 24" class="ico"><path d="M12 5v14M5 12h14"/></svg>',
};

function tileOf(t) {
  switch (t.kind) {
    case 'video': return 'video';
    case 'audio': return 'audio';
    case 'iso': return 'iso';
    case 'torrent': return 'torrent';
    default: return 'doc';
  }
}

/* ---------------- 任务列表 ---------------- */
/* ---------------- 任务卡：大框架（图标块 / 标题贴片 / 三行数据 / 落盘进度柜） -------------- */

function segsOf(t) {
  return (t.segments || []).slice().sort((a, b) => a.idx - b.idx);
}

/* 单个分片格的状态：已落盘 / 下载中 / 已挂起 / 待写入 / 出错 */
function cellState(sg, t) {
  if (t.status === 'done') return 'ok';
  const full = sg.total && (sg.done || 0) >= sg.total;
  if (sg.status === 'done' || full) return 'ok';
  if (sg.status === 'error' || t.status === 'error') return 'err';
  if (t.status === 'paused') return sg.status === 'done' || full ? 'ok' : 'hold';
  if (sg.status === 'active' && t.status === 'active') return 'run';
  return 'wait';
}

function protoLine(t) {
  const n = Math.max(1, (t.segments || []).length);
  const host = hostOf(t.url);
  const head = host ? `源: ${host} · ` : '';
  if (t.source === 'ytdlp') return head + '分配协议: yt-dlp 解析 · 音画合并后落盘';
  if (t.source === 'aria') return head + (/^magnet:/.test(t.url) ? '分配协议: aria2 · BT 分块' : `分配协议: aria2 · ${n} 连接并发`);
  return head + (n > 1 ? `分配协议: HTTP Range 直连 · ${n} 线程并发` : '分配协议: HTTP 直连 · 单线程写入');
}

function pillsHTML(t) {
  const p = [];
  if (t.status === 'active') p.push('<span class="pill run">下载中</span>');
  if (t.status === 'paused') p.push('<span class="pill hold">已暂停</span>');
  if (t.status === 'done') p.push('<span class="pill ok">已完成</span>');
  if (t.status === 'error') p.push('<span class="pill err">失败</span>');
  if (t.status === 'waiting' || t.status === 'merging') p.push('<span class="pill mute">排队中</span>');
  const kind = { video: '视频', audio: '音频', doc: '文档', iso: '镜像盘', torrent: 'BT 磁力' }[t.kind] || '资源';
  const ext = String(t.fmt || '').toUpperCase();
  p.push(`<span class="pill mute">${ext && ext !== 'URL' ? ext + ' · ' : ''}${kind}</span>`);
  return p.join('');
}

function metaHTML(t) {
  const paused = t.status === 'paused';
  const total = t.total || 0;
  const d = t.done || 0;
  const p = pct(t);
  const kv = [];
  const done = t.status === 'done';
  kv.push(done
    ? `<span class="kv">已落盘 <b>${bytes(total || d)}</b> <em>100%</em></span>`
    : `<span class="kv">已载 <b>${bytes(d)}</b> <em>/ ${bytes(total)}</em> <em>${totalPctLabel(p)}</em></span>`);
  if (t.status === 'active') {
    kv.push(`<span class="kv">速率 <b class="spd">${speed(t.speed)}</b></span>`);
    const rem = Math.max(0, total - d);
    kv.push(`<span class="kv">剩 <b>${t.speed > 0 ? eta(rem, t.speed) : '…'}</b></span>`);
  } else if (paused) {
    kv.push(`<span class="kv">续传 <b>${bytes(Math.max(0, total - d))}</b></span>`);
  } else if (done) {
    kv.push(`<span class="kv">校验通过</span>`);
  }
  const host = hostOf(t.url);
  if (t.status === 'error' && t.error) kv.push(`<span class="kv err">${esc(t.error)}</span>`);
  return kv.join('<span class="kv-sep">·</span>');
}

function cabHTML(t) {
  const segs = segsOf(t);
  const multi = segs.length > 1;
  const n = multi ? segs.length : 1;
  const total = t.total || 0;
  const p = pct(t);
  const done = t.status === 'done';
  const err = t.status === 'error';
  const paused = t.status === 'paused';
  const block = multi && total ? bytes(Math.round(total / segs.length)) : '';

  let cells;
  if (multi) {
    cells = segs.map(sg => {
      const st = cellState(sg, t);
      const inner = st === 'ok' ? 100 : (sg.total ? Math.min(100, (sg.done || 0) / sg.total * 100) : 0);
      const pctTxt = pctLabel(inner);
      return `<span class="cell ${st}${inner < 55 ? ' dim' : ''}" style="--k:${sg.idx}" title="T${sg.idx + 1} · ${bytes(sg.done || 0)} / ${bytes(sg.total || 0)} · ${pctTxt}"><i style="width:${inner.toFixed(1)}%"></i><b>T${sg.idx + 1}</b><s>${pctTxt}</s></span>`;
    }).join('');
  } else {
    const st = done ? 'ok' : err ? 'err' : paused ? 'hold' : 'run';
    cells = `<span class="cell ${st} solo" title="单线程写入 · ${p.toFixed(2)}%"><i style="width:${p.toFixed(1)}%"></i><b>单线程</b><s>${pctLabel(p)}</s></span>`;
  }

  const okN = segs.filter(s => cellState(s, t) === 'ok').length;
  const runN = segs.filter(s => cellState(s, t) === 'run').length;
  const errN = segs.filter(s => cellState(s, t) === 'err').length;
  const legend = multi
    ? `<span class="lg"><i class="dot ok"></i>已落盘</span><span class="lg"><i class="dot run"></i>下载中</span><span class="lg"><i class="dot hold"></i>已挂起</span><span class="lg"><i class="dot wait"></i>待写入</span>`
    : '';

  const footMid = done
    ? `物理文件完整度 100% · 无重写`
    : paused
      ? `已固化 ${okN} / ${n} 片 · 断点已保存`
      : `已落盘 ${okN} / ${n} 片 · 活跃 ${runN}${errN ? ` · 重试 ${errN}` : ''}`;

  return `
    <div class="cab">
      <div class="cab-head">
        <span class="cab-t">${ICON.grid}全量落盘进度</span>
        <span class="cab-num">${bytes(t.done || 0)} <em>/ ${bytes(total)}</em></span>
        <span class="cab-pct ${done ? 'ok' : err ? 'err' : ''}">${totalPctLabel(p)}</span>
      </div>
      <div class="cab-bar"><i style="width:${p.toFixed(2)}%"></i></div>
      <div class="cab-seg">
        <div class="cab-seg-head">
          <span class="cab-seg-t">${n} 线程分段切片分布</span>
          <em class="cab-block">${multi ? (block ? '每块 ≈ ' + block : '') : '单线程直写'}</em>
          <span class="cab-legend">${legend}</span>
        </div>
        <div class="cab-cells" style="--n:${n}">${cells}</div>
        <div class="cab-foot">
          <span>0.00 MB <em>(起点)</em></span>
          <span class="cab-cal">${footMid}</span>
          <span>${bytes(total)} <em>(EOF)</em></span>
        </div>
      </div>
    </div>`;
}

/** 决定整张卡必须重造的结构字段；进度、速度这类高频字段不算，留给原地更新 */
function taskBaseSig(t) {
  return [
    t.status, t.source, t.kind, t.name, t.url, t.thumb, t.res,
    (t.segments || []).length, t.error || '',
  ].join('\u0001');
}

function taskHTML(t) {
  const done = t.status === 'done';
  const paused = t.status === 'paused';
  const thumb = t.thumb
    ? `<div class="tile"><img src="${t.thumb}" alt="">${t.res ? `<span class="res">${esc(resBadge(t.res))}</span>` : ''}</div>`
    : `<div class="tile"><span class="tile-ico">${ICON[tileOf(t)]}</span>${t.res ? `<span class="res">${esc(resBadge(t.res))}</span>` : ''}</div>`;

  const primary = done
    ? `<button class="tk-btn primary" data-act="play" data-id="${t.id}" data-tip="用系统播放器打开">${ICON.play}立即播放</button>`
    : `<button class="tk-btn primary ${paused ? '' : 'busy'}" data-act="${paused ? 'resume' : 'pause'}" data-id="${t.id}" data-tip="${paused ? '从断点继续' : '冻结分片、保留断点'}">${paused ? ICON.play : ICON.pause}${paused ? '继续下载' : '暂停'}</button>`;

  return `
  <article class="task" data-id="${t.id}">
    <div class="tk-top">
      ${thumb}
      <div class="tk-head">
        <div class="tk-title">
          <span class="tk-name" title="${esc(t.name || '')}">${esc(t.name || '未命名任务')}</span>
          ${pillsHTML(t)}
        </div>
        <div class="tk-meta">${metaHTML(t)}</div>
        <div class="tk-sub">${protoLine(t)}</div>
      </div>
      <div class="tk-acts">
        ${primary}
        <button class="icon-btn lg" data-act="folder" data-id="${t.id}" title="打开所在目录" data-tip="打开目录">${ICON.folder}</button>
        <button class="icon-btn lg" data-act="copy" data-id="${t.id}" title="复制下载链接" data-tip="复制链接">${ICON.link}</button>
        <button class="icon-btn lg danger" data-act="remove" data-id="${t.id}" title="移除任务（先进回收站，可恢复）" data-tip="移除到回收站">${ICON.close}</button>
      </div>
    </div>
    ${cabHTML(t)}
  </article>`;
}

function paintTaskList(list, visible) {
  list.innerHTML = visible.map(taskHTML).join('');
  taskNodes = new Map();
  visible.forEach((t, i) => {
    const n = list.children[i];
    if (!n) return;
    n.dataset.sig = taskBaseSig(t);
    taskNodes.set(t.id, n);
  });
  taskOrderKey = visible.map(t => t.id).join('\u0001');
}

/** 原地刷新：只改数字、条宽、格子状态，不重建图片和按钮 */
function patchTaskNode(node, t) {
  const sig = taskBaseSig(t);
  if (node.dataset.sig !== sig) {
    const wrap = document.createElement('div');
    wrap.innerHTML = taskHTML(t).trim();
    const next = wrap.firstElementChild;
    if (!next) return node;
    next.dataset.sig = sig;
    node.replaceWith(next);
    taskNodes.set(t.id, next);
    return next;
  }

  const metaEl = node.querySelector('.tk-meta');
  const meta = metaHTML(t);
  if (metaEl && metaEl.innerHTML !== meta) metaEl.innerHTML = meta;

  const p = pct(t);
  const numEl = node.querySelector('.cab-num');
  const numTxt = `${bytes(t.done || 0)} <em>/ ${bytes(t.total || 0)}</em>`;
  if (numEl && numEl.innerHTML !== numTxt) numEl.innerHTML = numTxt;

  const pctEl = node.querySelector('.cab-pct');
  const pctTxt = totalPctLabel(p);
  if (pctEl && pctEl.textContent !== pctTxt) pctEl.textContent = pctTxt;

  const fill = node.querySelector('.cab-bar > i');
  if (fill) {
    const w = p.toFixed(2) + '%';
    if (fill.style.width !== w) fill.style.width = w;
  }

  const cells = node.querySelectorAll('.cab-cells .cell');
  const segs = segsOf(t);
  const multi = segs.length > 1;
  if (multi) {
    if (cells.length !== segs.length) { node.dataset.sig = ''; return patchTaskNode(node, t); }
    segs.forEach((sg, i) => {
      const st = cellState(sg, t);
      const inner = st === 'ok' ? 100 : (sg.total ? Math.min(100, (sg.done || 0) / sg.total * 100) : 0);
      const cell = cells[i];
      const cls = `cell ${st}${inner < 55 ? ' dim' : ''}`;
      if (cell.className !== cls) cell.className = cls;
      const w = inner.toFixed(1) + '%';
      const bar = cell.querySelector('i');
      if (bar && bar.style.width !== w) bar.style.width = w;
      const lab = cell.querySelector('s');
      const lt = pctLabel(inner);
      if (lab && lab.textContent !== lt) lab.textContent = lt;
    });
    const calEl = node.querySelector('.cab-cal');
    if (calEl) {
      const okN = segs.filter(s => cellState(s, t) === 'ok').length;
      const runN = segs.filter(s => cellState(s, t) === 'run').length;
      const txt = t.status === 'done'
        ? '物理文件完整度 100% · 无重写'
        : t.status === 'paused'
          ? `已固化 ${okN} / ${segs.length} 片 · 断点已保存`
          : `已落盘 ${okN} / ${segs.length} 片 · 活跃 ${runN}`;
      if (calEl.textContent !== txt) calEl.textContent = txt;
    }
  } else {
    const cell = node.querySelector('.cab-cells .cell');
    if (cell) {
      const st = t.status === 'done' ? 'ok' : t.status === 'error' ? 'err' : t.status === 'paused' ? 'hold' : 'run';
      const cls = `cell ${st} solo`;
      if (cell.className !== cls) cell.className = cls;
      const bar = cell.querySelector('i');
      const w = p.toFixed(1) + '%';
      if (bar && bar.style.width !== w) bar.style.width = w;
      const lab = cell.querySelector('s');
      const lt = pctLabel(p);
      if (lab && lab.textContent !== lt) lab.textContent = lt;
    }
  }
  return node;
}

function liveTasks() { return state.tasks.filter(t => t.status !== 'removed'); }

function filteredTasks() {
  let list = liveTasks();
  if (state.view === 'downloading') list = list.filter(t => ['active', 'waiting', 'merging', 'paused'].includes(t.status));
  if (state.view === 'done') list = list.filter(t => t.status === 'done');
  if (state.kinds.size) list = list.filter(t => state.kinds.has(groupOf(t)));
  if (state.query) {
    const q = state.query.toLowerCase();
    list = list.filter(t => (t.name || '').toLowerCase().includes(q) || (t.url || '').toLowerCase().includes(q));
  }
  return list;
}

function renderCounts() {
  const live = liveTasks();
  let down = 0, done = 0, video = 0, audio = 0, doc = 0;
  for (const t of live) {
    if (['active', 'waiting', 'merging', 'paused'].includes(t.status)) down++;
    else if (t.status === 'done') done++;
    const g = groupOf(t);
    if (g === 'video') video++; else if (g === 'audio') audio++; else doc++;
  }
  let trash = 0;
  for (const t of state.tasks) if (t.status === 'removed') trash++;
  setText('cntAll', live.length);
  setText('cntDone', done);
  setText('cntSniff', state.sniff.length);
  setText('cntTrash', trash);
  setText('tabSniff', state.sniff.length);
  setText('cntVideo', video);
  setText('cntAudio', audio);
  setText('cntDoc', doc);
  setText('qtAll', live.length);
  setText('qtDown', down);
  setText('qtDone', done);

  document.querySelectorAll('#qTabs .qtab').forEach(el => {
    el.classList.toggle('active', el.dataset.qview === (state.view === 'all' ? 'all' : state.view));
  });
  document.querySelectorAll('#kindList .kind-item').forEach(el => {
    el.classList.toggle('on', state.kinds.has(el.dataset.kind));
  });
  syncTabs();
  document.getElementById('qCount').textContent = `${down} 个运行中`;
  syncActions(live);
}

/* 按钮可用性：没内容可作用时退成“不可用”，并在 tooltip 里说明原因 */
function syncActions(live) {
  const list = live || liveTasks();
  let canStart = false, canPause = false, canClear = false;
  for (const t of list) {
    if (t.status === 'paused' || t.status === 'error') canStart = true;
    if (t.status === 'active') canPause = true;
    if (t.status === 'done') canClear = true;
  }
  const input = document.getElementById('urlInput');
  const canParse = !!(input && input.value.trim());
  const setDis = (id, dis, tip) => {
    const b = document.getElementById(id);
    if (!b) return;
    if (b.disabled !== dis) b.disabled = dis;
    if (tip && b.title !== tip) b.title = tip;
    const dt = tip || b.getAttribute('data-tip') || '';
    if (b.getAttribute('data-tip') !== dt) b.setAttribute('data-tip', dt);
  };
  setDis('btnResumeAll', !canStart, canStart ? '继续所有暂停的任务' : '暂时没有可继续的任务');
  setDis('btnPauseAll', !canPause, canPause ? '暂停所有进行中的任务' : '没有正在下载的任务');
  setDis('btnClearDone', !canClear, canClear ? '清空已完成记录' : '还没有已完成的记录');
  const pb = document.getElementById('btnParse');
  if (pb && !parsing) {
    if (pb.disabled !== !canParse) pb.disabled = !canParse;
    const tip = canParse ? '解析链接（回车同效）' : '先输入或粘贴链接';
    if (pb.title !== tip) pb.title = tip;
    if (pb.getAttribute('data-tip') !== tip) pb.setAttribute('data-tip', tip);
  }
}
function renderTasks() {
  const list = document.getElementById('taskList');
  const empty = document.getElementById('emptyState');
  const items = filteredTasks();
  const filtering = state.view !== 'all' || state.kinds.size || state.query;
  if (!items.length) {
    list.innerHTML = '';
    taskNodes.clear();
    taskOrderKey = '';
    empty.classList.add('show');
    const noneLive = liveTasks().length === 0;
    const archived = state.view === 'done';
    empty.querySelector('.empty-title').textContent = noneLive
      ? (archived ? '归档里还没有任务' : '还没有任务')
      : (state.query ? '没有匹配的任务' : '这个视图里没有任务');
    empty.querySelector('.empty-sub').textContent = noneLive
      ? (archived
        ? '任务下载完成后会自动归到这里，方便回头找文件'
        : '粘贴链接后回车，或点「解析」开始；下载中可以随时暂停')
      : '换个筛选条件，或清空筛选看全部任务';
  } else {
    empty.classList.remove('show');
    const visible = items.slice(0, state.limit);
    const key = visible.map(t => t.id).join('\u0001');
    const nodesOk = key === taskOrderKey && list.childElementCount === visible.length &&
      visible.every(t => {
        const n = taskNodes.get(t.id);
        return n && n.isConnected;
      });
    if (nodesOk) {
      // 同一批任务、同一顺序：只刷进度，不再重建 40 张卡
      visible.forEach(t => patchTaskNode(taskNodes.get(t.id), t));
    } else {
      paintTaskList(list, visible);
    }
  }
  const fb = document.getElementById('filterBar');
  // 页头标题跟着视图走：进「任务归档」时不能还写着「嗅探与下载」
  const pt = document.getElementById('pageTitle');
  if (pt) {
    const txt = state.view === 'done' ? '任务归档' : '嗅探与下载';
    if (pt.textContent !== txt) pt.textContent = txt;
  }
  if (filtering) {
    const bits = [];
    if (state.view === 'downloading') bits.push('下载中');
    if (state.view === 'done') bits.push('已完成');
    state.kinds.forEach(k => bits.push({ video: '视频', audio: '音频', doc: '文档与压缩包' }[k]));
    if (state.query) bits.push(`搜索「${state.query}」`);
    document.getElementById('fbText').textContent = `筛选中：${bits.join(' · ')}（${items.length} 个）`;
    fb.classList.remove('hidden');
  } else {
    fb.classList.add('hidden');
  }
}

/* ---------------- 解析 ---------------- */
/* 图标块角标：把 "3840×2160 60fps" 压成 "2160P"，44px 方块里塞不下整串 */
function resBadge(s) {
  const m = String(s || '').match(/\d+\s*[×xX*]\s*(\d{3,4})/);
  if (m) return m[1] + 'P';
  const k = String(s || '').match(/\d{3,4}P/i);
  if (k) return k[0].toUpperCase();
  const t = String(s || '').split(/[\s·]+/)[0];
  return t.slice(0, 6);
}

function resLabel(h) {
  const n = +h;
  if (n >= 2160) return '4K 2160P';
  if (n >= 1440) return '2K 1440P';
  if (n >= 1080) return '1080P';
  if (n >= 720) return '720P';
  return n + 'P';
}

function qCardHTML(q, i) {
  return `
  <button class="q-card ${i === state.sel ? 'sel' : ''}" data-q="${i}">
    <span class="q-radio"></span>
    <span class="q-info">
      <span class="q-label">${esc(q.head || '原文件')}</span>
      <span class="q-sub">${esc(q.sub || '')}</span>
    </span>
    ${q.sizeText ? `<span class="q-size">${esc(q.sizeText)}</span>` : ''}
  </button>`;
}

function renderAnalysis() {
  const a = state.analysis;
  const panel = document.getElementById('analysis');
  if (!a) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');
  document.getElementById('anName').textContent = a.name ? ' ' + a.name : '';
  document.getElementById('anNote').textContent = a.ok
    ? (a.source === 'ytdlp' ? '已自动解析 · 清晰度可切换' : '直链探测完成 · 可立即下载')
    : (a.error || '解析失败，仍可直接下载');

  let cards = [];
  const qs = a.qualities || [];
  if (qs.length) {
    cards = qs.map((q) => {
      const h = q.height || 0;
      const fps = /60fps/.test(q.label || '') ? ' 60FPS' : '';
      const ext = (String(q.label || '').split('·').pop() || a.fmt || '').trim();
      return {
        head: resLabel(h) + (h >= 2160 ? ' HDR' : '') + fps,
        sub: ext,                       // 体积只在右侧出现一次，别同一张卡写两遍
        sizeText: q.size ? bytes(q.size) : '',
        id: q.id,
        ext,
        size: q.size || 0,
      };
    });
  } else {
    cards = [{
      head: a.fmt || '原文件',
      sub: (a.size ? '' : '体积未知 · ') + (a.source === 'aria' ? '磁力 / BT' : a.source === 'ytdlp' ? '视频页面' : '直链'),
      sizeText: a.size ? bytes(a.size) : '',
      id: null,
      ext: a.fmt || '',
      size: a.size || 0,
    }];
  }
  document.getElementById('qList').innerHTML = cards.map(qCardHTML).join('');
  state.cards = cards;
  if (state.sel >= cards.length) state.sel = 0;
}

function demoAnalyze(u) {
  const clean = u.split('?')[0].split('#')[0];
  const name = clean.split('/').pop() || 'download.bin';
  const ext = (name.includes('.') ? name.split('.').pop() : '').toUpperCase();
  const kind = /^(MP4|MKV|WEBM|MOV|M4V)$/.test(ext) ? 'video' : (/^(MP3|M4A|FLAC|WAV)$/.test(ext) ? 'audio' : 'doc');
  return { ok: true, name, size: 0, fmt: ext || 'URL', kind, height: null, source: 'http', qualities: [], error: null };
}

/* 外部来的链接（第二个实例转发 / 系统磁力链接 / 托盘唤起）统一在这里落地 */
function handleExternal(url, autoStart) {
  const u = (url || '').trim();
  if (!u) return;
  setPage('queue');
  const input = document.getElementById('urlInput');
  input.value = u;
  toast(u.startsWith('magnet:') ? '收到磁力链接，正在解析' : '收到下载链接，正在解析');
  if (autoStart) state.externalStart = true;
  analyze();
}

let parsing = false;
let adding = false;

async function analyze() {
  const u = document.getElementById('urlInput').value.trim();
  if (!u) { toast('先粘一个链接再解析'); focusUrl(); return; }
  if (parsing) return;
  if (!/^(https?:\/\/|magnet:)/.test(u)) { toast('只支持 http/https 链接或磁力链'); return; }
  const btn = document.getElementById('btnParse');
  parsing = true;
  btn.disabled = true; btn.textContent = '解析中…';
  document.getElementById('analysis').classList.add('hidden');
  try {
    const a = TAURI ? await inv('analyze_url', { url: u }) : demoAnalyze(u);
    state.analysis = a; state.sel = 0;
    renderAnalysis();
    if (state.externalStart) {
      // 扩展里点的下载：解析成功就立刻排进队列开始下
      state.externalStart = false;
      if (a && a.ok) startDownload();
    }
  } catch (e) {
    toast('解析失败：' + (e.message || e));
  } finally {
    parsing = false;
    btn.innerHTML = `<svg viewBox="0 0 24 24" class="ico"><path d="M13.2 3 5.6 13.6h5.6L10 21l7.6-10.6h-5.6z"/></svg>解析`;
    syncActions();
  }
}

function focusUrl() {
  const input = document.getElementById('urlInput');
  input.focus();
  input.select();
  document.getElementById('body').scrollTo({ top: 0, behavior: 'smooth' });
  const row = document.getElementById('urlRow');
  row.classList.remove('pulse');
  void row.offsetWidth;
  row.classList.add('pulse');
}

async function startDownload() {
  const u = document.getElementById('urlInput').value.trim();
  if (!u) { focusUrl(); return; }
  if (adding) return;
  adding = true;
  try {
    // 去重必须对着后端最新队列判断：本地 state 有轮询延迟，
    // 之前就是拿着过期快照放行，结果 toast 说"已在队列"、后端又加了一条
    if (TAURI) {
      try {
        const fresh = await inv('list_tasks');
        if (Array.isArray(fresh)) state.tasks = fresh;
      } catch (_) { }
    }
    const existing = state.tasks.find(t => t.url === u && t.status !== 'removed');
    if (existing) {
      toast('这个链接已经在队列里了，去队列里点它就行');
      state.analysis = null;
      document.getElementById('analysis').classList.add('hidden');
      return;
    }
    const cards = state.cards || [];
    const card = cards[state.sel] || null;
    const a = state.analysis || {};
    const sel = card ? card.id : null;
    const pickExt = String((card && card.ext) || a.fmt || '').toUpperCase();
    const kind = /^(MP3|M4A|FLAC|WAV|OPUS|AAC)$/.test(pickExt) ? 'audio' : (a.kind || null);
    // 把解析到的标题/类型/体积一并交给后端，任务卡才不会显示成 URL 尾巴和 0 B
    await inv('add_task', {
      url: u, dir: null, sel,
      name: a.name || null,
      kind,
      fmt: pickExt || null,
      total: (card && card.size) || 0,
      res: (card && card.head) || null,
    });
    toast('已加入下载队列');
    state.analysis = null;
    document.getElementById('analysis').classList.add('hidden');
    document.getElementById('urlInput').value = '';
    refresh();
  } catch (e) {
    toast('添加失败：' + (e.message || e));
  } finally {
    adding = false;
  }
}

/* ---------------- 统计与面板 ---------------- */
function renderStats() {
  const s = state.stats || {};
  const live = liveTasks();
  let activeSegs = 0;
  for (const t of live) if (t.status === 'active') activeSegs += Math.max(1, (t.segments || []).length);

  setText('statDown', speed(s.downloadSpeed || 0));
  setText('statThreads', activeSegs);
  const diskEl = document.getElementById('statDisk');
  if (diskEl) {
    const dir = s.dir || '--';
    if (diskEl.textContent !== dir) diskEl.textContent = dir;
    if (diskEl.title !== (s.dir || '')) diskEl.title = s.dir || '';
  }
  setText('statFree', s.freeSpace ? bytes(s.freeSpace) : '--');

  const pill = document.getElementById('enginePill');
  pill.classList.toggle('off', !s.engine);
  const pillText = pill.querySelector('b');
  if (pillText && pillText.textContent !== (s.engine ? '引擎已激活' : '引擎未连接')) {
    pillText.textContent = s.engine ? '引擎已激活' : '引擎未连接';
  }

  const th = (state.settings && state.settings.threads) || 8;
  const cc = (state.settings && state.settings.concurrency) || 3;
  const poolNow = Math.min(activeSegs, th * cc);
  setText('poolNow', poolNow);
  setText('poolNow2', poolNow);
  setText('poolMax', th * cc);
  setText('poolMax2', th * cc);
  setText('segCount', th);

  // 侧栏存储卡
  const total = s.totalSpace || 0, used = s.usedSpace || 0;
  const p = total ? Math.round((used / total) * 100) : 0;
  setText('diskPct', total ? p + '%' : '--%');
  const diskBar = document.getElementById('diskBar');
  const diskW = (total ? p : 0) + '%';
  if (diskBar && diskBar.style.width !== diskW) diskBar.style.width = diskW;
  setText('diskUsed', total ? bytes(used) : '--');
  setText('diskTotal', total ? bytes(total) : '--');

  const es = document.getElementById('engineState');
  if (es) {
    const txt = s.engine ? '运行中' : '不可用';
    const cls = 'state ' + (s.engine ? 'ok' : 'bad');
    if (es.textContent !== txt) es.textContent = txt;
    if (es.className !== cls) es.className = cls;
  }
  const ys = document.getElementById('ytdlpState');
  if (ys) {
    const txt = s.ytdlp ? '已安装' : '未安装';
    const cls = 'state ' + (s.ytdlp ? 'ok' : 'bad');
    if (ys.textContent !== txt) ys.textContent = txt;
    if (ys.className !== cls) ys.className = cls;
  }
  if (s.dir) setText('setDir', shortPath(s.dir));
}

function emptyBlock(kind) {
  if (kind === 'sniff') {
    return `<div class="mini-empty">
      <span class="me-ico"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.6"/><circle cx="12" cy="12" r="1.6"/><path d="M12 12 17.4 6.6"/></svg></span>
      <b>还没有嗅探到资源</b>
      <p>在浏览器安装 FastSave 扩展后，打开视频页面点右上角的下载角标，视频地址就会出现在这里。</p>
      <button class="ghost sm" data-act="copy-ext">复制扩展目录</button>
    </div>`;
  }
  return `<div class="mini-empty">
    <span class="me-ico"><svg viewBox="0 0 24 24"><path d="M4.6 7.4h14.8"/><path d="M9.4 7.4V5.6h5.2v1.8"/><path d="M6.8 7.4l.9 11.8h8.6l.9-11.8"/></svg></span>
    <b>回收站是空的</b>
    <p>在任务卡上点「✕ 移除」的任务会先放到这里，随时可以恢复；彻底删除后就不能找回了。</p>
  </div>`;
}

function renderTrash() {
  const removed = state.tasks.filter(t => t.status === 'removed');
  const list = document.getElementById('trashList');
  const cnt = document.getElementById('trashCount');
  if (cnt) cnt.textContent = `${removed.length} 条`;
  if (!removed.length) {
    list.innerHTML = emptyBlock('trash');
    return;
  }
  list.innerHTML = removed.map(t => `
    <div class="simple-row">
      <div class="info"><div class="t">${esc(t.name)}</div><div class="u">已移除 · ${bytes(t.total || t.done)}</div></div>
      <button class="icon-btn" data-act="restore" data-id="${t.id}" title="恢复到队列">${ICON.restore}</button>
      <button class="icon-btn danger" data-act="purge" data-id="${t.id}" title="彻底删除">${ICON.close}</button>
    </div>`).join('');
}

function renderSniff() {
  const list = document.getElementById('sniffList');
  const cnt = document.getElementById('sniffCount');
  const clr = document.getElementById('btnClearSniff');
  if (cnt) cnt.textContent = `${state.sniff.length} 条`;
  if (clr) clr.classList.toggle('hidden', !state.sniff.length);
  const all = document.getElementById('btnSniffAll');
  if (all) {
    all.disabled = !state.sniff.length;
    const tip = state.sniff.length ? '把列表里的资源全部加入下载队列' : '列表里还没有资源';
    all.title = tip; all.setAttribute('data-tip', tip);
  }
  if (!state.sniff.length) {
    list.innerHTML = emptyBlock('sniff');
    return;
  }
  list.innerHTML = state.sniff.map(s => `
    <div class="simple-row">
      <div class="info"><div class="t">${esc(s.title || s.url)}</div><div class="u">${esc(s.url)}</div></div>
      <button class="ghost sm" data-act="sniff-add" data-id="${s.id}">${ICON.plus} 加入下载</button>
    </div>`).join('');
}

/* 剪贴板历史 */
const CLIP_KEY = 'fs_clip_hist';
function clipHistory() { try { return JSON.parse(localStorage.getItem(CLIP_KEY) || '[]'); } catch { return []; } }
function pushClip(text) {
  const u = String(text || '').trim();
  if (!u) return;
  const list = clipHistory().filter(x => x !== u);
  list.unshift(u);
  localStorage.setItem(CLIP_KEY, JSON.stringify(list.slice(0, 8)));
}
function renderClipPop() {
  const list = clipHistory();
  const box = document.getElementById('clipList');
  box.innerHTML = list.length
    ? list.map(x => `<button class="pop-item" data-clip="${esc(x)}">${esc(x)}</button>`).join('')
    : '<div class="pop-empty">还没有记录，点输入框右边的「粘贴」会存进来</div>';
}

/* ---------------- 设置 ---------------- */
async function loadSettings() {
  if (!TAURI) {
    state.settings = { dir: '/Users/admin/Downloads', concurrency: 3, threads: 8, limit: 0 };
    fillSettings();
    return;
  }
  try { state.settings = await inv('get_settings'); fillSettings(); } catch { }
}
function fillSettings() {
  const s = state.settings || {};
  document.getElementById('setDir').textContent = shortPath(s.dir || '--');
  document.getElementById('setConcurrency').value = s.concurrency ?? 3;
  document.getElementById('setLimit').value = s.limit ?? 0;
  document.getElementById('setThreads').value = s.threads ?? 8;
  if (state.update && state.update.current) document.getElementById('verNow').textContent = 'v' + state.update.current;
  const tg = (id, on) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('on', !!on);
    el.setAttribute('aria-checked', on ? 'true' : 'false');
  };
  tg('setCloseTray', s.close_to_tray !== false);
  tg('setMinTray', s.min_to_tray);
  tg('setAutostart', s.autostart);
  tg('setStartHidden', s.start_hidden);
  tg('setMagnet', s.magnet_handler);
  const mode = s.sniff_mode || 'ask';
  document.querySelectorAll('#sniffMode .seg-btn').forEach(b => {
    const on = b.dataset.mode === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  setSniffHint(mode);
}

const SNIFF_HINTS = {
  ask: '只进列表，点了才下',
  queue: '先进队列但暂停着，不占带宽',
  auto: '命中直接开始下',
};
function setSniffHint(mode) {
  const el = document.getElementById('sniffHint');
  if (el) el.textContent = SNIFF_HINTS[mode] || SNIFF_HINTS.ask;
}

/* ---------------- 引擎版本 / 更新 ---------------- */
async function loadToolVersions() {
  const put = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.textContent = v || '--';
  };
  if (!TAURI) { put('verAria', '1.37.0'); put('verYtdlp', '2026.11.23'); put('verFfmpeg', '9.1'); return; }
  try {
    const v = await inv('tool_versions');
    put('verAria', v.aria2);
    put('verYtdlp', v.ytdlp);
    put('verFfmpeg', v.ffmpeg);
  } catch (e) { /* 读不到就保持 -- */ }
}

async function updateYtdlp(btn) {
  const msg = document.getElementById('ytdlpMsg');
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '更新中…';
  if (msg) { msg.classList.remove('hidden', 'bad'); msg.textContent = '正在连 yt-dlp 官方源，检查版本…'; }
  try {
    const out = await inv('update_ytdlp');
    const lines = String(out || '').trim().split('\n').filter(Boolean);
    const brief = lines.slice(-2).join('\n');
    if (msg) { msg.classList.remove('hidden', 'bad'); msg.textContent = brief || '已处理完成'; }
  } catch (e) {
    if (msg) { msg.classList.remove('hidden'); msg.classList.add('bad'); msg.textContent = '更新失败：' + String(e && e.message ? e.message : e); }
  } finally {
    btn.disabled = false; btn.textContent = old;
    loadToolVersions();
  }
}

/* ---------------- 版本与更新 ------------- */
const UPDATE_API = 'https://api.github.com/repos/logicloop86/FastSave/releases/latest';
const RELEASES_PAGE = 'https://github.com/logicloop86/FastSave/releases';
const MY_VERSION = '0.4.0';

function versionOf(i) { return (String(i).match(/\d+/g) || []).map(Number); }
function isNewer(a, b) {
  const pa = versionOf(a), pb = versionOf(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

const UPD_TTL = 6 * 3600 * 1000;
function readUpdCache() {
  try {
    const c = JSON.parse(localStorage.getItem('fs_upd') || 'null');
    return c && c.info && Date.now() - c.at < UPD_TTL ? c.info : null;
  } catch { return null; }
}
function writeUpdCache(info) {
  try { localStorage.setItem('fs_upd', JSON.stringify({ at: Date.now(), info })); } catch { }
}

/* 走 WebView 的 fetch（会自动用系统代理），只读 GitHub 公开 releases 接口 */
async function checkUpdate(manual) {
  if (!manual) {
    const cached = readUpdCache();
    if (cached) {
      state.update = cached;
      if (cached.newer) markNewVersion(cached);
      return;
    }
  }
  const btn = document.getElementById('btnCheckUpd');
  if (btn && manual) { btn.disabled = true; btn.textContent = '检查中…'; }
  try {
    const r = await fetch(UPDATE_API, { headers: { Accept: 'application/vnd.github+json' } });
    if (r.status === 404) throw new Error('仓库还没有发布 Release，暂时没有可查的版本');
    if (r.status === 403) throw new Error('GitHub 接口被限流了（403），过一会儿再试，或直接去 Releases 页');
    if (r.status === 401) throw new Error('GitHub 接口需要登录（401）');
    if (!r.ok) throw new Error('GitHub 返回 ' + r.status);
    const j = await r.json();
    const latest = String(j.tag_name || '').replace(/^v/i, '');
    const info = {
      current: MY_VERSION,
      latest,
      newer: !!latest && isNewer(latest, MY_VERSION),
      notes: String(j.body || ''),
      url: j.html_url || RELEASES_PAGE,
      published: String(j.published_at || ''),
    };
    state.update = info;
    writeUpdCache(info);
    if (manual || info.newer) renderUpdateBox(info);
    if (info.newer) markNewVersion(info);
  } catch (e) {
    if (manual) renderUpdateBox(null, String((e && e.message) || e));
  } finally {
    if (btn && manual) { btn.disabled = false; btn.textContent = '检查更新'; }
  }
}

function renderUpdateBox(info, err) {
  const box = document.getElementById('updBox');
  if (!box) return;
  if (err) {
    box.classList.remove('hidden');
    box.innerHTML = `<div class="upd-err">${esc(err)}</div>
      <div class="upd-foot"><button class="ghost sm" id="btnRelPage">打开发布页看看</button></div>`;
    const p = document.getElementById('btnRelPage');
    if (p) p.addEventListener('click', () => inv('open_url', { url: RELEASES_PAGE }).catch(() => { }));
    return;
  }
  if (!info) return;
  if (!info.newer) {
    box.classList.remove('hidden');
    box.innerHTML = `<div class="upd-ok">已是最新版本（v${esc(info.current)}），没有可更新的内容。</div>`;
    return;
  }
  const lines = String(info.notes || '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 20);
  let bullets = 0;
  const notes = lines.map((line) => {
    const clean = line.replace(/`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    if (/^#{1,6}\s/.test(clean)) return `<div class="upd-sec">${esc(clean.replace(/^#{1,6}\s+/, ''))}</div>`;
    const body = clean.replace(/^[-*+]\s+|^\d+\.\s+/, '');
    if (/^[-*+]\s|^\d+\.\s/.test(clean)) {
      if (bullets >= 6) return '';
      bullets += 1;
      return `<div class="upd-li">${esc(body)}</div>`;
    }
    return `<div class="upd-li upd-plain">${esc(body)}</div>`;
  }).join('');
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="upd-head"><b>发现新版本 v${esc(info.latest)}</b><span>当前 v${esc(info.current)}</span></div>
    <div class="upd-notes">${notes || '<div class="upd-li upd-plain">这个版本没有写更新说明</div>'}</div>
    <div class="upd-foot"><button class="btn-run" id="btnUpdGo">去下载 v${esc(info.latest)}</button></div>`;
  const go = document.getElementById('btnUpdGo');
  if (go) go.addEventListener('click', () => inv('open_url', { url: info.url }).catch(() => { }));
  box.scrollIntoView({ block: 'nearest' });
}

function markNewVersion(info) {
  const badge = document.getElementById('verBadge');
  if (!badge) return;
  badge.textContent = '有新版本';
  badge.classList.add('ver-new');
  badge.title = `v${info.latest} 可用，点开偏好设置查看`;
}

/* 队列页顶部的「嗅探到 N 个资源」提示条：只提醒，不打断 */
function renderSniffBar() {
  const bar = document.getElementById('sniffBar');
  if (!bar) return;
  const n = (state.sniff || []).length;
  const quiet = (state.settings || {}).sniff_mode === 'auto';
  const show = n > 0 && state.page === 'queue' && !quiet && !state.sniffMuted;
  bar.classList.toggle('hidden', !show);
  const c = document.getElementById('sbCount');
  if (c) c.textContent = n;
}
function toggleOf(id) {
  const el = document.getElementById(id);
  return !!(el && el.classList.contains('on'));
}
async function saveSettings(patch) {
  if (!TAURI) return;
  try {
    state.settings = await inv('set_settings', Object.assign({
      concurrency: +(document.getElementById('setConcurrency').value || 3),
      limit: +(document.getElementById('setLimit').value || 0),
      threads: +(document.getElementById('setThreads').value || 8),
    }, patch || {}));
    fillSettings();
    refresh();
  } catch (e) { toast('保存失败：' + (e.message || e)); }
}

/* ---------------- 页面与弹窗 ---------------- */
function syncTabs() {
  document.querySelectorAll('#sideNav .side-item').forEach(el => {
    let active = false;
    if (el.dataset.page === 'sniff') active = state.page === 'sniff';
    else if (el.dataset.page === 'trash') active = state.page === 'trash';
    else if (state.page === 'queue') {
      active = el.dataset.view === 'done' ? state.view === 'done' : state.view !== 'done';
    }
    el.classList.toggle('active', active);
  });
}
function closeClipPop() {
  const pop = document.getElementById('clipPop');
  if (pop) pop.classList.add('hidden');
}
function setPage(page) {
  state.page = page;
  closeClipPop();
  document.getElementById('viewQueue').classList.toggle('hidden', page !== 'queue');
  document.getElementById('viewSniff').classList.toggle('hidden', page !== 'sniff');
  document.getElementById('viewTrash').classList.toggle('hidden', page !== 'trash');
  if (page === 'sniff') renderSniff();
  if (page === 'trash') renderTrash();
  syncTabs();
}
function switchSetPane(name, remember) {
  document.querySelectorAll('#setTabs .set-tab').forEach(t => {
    const on = t.dataset.pane === name;
    t.classList.toggle('on', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('#setModal .set-page').forEach(p => {
    p.classList.toggle('on', p.dataset.page === name);
  });
  // 退出应用是全局危险操作，只在“关于”页露出，避免在其他设置页误触
  const btnQuit = document.getElementById('btnQuit');
  if (btnQuit) btnQuit.classList.toggle('hidden', name !== 'about');
  if (remember !== false) { try { localStorage.setItem('fs_set_pane', name); } catch { } }
}

function openModal(id) {
  closeClipPop();
  document.getElementById(id).classList.remove('hidden');
  if (id === 'setModal') {
    fillSettings();
    loadToolVersions();
    let last = 'dl';
    try { last = localStorage.getItem('fs_set_pane') || 'dl'; } catch { }
    switchSetPane(last, false);
  }
  syncTabs();
}
function closeAllModals() {
  document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden'));
  document.getElementById('clipPop').classList.add('hidden');
  syncTabs();
}

/* ---------------- 通用 ---------------- */
let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('__toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

async function refresh() {
  if (!TAURI) { renderTasks(); renderCounts(); renderStats(); return; }
  if (refreshInFlight || document.hidden) return;
  refreshInFlight = true;
  lastRefreshAt = performance.now();
  try {
    const [tasks, stats, sniff] = await Promise.all([inv('list_tasks'), inv('stats'), inv('list_sniff')]);
    state.tasks = tasks || [];
    state.stats = stats || null;
    const prevIds = new Set((state.sniff || []).map(s => s.id));
    state.sniff = sniff || [];
    if (state.sniff.some(s => !prevIds.has(s.id))) state.sniffMuted = false;
    renderTasks(); renderCounts(); renderStats(); renderSniffBar();

    const sniffSig = state.sniff.map(s => `${s.id}\u0001${s.title || ''}\u0001${s.url || ''}`).join('\u0002');
    if (state.page === 'sniff' && sniffSig !== lastSniffSig) renderSniff();
    lastSniffSig = sniffSig;

    if (state.page === 'trash') {
      const trashSig = state.tasks.filter(t => t.status === 'removed').map(t => `${t.id}\u0001${t.name || ''}\u0001${t.total || 0}`).join('\u0002');
      if (trashSig !== lastTrashSig) renderTrash();
      lastTrashSig = trashSig;
    }
  } catch (e) { console.warn('refresh failed', e); }
  finally { refreshInFlight = false; }
}

/* ---------------- 全窗口拖动 ----------------
   判据：按下点没有可交互语义（不是表单控件 / 按钮 / 链接 / 标签 / 可编辑区），
   左键移动超过阈值、且没在选文字，才把这一下判成"拖窗口"。
   这样单击仍是单击，拖选仍是拖选，只有"想移动窗口"的动作才会移窗口。 */
function bindGlobalDrag(appWin) {
  if (!TAURI) return;   // 浏览器预览没有窗口 API

  const BLOCK = 'input, textarea, select, button, a, label, [contenteditable="true"], [data-nodrag], .no-drag';
  const DRAG_T = 4;
  const dpr = window.devicePixelRatio || 1;
  let pend = null;
  let moved = false;
  let lastDx = 0;
  let lastDy = 0;
  let raf = 0;

  function flushMove() {
    raf = 0;
    inv('win_drag_to', { dx: lastDx, dy: lastDy }).catch(() => { });
  }

  // 按住的位置是不是某层容器的滚动条，是就把这次拖动留给滚动条
  function onScrollbar(e) {
    let el = e.target;
    while (el && el !== document.body) {
      const cs = getComputedStyle(el);
      const oy = cs.overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 2) {
        const r = el.getBoundingClientRect();
        const bw = parseFloat(cs.borderRightWidth) || 0;
        const sb = el.offsetWidth - el.clientWidth - (parseFloat(cs.borderLeftWidth) || 0) - bw;
        if (sb > 2 && e.clientX > r.right - bw - sb) return true;
        return false;
      }
      el = el.parentElement;
    }
    return false;
  }

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const t = e.target;
    if (!t || typeof t.closest !== 'function') return;
    if (t.closest(BLOCK)) return;
    if (onScrollbar(e)) return;
    // 用屏幕坐标算位移：窗口会跟着鼠标走，clientX 会因此"追不上"，screenX 不会
    pend = { x: e.screenX, y: e.screenY };
    moved = false;
  }, true);

  // 移动：第一次超过阈值时记原点，之后按物理位移直接挪窗口（rAF 合帧，不刷 IPC）
  document.addEventListener('pointermove', (e) => {
    if (!pend) return;
    const dx = e.screenX - pend.x;
    const dy = e.screenY - pend.y;
    if (!moved) {
      if (Math.abs(dx) + Math.abs(dy) < DRAG_T) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().length > 0) { pend = null; return; }
      moved = true;
      inv('win_drag_begin').catch(() => {
        // 老版本内核没有手动拖窗命令，退回原生 startDragging
        try { if (appWin && appWin.startDragging) appWin.startDragging(); } catch (_) { }
      });
    }
    lastDx = dx * dpr;
    lastDy = dy * dpr;
    if (!raf) raf = requestAnimationFrame(flushMove);
  }, true);

  const stop = () => {
    if (moved) {
      // 松手时最后一小段位移还压在 rAF 里，直接取消动画会让窗口停在倒数第二帧的位置
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      inv('win_drag_to', { dx: lastDx, dy: lastDy })
        .catch(() => { })
        .then(() => inv('win_drag_end').catch(() => { }));
    }
    pend = null;
    moved = false;
    lastDx = lastDy = 0;
  };
  document.addEventListener('pointerup', stop, true);
  document.addEventListener('pointercancel', stop, true);
  window.addEventListener('blur', stop);
}

/* ---------------- 事件 ---------------- */
function bindEvents() {
  // 平台适配：Windows 上不使用 macOS 红绿灯留白
  if (!/Mac|iPhone|iPad/.test(navigator.userAgent)) document.body.classList.add('win');

  // Windows 无边框窗口：自绘最小化 / 最大化 / 关闭
  const winApi = window.__TAURI__ && window.__TAURI__.window;
  const appWin = winApi ? winApi.getCurrentWindow() : null;
  document.querySelectorAll('[data-win]').forEach(b => b.addEventListener('click', async () => {
    if (!appWin) return;
    try {
      const act = b.dataset.win;
      if (act === 'min') {
        if (state.settings && state.settings.min_to_tray) await inv('hide_to_tray');
        else await appWin.minimize();
      } else if (act === 'max') await appWin.toggleMaximize();
      else await appWin.close();
    } catch (err) { console.warn('window action failed', err); }
  }));

  // 全窗口拖动：无边框窗口下，除交互控件外的任意位置按住拖动都能移窗
  bindGlobalDrag(appWin);

  // 顶栏 / 投放区快捷入口
  const openers = document.querySelectorAll('[data-open]');
  openers.forEach(b => b.addEventListener('click', () => openModal(b.dataset.open)));
  const settingsBtns = ['btnSettings', 'btnAvatar'];
  settingsBtns.forEach(id => { const el = document.getElementById(id); if (el) el.addEventListener('click', () => openModal('setModal')); });

  // 队列视图切换（全部 / 下载中 / 已完成）
  document.getElementById('qTabs').addEventListener('click', e => {
    const b = e.target.closest('.qtab');
    if (!b) return;
    state.view = b.dataset.qview;
    renderTasks(); renderCounts();
  });
  // 全局搜索：输入防抖，避免每敲一个字就把过滤后的列表重排一次
  const search = document.getElementById('globalSearch');
  let searchTimer = null;
  search.addEventListener('input', () => {
    const v = search.value.trim();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.query === v) return;
      state.query = v;
      renderTasks();
    }, 140);
  });
  search.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const q = search.value.trim();
    if (/^(https?:\/\/|magnet:)/.test(q)) {
      clearTimeout(searchTimer);
      document.getElementById('urlInput').value = q;
      search.value = '';
      state.query = '';
      renderTasks();
      analyze();
    } else {
      e.preventDefault();
    }
  });
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (state.page !== 'queue') setPage('queue');
      search.focus(); search.select();
    }
  });
  // Windows 上没有 ⌘，快捷键提示按平台显示
  const kbdHint = document.querySelector('.kbd');
  if (kbdHint && !/Mac|iPhone|iPad/.test(navigator.platform || '')) kbdHint.textContent = 'Ctrl K';

  // 侧栏
  document.getElementById('sideNav').addEventListener('click', e => {
    const b = e.target.closest('.side-item');
    if (!b) return;
    if (b.dataset.page) { setPage(b.dataset.page); return; }
    state.view = b.dataset.view;
    setPage('queue');
    renderTasks(); renderCounts();
  });
  document.getElementById('kindList').addEventListener('click', e => {
    const b = e.target.closest('.kind-item');
    if (!b) return;
    const k = b.dataset.kind;
    if (state.kinds.has(k)) state.kinds.delete(k); else state.kinds.add(k);
    renderTasks(); renderCounts();
  });
  document.getElementById('btnClearFilter').addEventListener('click', () => {
    state.view = 'all'; state.kinds.clear(); state.query = '';
    document.getElementById('globalSearch').value = '';
    renderTasks(); renderCounts();
  });

  // 输入与解析
  document.getElementById('btnParse').addEventListener('click', analyze);
  const urlInput = document.getElementById('urlInput');
  urlInput.addEventListener('input', () => syncActions());
  urlInput.addEventListener('paste', () => setTimeout(syncActions, 0));
  document.getElementById('urlInput').addEventListener('keydown', e => { if (e.key === 'Enter') analyze(); });
  document.getElementById('btnPaste').addEventListener('click', async () => {
    try {
      const t = await inv('clipboard_text');
      if (t) {
        document.getElementById('urlInput').value = t;
        pushClip(t);
        analyze();
      } else toast('剪贴板里没有文本');
    } catch (e) { toast('读不到剪贴板：' + (e.message || e)); }
  });
  document.getElementById('btnStart').addEventListener('click', startDownload);
  document.getElementById('qList').addEventListener('click', e => {
    const b = e.target.closest('[data-q]');
    if (!b) return;
    state.sel = +b.dataset.q;
    renderAnalysis();
  });

  // 队列操作
  document.getElementById('taskList').addEventListener('click', async e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const { act, id } = btn.dataset;
    const t = state.tasks.find(x => x.id === id);
    try {
      if (act === 'play') await inv('open_task_file', { id });
      else if (act === 'folder') await inv('open_task_dir', { id });
      else if (act === 'copy') { if (t) { await inv('write_clipboard', { text: t.url }); toast('链接已复制'); } }
      else if (act === 'pause') await inv('pause_task', { id });
      else if (act === 'resume') await inv('resume_task', { id });
      else if (act === 'remove') await inv('remove_task', { id });
      refresh();
    } catch (er) { toast(String(er.message || er)); }
  });
  document.getElementById('btnPauseAll').addEventListener('click', () => inv('pause_all').then(refresh).catch(() => { }));
  document.getElementById('btnResumeAll').addEventListener('click', () => inv('resume_all').then(refresh).catch(() => { }));
  document.getElementById('btnClearDone').addEventListener('click', () => inv('clear_completed').then(refresh).catch(() => { }));

  // 剪贴板历史
  const toggleClip = (btn) => {
    renderClipPop();
    const pop = document.getElementById('clipPop');
    const willOpen = pop.classList.contains('hidden');
    if (willOpen) {
      const r = btn.getBoundingClientRect();
      pop.style.top = Math.round(r.bottom + 8) + 'px';
      pop.style.right = Math.round(window.innerWidth - r.right) + 'px';
    }
    pop.classList.toggle('hidden', !willOpen);
  };
  const clipTop = document.getElementById('btnClip');
  if (clipTop) clipTop.addEventListener('click', e => toggleClip(e.currentTarget));
  const clip2 = document.getElementById('btnClip2');
  if (clip2) clip2.addEventListener('click', e => toggleClip(e.currentTarget));
  document.getElementById('btnClipClear').addEventListener('click', () => { localStorage.removeItem(CLIP_KEY); renderClipPop(); });
  document.getElementById('clipList').addEventListener('click', e => {
    const b = e.target.closest('[data-clip]');
    if (!b) return;
    document.getElementById('urlInput').value = b.dataset.clip;
    closeClipPop();
    analyze();
  });
  // 点空白处 / 别处即收起剪贴板历史（按钮自身除外，否则会关了又开）
  document.addEventListener('pointerdown', e => {
    if (document.getElementById('clipPop').classList.contains('hidden')) return;
    if (e.target.closest('#clipPop')) return;
    if (e.target.closest('#btnClip, #btnClip2')) return;
    closeClipPop();
  }, true);
  window.addEventListener('blur', closeClipPop);

  // 弹窗关闭
  document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => {
    document.getElementById(b.dataset.close).classList.add('hidden');
    syncTabs();
  }));
  document.querySelectorAll('.modal').forEach(m => {
    m.addEventListener('click', e => { if (e.target === m) { m.classList.add('hidden'); syncTabs(); } });
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    closeAllModals();
  });

  // 设置
  ['setConcurrency', 'setLimit', 'setThreads'].forEach(id => document.getElementById(id).addEventListener('change', () => saveSettings()));
  document.getElementById('btnSetDir').addEventListener('click', changeDir);
  document.getElementById('btnChangeDir').addEventListener('click', changeDir);
  document.getElementById('btnExtDir').addEventListener('click', () => inv('copy_extension_path').catch(() => { }));
  const setTabs = document.getElementById('setTabs');
  if (setTabs) {
    setTabs.addEventListener('click', e => {
      const b = e.target.closest('.set-tab');
      if (b) switchSetPane(b.dataset.pane);
    });
    // 竖向导航：上下键切换分类，鼠标之外也能用
    setTabs.addEventListener('keydown', e => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const tabs = [...setTabs.querySelectorAll('.set-tab')];
      const i = tabs.indexOf(document.activeElement);
      const next = tabs[(i + (e.key === 'ArrowDown' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      switchSetPane(next.dataset.pane);
    });
  }
  const updY = document.getElementById('btnUpdYtdlp');
  if (updY) updY.addEventListener('click', () => updateYtdlp(updY));
  document.getElementById('btnQuit').addEventListener('click', () => inv('quit_app').catch(() => { }));
  document.getElementById('btnCheckUpd').addEventListener('click', () => checkUpdate(true));
  const REPO = 'https://github.com/logicloop86/FastSave';
  document.getElementById('btnRepo').addEventListener('click', () => inv('open_url', { url: REPO }).catch(() => { }));
  document.getElementById('btnIssue').addEventListener('click', () => inv('open_url', { url: REPO + '/issues/new' }).catch(() => { }));

  // 后台 / 开机启动开关：点一下即存，失败回滚
  const SWITCH_KEY = {
    setCloseTray: 'close_to_tray',
    setMinTray: 'min_to_tray',
    setAutostart: 'autostart',
    setStartHidden: 'start_hidden',
    setMagnet: 'magnet_handler',
  };
  Object.keys(SWITCH_KEY).forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', async () => {
      const on = !el.classList.contains('on');
      el.classList.toggle('on', on);
      el.setAttribute('aria-checked', on ? 'true' : 'false');
      const key = SWITCH_KEY[id];
      try {
        state.settings = await inv('set_settings', Object.assign({
          concurrency: +(document.getElementById('setConcurrency').value || 3),
          limit: +(document.getElementById('setLimit').value || 0),
          threads: +(document.getElementById('setThreads').value || 8),
        }, { [key]: on }));
      } catch (e) {
        el.classList.toggle('on', !on);
        el.setAttribute('aria-checked', !on ? 'true' : 'false');
        toast('保存失败：' + (e.message || e));
      }
    });
  });

  // 嗅探处理方式：只提醒 / 先入队不下载 / 直接开始
  const segMode = document.getElementById('sniffMode');
  if (segMode) {
    segMode.addEventListener('click', e => {
      const b = e.target.closest('.seg-btn');
      if (!b || b.classList.contains('on')) return;
      document.querySelectorAll('#sniffMode .seg-btn').forEach(x => { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
      b.classList.add('on');
      b.setAttribute('aria-pressed', 'true');
      setSniffHint(b.dataset.mode);
      saveSettings({ sniff_mode: b.dataset.mode });
    });
  }

  // 托盘菜单动作 + 外部链接（第二个实例转发 / 磁力链接）
  const evtApi = window.__TAURI__ && window.__TAURI__.event;
  if (evtApi) {
    evtApi.listen('fs-tray', async e => {
      try {
        if (e.payload === 'start') await inv('resume_all');
        else if (e.payload === 'pause') await inv('pause_all');
        refresh();
      } catch (er) { toast(String(er.message || er)); }
    });
    evtApi.listen('fs-external', e => handleExternal(String(e.payload || '')));
  // 浏览器扩展里点「下载当前视频」= 明确要下，落地后解析完直接开始，不再等用户二次确认
  evtApi.listen('fs-grab', e => handleExternal(String(e.payload || ''), true));
  }
  if (TAURI) {
    inv('take_pending_url').then(u => { if (u) handleExternal(u); }).catch(() => { });
  }

  // 目录选择器
  document.getElementById('dirModal').addEventListener('click', e => {
    if (e.target.closest('[data-dir-more]')) {
      state.dirShown = (state.dirShown || DIR_RENDER_LIMIT) + DIR_RENDER_LIMIT;
      renderDirBrowse();
      return;
    }
    const b = e.target.closest('[data-dir]');
    if (b) loadDir(b.dataset.dir);
  });
  document.getElementById('btnDirUp').addEventListener('click', () => {
    const d = state.dirBrowse;
    if (d && d.parent) loadDir(d.parent);
  });
  document.getElementById('btnDirPick').addEventListener('click', async () => {
    const d = state.dirBrowse;
    if (!d) return;
    await saveSettings({ dir: d.path });
    closeAllModals();
    toast('下载目录已切换到 ' + shortPath(d.path));
  });

  // 回收站 / 嗅探
  document.getElementById('trashList').addEventListener('click', async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    try {
      if (b.dataset.act === 'restore') await inv('restore_task', { id: b.dataset.id });
      else await inv('purge_task', { id: b.dataset.id });
      refresh(); renderTrash();
    } catch (er) { toast(String(er.message || er)); }
  });
  document.getElementById('sniffList').addEventListener('click', async e => {
    const copy = e.target.closest('[data-act="copy-ext"]');
    if (copy) {
      try { await inv('copy_extension_path'); toast('扩展目录已复制并打开'); }
      catch (er) { toast('打开扩展目录失败'); }
      return;
    }
    const b = e.target.closest('[data-act="sniff-add"]'); if (!b) return;
    try { await inv('add_sniff_task', { id: b.dataset.id }); setPage('queue'); refresh(); }
    catch (er) { toast(String(er.message || er)); }
  });
  document.getElementById('btnClearSniff').addEventListener('click', () => inv('clear_sniff').then(() => { renderSniff(); refresh(); }).catch(() => { }));

  /* 嗅探：一键全部加入 + 队列页提示条 */
  const joinAllSniff = async () => {
    const n = state.sniff.length;
    if (!n) { toast('嗅探列表是空的'); return; }
    try {
      const added = await inv('add_all_sniff');
      toast(`已把 ${added || n} 个资源加入下载队列`);
      setPage('queue'); await refresh();
    } catch (er) { toast('加入失败：' + (er.message || er)); }
  };
  document.getElementById('btnSniffAll').addEventListener('click', joinAllSniff);
  document.getElementById('sbJoinAll').addEventListener('click', joinAllSniff);
  document.getElementById('sbView').addEventListener('click', () => setPage('sniff'));
  document.getElementById('sbClose').addEventListener('click', () => {
    state.sniffMuted = true;
    renderSniffBar();
  });

  // 分页加载
  document.getElementById('body').addEventListener('scroll', e => {
    const el = e.currentTarget;
    if (state.limit < filteredTasks().length && el.scrollTop + el.clientHeight >= el.scrollHeight - 240) {
      state.limit += 40;
      renderTasks();
    }
  });
}

/* ---------------- 应用内目录选择（替代系统超大文件夹对话框） ---------------- */
const FOLDER_ICO = '<svg viewBox="0 0 24 24" class="ico"><path d="M3.8 7.6h5.2l1.8 2.2h9.4v8.6H3.8z"/></svg>';

function pathCrumbs(p) {
  const raw = String(p || '');
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  const out = [];
  if (raw.startsWith('/')) {
    out.push({ label: '/', path: '/' });
    let acc = '';
    parts.forEach(s => { acc += '/' + s; out.push({ label: s, path: acc }); });
    return out;
  }
  let acc = '';
  parts.forEach((s, i) => {
    if (i === 0) { acc = s + '\\'; }
    else { acc = acc.replace(/\\$/, '') + '\\' + s; }
    out.push({ label: s, path: acc });
  });
  return out;
}

function renderDirBrowse() {
  const d = state.dirBrowse;
  if (!d) return;
  document.getElementById('dirCrumbs').innerHTML = pathCrumbs(d.path)
    .map(c => `<button class="crumb" data-dir="${esc(c.path)}">${esc(c.label)}</button>`)
    .join('<span class="crumb-sep">›</span>');
  const chips = [...(d.shortcuts || []), ...(d.roots || [])];
  document.getElementById('dirChips').innerHTML = chips
    .map(c => `<button class="dir-chip" data-dir="${esc(c.path)}">${FOLDER_ICO}${esc(c.name)}</button>`)
    .join('');
  const list = document.getElementById('dirList');
  const dirs = d.dirs || [];
  const showN = state.dirShown || DIR_RENDER_LIMIT;
  list.innerHTML = dirs.length
    ? dirs.slice(0, showN).map(x => `<div class="dir-row" data-dir="${esc(x.path)}">${FOLDER_ICO}<span>${esc(x.name)}</span></div>`).join('')
      + (dirs.length > showN
        ? `<button class="ghost sm" data-dir-more="1" style="margin:10px auto 0">再显示 ${Math.min(DIR_RENDER_LIMIT, dirs.length - showN)} 个（共 ${dirs.length} 个）</button>`
        : '')
    : `<div class="mini-empty slim"><b>这里没有子文件夹</b><p>可以直接点右下角「选择此目录」，或点上方任意一级返回。</p></div>`;
  const pEl = document.getElementById('dirPath');
  pEl.textContent = d.path;
  pEl.title = d.path;
  const up = document.getElementById('btnDirUp');
  up.disabled = !d.parent;
  up.style.opacity = d.parent ? '1' : '.45';
}

async function loadDir(p) {
  try {
    if (!TAURI) {
      state.dirBrowse = {
        path: p || 'D:\\downloads',
        parent: 'D:\\',
        dirs: [{ name: '电影', path: 'D:\\downloads\\电影' }, { name: '剧集', path: 'D:\\downloads\\剧集' },
               { name: '软件安装包', path: 'D:\\downloads\\软件安装包' }, { name: '临时', path: 'D:\\downloads\\临时' }],
        roots: [{ name: 'C 盘', path: 'C:\\' }, { name: 'D 盘', path: 'D:\\' }],
        shortcuts: [{ name: '下载', path: 'D:\\downloads' }, { name: '桌面', path: 'C:\\Users\\admin\\Desktop' }],
      };
    } else {
      state.dirBrowse = await inv('list_dirs', { path: p || null });
    }
    state.dirShown = DIR_RENDER_LIMIT;
    renderDirBrowse();
  } catch (e) { toast('无法读取该目录'); }
}

async function openDirModal() {
  openModal('dirModal');
  const start = (state.settings && state.settings.dir) || (state.stats && state.stats.dir) || null;
  await loadDir(start);
}

async function changeDir() {
  await openDirModal();
}

/* ---------------- 启动 ---------------- */
async function boot() {
  bindEvents();
  if (!TAURI) {
    state.tasks = DEMO_TASKS.slice();
    state.stats = { downloadSpeed: 105 * 1024 * 1024, freeSpace: 128.4 * 1024 * 1024 * 1024, totalSpace: 460 * 1024 * 1024 * 1024, usedSpace: 265 * 1024 * 1024 * 1024, engine: true, ytdlp: true, sniffPort: 17890, dir: '/Users/admin/Downloads' };
    state.settings = { dir: '/Users/admin/Downloads', concurrency: 3, threads: 8, limit: 0 };
    renderTasks(); renderCounts(); renderStats(); fillSettings();
  } else {
    await loadSettings();
    await refresh();
    // 有任务在动时 1s 刷一次；空闲时降到 3s，避免空转把 IPC 和 DOM 都叫醒
    setInterval(() => {
      if (document.hidden) return;
      const busy = state.tasks.some(t => ['active', 'waiting', 'merging'].includes(t.status));
      if (!busy && performance.now() - lastRefreshAt < 2800) return;
      refresh();
    }, 1000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
  setTimeout(() => checkUpdate(false), 4500);
  }
}

document.addEventListener('DOMContentLoaded', boot);













