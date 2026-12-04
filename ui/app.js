/* FastSave · 嗅探与极速下载控制台（左栏任务视图 + 顶栏导航 + 主控制台） */

const TAURI = window.__TAURI__ || null;
const inv = (cmd, args) => (TAURI ? TAURI.core.invoke(cmd, args) : Promise.reject(new Error('no-tauri')));

const state = {
  tasks: [],
  stats: null,
  settings: null,
  sniff: [],
  analysis: null,
  analysisUrl: '',
  taskDir: null,
  dirTarget: 'settings',
  sel: 0,
  limit: 40,
  page: 'queue',          // queue | sniff | trash
  view: 'all',            // all | downloading | done
  kinds: new Set(),       // video | audio | doc
  query: '',
  selectedId: null,
  sniffMuted: false,      // 用户点了「这批先忽略」
  pendingExternal: [],    // 正在解析时接收到的外部链接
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
  if (t.status === 'merging') return 100;
  if (!(t.total > 0) || t.totalEstimated) return null;
  return Math.min(99.9, Math.max(0, (t.done || 0) / t.total * 100));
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
  pause: '<svg viewBox="0 0 24 24" class="ico"><rect x="6" y="5" width="4.2" height="14" rx="1.2"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.2"/></svg>',
  deleted: '<svg viewBox="0 0 24 24"><path d="M7 3.5h6l4 4v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z"/><path d="M13 3.5v4.8h4M9.5 12l4 4m0-4-4 4"/></svg>',
  download: '<svg class="ico" viewBox="0 0 24 24"><path d="M12 3.8v10.4m-3.8-3.9 3.8 3.9 3.8-3.9M5 16.3v3a.9.9 0 0 0 .9.9h12.2a.9.9 0 0 0 .9-.9v-3"/></svg>',
  trash: '<svg class="ico" viewBox="0 0 24 24"><path d="M3.8 6.8h16.4M9 6.8V4.5h6v2.3M6 6.8l1 11.3a1.7 1.7 0 0 0 1.7 1.6h6.6a1.7 1.7 0 0 0 1.7-1.6l1-11.3M10 10v6M14 10v6"/></svg>',
  play: '<svg viewBox="0 0 24 24" class="ico"><path d="M8 5.6v12.8L18.8 12z"/></svg>',
  folder: '<svg viewBox="0 0 24 24" class="ico"><path d="M3 18V7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 18a2 2 0 0 0 2 2h13a2 2 0 0 0 2-1.6l1.2-6.1a1.8 1.8 0 0 0-1.8-2.3H6.2a2 2 0 0 0-1.9 1.7L3 18Z"/></svg>',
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

function taskDetails(t) {
  if (t.status === 'file-deleted') return '原下载位置找不到文件';
  const parts = [hostOf(t.url), String(t.fmt || '').toUpperCase()];
  const count = (t.segments || []).length;
  if (count > 1) parts.push(count + ' 段并行');
  if (t.source === 'ytdlp' && t.threads > 1) parts.push('最多 ' + t.threads + ' 路并行');
  if (t.status === 'done') parts.push(bytes(t.done || t.total));
  return parts.filter(part => part && part !== 'URL').map(esc).join(' <span aria-hidden="true">·</span> ');
}

function pillsHTML(t) {
  const labels = {
    active: ['run', '下载中'], paused: ['hold', '已暂停'], done: ['ok', '已完成'],
    'file-deleted': ['deleted', '已删除'], error: ['err', '失败'], waiting: ['mute', '排队中'], merging: ['run', '合并中'],
  };
  const badge = t.status === 'active' && t.error ? ['hold', '重连中'] : labels[t.status];
  return badge ? `<span class="pill ${badge[0]}">${badge[1]}</span>` : '';
}

function metaHTML(t) {
  if ((t.status === 'error' || t.status === 'active') && t.error) {
    return `<span class="task-error">${esc(t.error)}</span>`;
  }
  return '';
}

function progressStatus(t) {
  if (t.status === 'paused') return '';
  if (t.status === 'merging') return '正在合并音画';
  if (t.error) return '准备重连';
  if (!t.done && !t.speed) return '正在连接';
  if (!t.speed) return '等待数据';
  const remaining = !t.totalEstimated && t.total > t.done ? eta(t.total - t.done, t.speed) : '';
  return [speed(t.speed), remaining && '剩余 ' + remaining].filter(Boolean).join(' · ');
}

function downloadedLabel(t) {
  return `<b>${bytes(t.done || 0)}</b>${t.total ? ` <em>/ ${t.totalEstimated ? '约 ' : ''}${bytes(t.total)}</em>` : ''}`;
}

function segmentProgress(sg, t) {
  if (!sg) return { status: 'wait', width: 0, tip: '等待新的下载分段', label: '', moving: false };
  const status = stripState(sg, t);
  const width = status === 'ok' ? 100 : (sg.total ? Math.min(99.9, (sg.done || 0) / sg.total * 100) : 0);
  const label = status === 'ok' ? '100%' : sg.total ? Math.floor(width) + '%' : '';
  const tip = label || `已下载 ${bytes(sg.done || 0)} · 总量未知`;
  return { status, width, tip, label,
    moving: status === 'run' && sg.speed > 0 && !t.error };
}

function trackProgressRows(track, limit) {
  // 每格固定按分片编号取模归组，显示组内累计进度。
  const countForLane = (count, idx) => Math.floor((count + limit - 1 - idx) / limit);
  const rows = Array.from({ length: limit }, (_, idx) => ({
    idx, total: countForLane(track.count, idx), done: countForLane(track.committed, idx),
    status: 'waiting', speed: 0,
  }));
  const buffered = new Set(track.buffered || []);
  for (const idx of buffered) rows[idx % limit].done++;
  for (const part of track.rows) {
    if (part.idx < track.committed || buffered.has(part.idx)) continue;
    const row = rows[part.idx % limit];
    if (part.total) row.done += Math.min(0.99, part.done / part.total);
    if (part.status === 'active') {
      row.status = 'active';
      row.speed += part.speed || 0;
    }
  }
  return rows;
}

function taskProgressGroups(t) {
  const segments = segsOf(t);
  if (segments.length > 1) {
    const complete = segments.filter(row => stripState(row, t) === 'ok').length;
    return [{ id: 'direct', summary: `已完成 ${complete} / ${segments.length}`, rows: segments }];
  }
  return (t.webSegments || []).filter(track => track.count > 1).map(track => ({
    id: track.id,
    label: track.audio ? '音频分片进度' : '视频分片进度',
    detail: `已完成 ${track.completed} / ${track.count}`,
    rows: trackProgressRows(track, Math.min(track.count, Math.max(1, t.threads || 1))),
  }));
}

function fragmentLayout(groups) {
  return JSON.stringify(groups.map(({ id, rows }) => [id, rows.length]));
}

function segmentCellHTML(segment, index, t) {
  const { status, width, tip, label, moving } = segmentProgress(segment, t);
  return `<span class="cell ${status}${moving ? ' flow' : ''}" data-fragment="${segment?.idx ?? ''}"
    ${segment && !segment.total && status !== 'ok' ? 'data-unknown' : ''} style="--left:${width.toFixed(2)}%;--hue:${width * 1.42};--lane-delay:${index * -95}ms"
    title="${esc(tip)}">
    <i></i><b>${label}</b>
  </span>`;
}

function segmentGroupsHTML(groups, t) {
  return groups.map(({ id, label, detail, rows }) => `
    <div class="cab-group" data-track="${esc(id)}">
      ${label ? `<div class="cab-group-label">${label} · <span>${detail}</span></div>` : ''}
      ${rows.length ? `<div class="cab-cells" style="--n:${rows.length}" aria-label="${label || '并发下载进度'}">
        ${rows.map((segment, index) => segmentCellHTML(segment, index, t)).join('')}
      </div>` : ''}
    </div>`).join('');
}

function fragmentProgressHTML(t, groups) {
  return `<div class="cab-parts${groups.length ? '' : ' hidden'}" data-layout="${esc(fragmentLayout(groups))}">${segmentGroupsHTML(groups, t)}</div>`;
}

function mainProgressHTML(t, summary) {
  const progress = pct(t);
  return `<div class="cab-bar" role="progressbar" aria-label="总下载进度"${progress !== null ? ` aria-valuenow="${progress.toFixed(1)}"` : ''}><i style="width:${(progress ?? 0).toFixed(2)}%;--hue:${(progress ?? 0) * 1.42}"></i></div>
    <div class="cab-head">
      <span class="cab-pct">${progress !== null ? totalPctLabel(progress) : '已下载'}</span>
      <span class="cab-num">${downloadedLabel(t)}</span>
      <span class="cab-state">${progressStatus(t)}</span>
      <span class="cab-complete">${esc(summary)}</span>
    </div>`;
}

/* 分段条块的状态：已落盘 / 下载中 / 已挂起 / 待写入 / 出错 */
function stripState(sg, t) {
  if (t.status === 'done') return 'ok';
  const full = sg.total && (sg.done || 0) >= sg.total;
  if (sg.status === 'done' || full) return 'ok';
  if (sg.status === 'error' || t.status === 'error') return 'err';
  if (t.status === 'paused') return 'hold';
  if ((sg.status === 'active' || !sg.status) && t.status === 'active') return 'run';
  return 'wait';
}

/** 决定整张卡必须重造的结构字段；进度、速度这类高频字段不算，留给原地更新 */
function taskBaseSig(t) {
  return [
    t.status, t.source, t.kind, t.name, t.url, t.thumb, t.res,
    (t.segments || []).length, t.threads, t.fmt, t.error || '',
  ].join('\u0001');
}

function statusText(t) {
  if (t.status === 'active' && t.error) return '重连中';
  return {
    active: '下载中', paused: '已暂停', done: '已完成',
    'file-deleted': '已删除', error: '失败', waiting: '排队中', merging: '合并中',
  }[t.status] || '';
}

function taskSize(t) {
  return t.total > 0 ? t.total : (t.done > 0 ? t.done : null);
}

function taskEta(t) {
  return (t.status === 'active' || t.status === 'merging') && !t.totalEstimated &&
    t.total > (t.done || 0) && t.speed > 0 ? (t.total - (t.done || 0)) / t.speed : null;
}

function rowMetrics(t) {
  const progress = pct(t);
  const moving = t.status === 'active' || t.status === 'merging';
  const done = t.status === 'done';
  const size = taskSize(t);
  const seconds = taskEta(t);
  return {
    size: size === null ? '—' : bytes(size),
    status: statusText(t),
    speed: moving ? speed(t.speed || 0) : '',
    eta: seconds === null ? '' : eta(seconds, 1),
    pct: done ? '100%' : (progress !== null ? totalPctLabel(progress) : ''),
    width: (done ? 100 : (progress ?? 0)).toFixed(2) + '%',
    now: done ? '100' : (progress !== null ? progress.toFixed(1) : ''),
  };
}

function laneParts(t) {
  if (t.status === 'done' || t.status === 'file-deleted') return [];
  const rows = (taskProgressGroups(t)[0] || {}).rows || [];
  if (rows.length < 2) return [];
  return rows.map(sg => segmentProgress(sg, t));
}

function laneHTML(parts) {
  if (parts.length < 2) return '';
  return `<div class="lane" aria-hidden="true" title="各连接的进度">${parts.map(p => {
    const w = (p.status === 'ok' ? 100 : p.width).toFixed(1);
    return `<span class="${p.status}"><i style="width:${w}%"></i></span>`;
  }).join('')}</div>`;
}

function paintLane(node, t) {
  const parts = laneParts(t);
  const host = node.querySelector('.c-prog');
  if (!host) return;
  let lane = host.querySelector('.lane');
  if (parts.length < 2) {
    if (lane) lane.remove();
    return;
  }
  if (!lane || lane.children.length !== parts.length) {
    const wrap = document.createElement('div');
    wrap.innerHTML = laneHTML(parts);
    const next = wrap.firstElementChild;
    if (lane) lane.replaceWith(next);
    else host.appendChild(next);
    return;
  }
  parts.forEach((p, i) => {
    const span = lane.children[i];
    if (span.className !== p.status) span.className = p.status;
    const w = (p.status === 'ok' ? 100 : p.width).toFixed(1) + '%';
    const fill = span.firstElementChild;
    if (fill && fill.style.width !== w) fill.style.width = w;
  });
}

const rowPrimaryActions = {
  active: ['pause_task', 'pause', '暂停下载'],
  paused: ['resume_task', 'play', '继续下载'],
  error: ['resume_task', 'restore', '重试下载'],
  done: ['open_task_file', 'doc', '打开文件'],
  'file-deleted': ['redownload_task', 'download', '重新下载'],
};
const rowFolderAction = ['open_task_dir', 'folder', '打开所在文件夹', '目录'];
const busyTaskActions = new Set();

function rowActions(t) {
  return [rowPrimaryActions[t.status], rowFolderAction].filter(Boolean);
}

function rowActionsHTML(t) {
  const primary = rowActions(t).map(([command, icon, label, shortLabel]) =>
    `<button type="button" class="row-action" data-task-action="${command}"
        title="${label}" aria-label="${label}">
        <span aria-hidden="true">${ICON[icon]}</span><span>${shortLabel || label}</span>
      </button>`
  ).join('');
  return primary + `<button type="button" class="row-action" data-task-more
      aria-haspopup="menu" aria-expanded="false" aria-controls="taskContextMenu" title="更多任务操作">更多</button>`;
}

function taskHTML(t) {
  const type = t.status === 'file-deleted' ? 'deleted' : tileOf(t);
  const m = rowMetrics(t);
  return `
  <article tabindex="0" class="task${state.selectedId === t.id ? ' sel' : ''}" data-id="${t.id}" data-status="${t.status}">
    <div class="c-name">
      <span class="row-ico">${ICON[type] || ICON.doc}</span>
      <span class="row-name" title="${esc(t.name || '')}">${esc(t.name || '未命名任务')}</span>
    </div>
    <div class="c-size">${m.size}</div>
    <div class="c-status" title="${esc(t.error || '')}">${m.status}</div>
    <div class="c-prog">
      <div class="prog-main">
        <div class="row-bar" role="progressbar" aria-label="下载进度"${m.now ? ` aria-valuenow="${m.now}"` : ''}><i style="width:${m.width}"></i><span class="row-pct">${m.pct}</span></div>
      </div>
      ${laneHTML(laneParts(t))}
    </div>
    <div class="c-speed">${m.speed}</div>
    <div class="c-eta">${m.eta}</div>
    <div class="row-actions" role="group" aria-label="任务操作">${rowActionsHTML(t)}</div>
  </article>`;
}

function paintTaskList(list, visible) {
  const wanted = new Set(visible.map(task => task.id));
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  for (const [id, node] of taskNodes) {
    if (!wanted.has(id)) {
      node.remove();
      taskNodes.delete(id);
    }
  }
  const template = document.createElement('template');
  visible.forEach((task, index) => {
    let node = taskNodes.get(task.id);
    if (node) {
      node = patchTaskNode(node, task);
    } else {
      template.innerHTML = taskHTML(task).trim();
      node = template.content.firstElementChild;
      node.dataset.sig = taskBaseSig(task);
      taskNodes.set(task.id, node);
    }
    const before = list.children[index] ?? null;
    if (node !== before) {
      if (node.parentElement === list && list.moveBefore) list.moveBefore(node, before);
      else list.insertBefore(node, before);
    }
  });
  if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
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

  const m = rowMetrics(t);
  const put = (sel, text) => {
    const el = node.querySelector(sel);
    if (el && el.textContent !== text) el.textContent = text;
  };
  put('.c-size', m.size);
  put('.c-speed', m.speed);
  put('.c-eta', m.eta);
  put('.row-pct', m.pct);
  const bar = node.querySelector('.row-bar');
  const progress = pct(t);
  if (bar) {
    if (t.status === 'done') bar.setAttribute('aria-valuenow', '100');
    else if (progress !== null) bar.setAttribute('aria-valuenow', progress.toFixed(1));
    else bar.removeAttribute('aria-valuenow');
  }
  const fill = bar?.querySelector('i');
  if (fill && fill.style.width !== m.width) fill.style.width = m.width;
  paintLane(node, t);
  node.classList.toggle('sel', state.selectedId === t.id);
  return node;
}

function liveTasks() { return state.tasks.filter(t => t.status !== 'removed'); }
function selectedTask() {
  if (!state.selectedId) return null;
  return state.tasks.find(t => t.id === state.selectedId && t.status !== 'removed') || null;
}

const taskNameOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const taskStatusOrder = ['active', 'merging', 'waiting', 'paused', 'error', 'done', 'file-deleted'];
const taskSortKeys = {
  name: t => t.name || null,
  size: taskSize,
  status: t => taskStatusOrder.includes(t.status) ? taskStatusOrder.indexOf(t.status) : null,
  progress: t => t.status === 'done' ? 100 : pct(t),
  speed: t => (t.status === 'active' || t.status === 'merging') && t.speed > 0 ? t.speed : null,
  eta: taskEta,
};
const descendingFirst = new Set(['size', 'progress', 'speed']);
let taskSort = null;

function filteredTasks() {
  let list = liveTasks();
  if (state.view === 'downloading') list = list.filter(t => ['active', 'waiting', 'merging', 'paused'].includes(t.status));
  if (state.view === 'done') list = list.filter(t => t.status === 'done');
  if (state.kinds.size) list = list.filter(t => state.kinds.has(groupOf(t)));
  if (state.query) {
    const q = state.query.toLowerCase();
    list = list.filter(t => (t.name || '').toLowerCase().includes(q) || (t.url || '').toLowerCase().includes(q));
  }
  if (!taskSort) return list;
  const key = taskSortKeys[taskSort.key];
  const direction = taskSort.direction === 'asc' ? 1 : -1;
  return list.sort((left, right) => {
    const a = key(left);
    const b = key(right);
    if (a === null || b === null) return Number(a === null) - Number(b === null);
    return direction * (typeof a === 'string' ? taskNameOrder.compare(a, b) : a - b);
  });
}

function bindTaskSorting() {
  const header = document.querySelector('#viewQueue .sheet-head');
  header.addEventListener('click', event => {
    const button = event.target.closest('[data-task-sort]');
    if (!button) return;
    const key = button.dataset.taskSort;
    const first = descendingFirst.has(key) ? 'desc' : 'asc';
    if (taskSort?.key !== key) taskSort = { key, direction: first };
    else if (taskSort.direction === first) taskSort.direction = first === 'asc' ? 'desc' : 'asc';
    else taskSort = null;
    for (const item of header.querySelectorAll('[data-task-sort]')) {
      const direction = item === button && taskSort ? taskSort.direction : '';
      item.dataset.direction = direction;
      const label = item.textContent;
      item.setAttribute('aria-label', direction
        ? label + (direction === 'asc' ? '，当前升序' : '，当前降序')
        : label + '，点击排序');
      item.title = direction ? item.getAttribute('aria-label') : label + '排序';
    }
    document.getElementById('body').scrollTop = 0;
    renderTasks();
  });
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
  setText('cntDown', down);
  setText('cntDone', done);
  setText('cntSniff', state.sniff.length);
  setText('cntTrash', trash);
  setText('cntVideo', video);
  setText('cntAudio', audio);
  setText('cntDoc', doc);
  setText('statTasks', live.length + ' 个任务');
  document.querySelectorAll('#kindList .kind-item').forEach(el => {
    el.classList.toggle('on', state.kinds.has(el.dataset.kind));
  });
  syncTabs();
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
  const sel = selectedTask();
  const selResume = !!(sel && (sel.status === 'paused' || sel.status === 'error' || sel.status === 'file-deleted'));
  setDis('btnResumeAll', !(canStart || selResume), selResume ? (sel.status === 'file-deleted' ? '重新下载选中的任务' : '继续选中的任务') : (canStart ? '继续所有暂停的任务' : '暂时没有可继续的任务'));
  setDis('btnPauseSel', !(sel && sel.status === 'active'), sel && sel.status === 'active' ? '暂停选中的任务' : '先选中一个正在下载的任务');
  setDis('btnPauseAll', !canPause, canPause ? '暂停所有进行中的任务' : '没有正在下载的任务');
  setDis('btnDelete', !sel, sel ? '把选中的任务移到回收站' : '先选中一个任务');
  setDis('btnOpen', !(sel && sel.status === 'done'), sel && sel.status === 'done' ? '打开选中的文件' : '先选中一个已完成的任务');
  const folderBtn = document.getElementById('btnOpenFolder');
  if (folderBtn) {
    const tip = sel ? '打开任务所在文件夹' : '打开下载目录';
    if (folderBtn.title !== tip) folderBtn.title = tip;
    if (folderBtn.getAttribute('data-tip') !== tip) folderBtn.setAttribute('data-tip', tip);
  }
  setDis('btnClearDone', !canClear, canClear ? '清空已完成记录' : '还没有已完成的记录');
  const pb = document.getElementById('btnParse');
  if (pb && !analysisRequest) {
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
  if (state.selectedId && !items.some(t => t.id === state.selectedId)) state.selectedId = null;
  const filtering = state.view !== 'all' || state.kinds.size || state.query;
  if (!items.length) {
    list.innerHTML = '';
    taskNodes.clear();
    taskOrderKey = '';
    empty.classList.add('show');
    const noneLive = liveTasks().length === 0;
    const archived = state.view === 'done';
    empty.querySelector('.empty-title').textContent = noneLive
      ? (archived ? '归档里还没有任务' : '还没有下载任务。点击「添加 URL」或使用浏览器嗅探。')
      : (state.query ? '没有匹配的任务' : '这个视图里没有任务');
    empty.querySelector('.empty-sub').textContent = noneLive
      ? (archived ? '任务下载完成后会归到这里。' : '')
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
  <button type="button" class="q-card ${i === state.sel ? 'sel' : ''}" data-q="${i}" aria-pressed="${i === state.sel}">
    <span class="q-radio"></span>
    <span class="q-info">
      <span class="q-label">${esc(q.head || '原文件')}</span>
      <span class="q-sub">${esc(q.sub || '')}</span>
    </span>
    ${q.sizeText ? `<span class="q-size">${esc(q.sizeText)}</span>` : ''}
  </button>`;
}

function setAddReady(ok) {
  ['btnStart', 'btnQueue'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.disabled = !ok;
  });
}

function renderAddDir() {
  const el = document.getElementById('addDir');
  if (!el) return;
  const dir = state.taskDir || (state.settings && state.settings.dir) || (state.stats && state.stats.dir) || '';
  const text = dir ? shortPath(dir) : '默认下载目录';
  if (el.textContent !== text) el.textContent = text;
  if (el.title !== dir) el.title = dir;
}

function renderAnalysis() {
  const a = state.analysis;
  const panel = document.getElementById('analysis');
  const note = document.getElementById('anNote');
  if (!a) {
    panel.classList.add('hidden');
    note.textContent = '';
    note.classList.add('hidden');
    setAddReady(false);
    return;
  }
  if (!a.ok) {
    panel.classList.add('hidden');
    note.textContent = a.error || '识别失败';
    note.classList.remove('hidden');
    setAddReady(false);
    return;
  }
  note.textContent = '';
  note.classList.add('hidden');
  panel.classList.remove('hidden');
  document.getElementById('anName').textContent = a.name || '未命名文件';
  document.getElementById('videoConnections').classList.toggle('hidden', a.source !== 'ytdlp');
  document.getElementById('anOptions').classList.remove('hidden');

  let cards = [];
  const qs = a.qualities || [];
  if (qs.length) {
    cards = qs.map((q) => {
      const h = q.height || 0;
      const fps = (q.label || '').match(/\b(\d+)fps\b/i)?.[1];
      const ext = (String(q.label || '').split('·').pop() || a.fmt || '').trim();
      return {
        head: resLabel(h) + (q.hdr ? ' HDR' : '') + (fps ? ' · ' + fps + ' fps' : ''),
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
  document.getElementById('qList').classList.toggle('hidden', cards.length < 2);
  state.cards = cards;
  if (state.sel >= cards.length) state.sel = 0;
  const picked = cards[state.sel] || cards[0];
  const meta = [picked && picked.ext, (picked && picked.sizeText) || (a.size ? bytes(a.size) : '')]
    .filter(Boolean).join(' · ');
  document.getElementById('anMeta').textContent = meta || (a.source === 'ytdlp' ? '选择清晰度' : '');
  setAddReady(true);
}

function demoAnalyze(u) {
  const clean = u.split('?')[0].split('#')[0];
  const name = clean.split('/').pop() || 'download.bin';
  const ext = (name.includes('.') ? name.split('.').pop() : '').toUpperCase();
  const kind = /^(MP4|MKV|WEBM|MOV|M4V)$/.test(ext) ? 'video' : (/^(MP3|M4A|FLAC|WAV)$/.test(ext) ? 'audio' : 'doc');
  if (/youtu\.?be|bilibili\.com/i.test(u)) {
    return {
      ok: true, name: '示例视频', size: 0, fmt: 'MP4', kind: 'video', source: 'ytdlp', directDownload: false,
      qualities: [
        { id: '1080', height: 1080, label: '1080P · MP4', size: 860000000 },
        { id: '720', height: 720, label: '720P · MP4', size: 420000000 },
      ],
      error: null,
    };
  }
  return { ok: true, name, size: 180000000, fmt: ext || 'URL', kind, height: null, source: 'http', qualities: [], error: null };
}

/* 外部来的链接（第二个实例转发 / 系统磁力链接 / 托盘唤起 / 浏览器扩展）统一在这里落地 */
const recentExternal = new Map();
const decodeKeys = new Map();
function handleExternal(url, autoStart, decodeKey) {
  const u = (url || '').trim();
  if (!/^(https?:\/\/|magnet:)/i.test(u)) return;
  const now = Date.now();
  for (const [key, at] of recentExternal) if (now - at > 4000) recentExternal.delete(key);
  // 协议和本地端口可能转发同一链接。只在收到请求时去重。
  const queued = state.pendingExternal.find(link => link.url === u);
  if (decodeKey) decodeKeys.set(u, String(decodeKey));
  if (queued) {
    queued.autoStart ||= autoStart;
    return;
  }
  if (recentExternal.has(u)) return;
  recentExternal.set(u, now);
  state.pendingExternal.push({ url: u, autoStart });
  showNextExternal();
}

let analysisRequest = null;
let adding = false;

function clearAnalysis() {
  state.analysis = null;
  state.analysisUrl = '';
  renderAnalysis();
}

function showNextExternal() {
  if (analysisRequest || adding || !state.pendingExternal.length) return;
  const input = document.getElementById('urlInput');
  const visible = [...document.querySelectorAll('.modal:not(.hidden)')];
  if (visible.some(modal => modal.id !== 'addModal') || (visible.length && input.value.trim())) return;
  const next = state.pendingExternal.shift();
  setPage('queue');
  clearAnalysis();
  state.taskDir = null;
  input.value = next.url;
  focusUrl();
  analyze(next.autoStart);
}

async function analyze(autoStart = true) {
  const u = document.getElementById('urlInput').value.trim();
  if (!u) { toast('先粘一个链接再解析'); focusUrl(); return; }
  if (analysisRequest || adding) return;
  if (!/^(https?:\/\/|magnet:)/i.test(u)) { toast('只支持 http/https 链接或磁力链'); return; }
  const btn = document.getElementById('btnParse');
  const modal = document.getElementById('addModal');
  if (modal.classList.contains('hidden')) focusUrl();
  const request = {};
  analysisRequest = request;
  btn.disabled = true; btn.textContent = '识别中…';
  clearAnalysis();
  const note = document.getElementById('anNote');
  note.textContent = '正在识别下载链接…';
  note.classList.remove('hidden');
  try {
    const a = TAURI ? await inv('analyze_url', { url: u }) : demoAnalyze(u);
    if (analysisRequest !== request || document.getElementById('urlInput').value.trim() !== u) return;
    state.analysis = a;
    state.analysisUrl = u;
    state.sel = 0;
    document.getElementById('videoConnectionLimit').value = '';
    renderAnalysis();
    const fileLike = a?.directDownload || a?.source === 'aria' || u.startsWith('magnet:');
    if (TAURI && autoStart === true && a?.ok && fileLike && !(a.qualities && a.qualities.length)) {
      await startDownload();
    } else if (a?.source === 'ytdlp') {
      (document.querySelector('#qList .q-card') || document.getElementById('btnStart')).focus();
    }
  } catch (e) {
    const message = '解析失败：' + (e.message || e);
    if (analysisRequest === request && document.getElementById('urlInput').value.trim() === u) {
      state.analysis = { ok: false, error: message };
      state.analysisUrl = u;
      renderAnalysis();
    }
  } finally {
    if (analysisRequest === request) {
      analysisRequest = null;
      btn.textContent = '识别';
      syncActions();
      showNextExternal();
    }
  }
}

function focusUrl() {
  openModal('addModal');
  renderAddDir();
  const input = document.getElementById('urlInput');
  input.focus();
  input.select();
  const row = document.getElementById('urlRow');
  row.classList.remove('pulse');
  void row.offsetWidth;
  row.classList.add('pulse');
}

async function startDownload(start = true) {
  const willStart = start !== false;
  const u = state.analysisUrl;
  const a = state.analysis;
  if (adding || !a?.ok || !u || document.getElementById('urlInput').value.trim() !== u) return;
  const card = state.cards?.[state.sel];
  const sel = card?.id || null;
  const connectionLimit = a.source === 'ytdlp' ? Number(document.getElementById('videoConnectionLimit').value) || null : null;
  adding = true;
  setAddReady(false);
  try {
    // 去重必须对着后端最新队列判断：本地 state 有轮询延迟，
    // 之前就是拿着过期快照放行，结果 toast 说"已在队列"、后端又加了一条
    if (TAURI) {
      try {
        const fresh = await inv('list_tasks');
        if (Array.isArray(fresh)) state.tasks = fresh;
      } catch (_) { }
    }
    const existing = state.tasks.find(t => t.url === u && t.status !== 'removed' &&
      (a.source !== 'ytdlp' || !sel || t.sel === sel));
    if (existing) {
      toast(sel ? '这个清晰度已在队列中，可以选择其他清晰度' : '这个链接已经在队列里了');
      if (!sel) clearAnalysis();
      return;
    }
    const pickExt = String((card && card.ext) || a.fmt || '').toUpperCase();
    const kind = /^(MP3|M4A|FLAC|WAV|OPUS|AAC)$/.test(pickExt) ? 'audio' : (a.kind || null);
    // 把解析到的标题/类型/体积一并交给后端，任务卡才不会显示成 URL 尾巴和 0 B
    await inv('add_task', {
      url: u, dir: state.taskDir || null, sel, connectionLimit,
      name: sel && a.name && pickExt ? a.name.replace(/\.[^.]+$/, '.' + pickExt.toLowerCase()) : (a.name || null),
      kind,
      fmt: pickExt || null,
      total: (card && card.size) || 0,
      res: (card && card.head) || null,
      decodeKey: decodeKeys.get(u) || null,
      start: willStart,
    });
    toast(willStart ? '已开始下载' : '已加入队列，先暂停着');
    document.getElementById('urlInput').value = '';
    state.taskDir = null;
    renderAddDir();
    if (state.analysisUrl === u) clearAnalysis();
    closeModal(document.getElementById('addModal'));
    refresh();
  } catch (e) {
    toast('添加失败：' + (e.message || e));
    setAddReady(!!(state.analysis && state.analysis.ok));
  } finally {
    adding = false;
    showNextExternal();
  }
}

/* ---------------- 统计与面板 ---------------- */
function renderStats() {
  const s = state.stats || {};
  setText('statDown', speed(s.downloadSpeed || 0));
  const diskEl = document.getElementById('statDisk');
  if (diskEl) {
    const dir = s.dir || '--';
    if (diskEl.textContent !== dir) diskEl.textContent = dir;
    if (diskEl.title !== (s.dir || '')) diskEl.title = s.dir || '';
  }

  const free = state.stats?.freeSpace;
  document.getElementById('diskFreeStatus').classList.toggle('hidden', !state.stats?.totalSpace);
  setText('statFree', bytes(free || 0));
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
  renderAddDir();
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
    <p>选中任务后点工具栏的「删除」，会先放到这里，随时可以恢复；彻底删除后就不能找回了。</p>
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
  ask: '只进嗅探列表，点了才下',
  queue: '自动进队列但先暂停，不占带宽',
  auto: '命中就直接开始下载',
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
const appVersion = TAURI?.app?.getVersion().catch(() => '0.4.0') ?? Promise.resolve('0.4.0');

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
  const current = await appVersion;
  if (!manual) {
    const cached = readUpdCache();
    if (cached?.current === current) {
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
      current,
      latest,
      newer: !!latest && isNewer(latest, current),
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
    if (el.dataset.page) active = state.page === el.dataset.page;
    else if (state.page === 'queue') active = el.dataset.view === state.view;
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
function hideModal(modal) {
  if (modal.id === 'addModal' && !modal.classList.contains('hidden') && analysisRequest && !adding) {
    analysisRequest = null;
    document.getElementById('urlInput').value = '';
    document.getElementById('btnParse').textContent = '识别';
    clearAnalysis();
    syncActions();
  }
  modal.classList.add('hidden');
}

function closeModal(modal) {
  hideModal(modal);
  syncTabs();
  showNextExternal();
}

function closeAllModals() {
  document.querySelectorAll('.modal').forEach(hideModal);
  document.getElementById('clipPop').classList.add('hidden');
  syncTabs();
  showNextExternal();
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

  const BLOCK = 'input, textarea, select, button, summary, a, label, [contenteditable="true"], [data-nodrag], .no-drag';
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
function desktopMenuItems(task) {
  if (!task) return [
    ['add', '添加下载链接'],
    ['open_download_dir', '打开下载目录'],
  ];
  return [
    ...rowActions(task).map(([command, , label]) => [command, label]),
    task.url && ['copy', '复制下载链接'],
    ['remove_task', '移到回收站'],
  ].filter(Boolean);
}

function bindDesktopContextMenu() {
  const menu = document.getElementById('taskContextMenu');
  const body = document.getElementById('body');
  const editable = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
  let taskId = null;
  let previousFocus = null;
  let moreButton = null;

  function close(restoreFocus = false) {
    if (menu.classList.contains('hidden')) return;
    menu.classList.add('hidden');
    moreButton?.setAttribute('aria-expanded', 'false');
    moreButton = null;
    if (restoreFocus && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  }

  function show(target, x, y, trigger = null) {
    close();
    const row = target.closest('.task');
    const task = row && liveTasks().find(item => item.id === row.dataset.id);
    if (trigger && !task) return;
    moreButton = trigger;
    moreButton?.setAttribute('aria-expanded', 'true');
    previousFocus = trigger || row || document.activeElement;
    taskId = task?.id || null;
    if (task) {
      state.selectedId = task.id;
      body.querySelectorAll('.task').forEach(item => item.classList.toggle('sel', item === row));
      syncActions();
    }
    const items = desktopMenuItems(task).filter(([command]) =>
      !trigger || !row.querySelector(`[data-task-action="${command}"]`)?.getClientRects().length);
    menu.replaceChildren(...items.map(([command, label]) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.tabIndex = -1;
      item.dataset.command = command;
      item.setAttribute('role', 'menuitem');
      item.textContent = label;
      return item;
    }));
    menu.classList.remove('hidden');
    menu.style.left = Math.max(4, Math.min(x, window.innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, window.innerHeight - menu.offsetHeight - 4)) + 'px';
    menu.firstElementChild.focus({ preventScroll: true });
  }

  document.addEventListener('contextmenu', event => {
    if (event.target.closest(editable)) return;
    event.preventDefault();
    if (menu.contains(event.target)) return;
    if (!body.contains(event.target)) { close(); return; }
    if (event.clientX || event.clientY) show(event.target, event.clientX, event.clientY);
    else {
      const rect = event.target.getBoundingClientRect();
      show(event.target, rect.left, rect.bottom);
    }
  });
  body.addEventListener('click', event => {
    const trigger = event.target.closest('[data-task-more]');
    if (!trigger) return;
    if (trigger === moreButton) { close(true); return; }
    const rect = trigger.getBoundingClientRect();
    show(trigger, rect.left, rect.bottom + 2, trigger);
  });
  body.addEventListener('keydown', event => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    const rect = event.target.getBoundingClientRect();
    show(event.target, rect.left, rect.bottom);
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === 'Tab') { close(true); return; }
    const items = [...menu.children];
    const index = items.indexOf(document.activeElement);
    const next = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index + items.length - 1) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next].focus();
  });
  menu.addEventListener('click', async event => {
    const command = event.target.closest('[data-command]')?.dataset.command;
    if (!command) return;
    close(true);
    const task = taskId && liveTasks().find(item => item.id === taskId);
    if ((taskId && !task) || !desktopMenuItems(task).some(([name]) => name === command)) return;
    try {
      if (command === 'add') focusUrl();
      else if (command === 'copy') {
        await inv('write_clipboard', { text: task.url });
        toast('已复制下载链接');
      } else {
        await inv(command, task ? { id: task.id } : undefined);
        await refresh();
      }
    } catch (error) {
      toast(String(error.message || error));
    }
  });
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target) && !moreButton?.contains(event.target)) close();
  });
  body.addEventListener('scroll', () => close());
  window.addEventListener('blur', () => close());
  window.addEventListener('resize', () => close());
}

function bindEvents() {
  bindDesktopContextMenu();
  bindTaskSorting();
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
  const qTabs = document.getElementById('qTabs');
  if (qTabs) qTabs.addEventListener('click', e => {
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
      search.value = '';
      state.query = '';
      renderTasks();
      handleExternal(q, true);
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

  const sniffBtn = document.getElementById('btnSniff');
  if (sniffBtn) sniffBtn.addEventListener('click', () => {
    setPage(state.page === 'sniff' ? 'queue' : 'sniff');
  });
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
    const kindCount = document.querySelectorAll('#kindList .kind-item').length;
    if (kindCount && state.kinds.size >= kindCount) state.kinds.clear();
    if (state.page !== 'queue') setPage('queue');
    renderTasks(); renderCounts();
  });
  document.getElementById('btnClearFilter').addEventListener('click', () => {
    state.view = 'all'; state.kinds.clear(); state.query = '';
    document.getElementById('globalSearch').value = '';
    renderTasks(); renderCounts();
  });

  // 输入与解析
  document.getElementById('btnParse').addEventListener('click', () => analyze(false));
  const urlInput = document.getElementById('urlInput');
  urlInput.addEventListener('input', () => {
    if (state.analysisUrl && state.analysisUrl !== urlInput.value.trim()) clearAnalysis();
    syncActions();
  });
  urlInput.addEventListener('paste', () => setTimeout(syncActions, 0));
  document.getElementById('urlInput').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    const u = urlInput.value.trim();
    if (state.analysis?.ok && state.analysisUrl === u) startDownload(true);
    else analyze(false);
  });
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
  const connectionLimit = document.getElementById('videoConnectionLimit');
  for (let connections = 2; connections <= 16; connections += 1) {
    connectionLimit.add(new Option(connections + ' 路', String(connections)));
  }
  document.getElementById('btnStart').addEventListener('click', () => startDownload(true));
  document.getElementById('btnQueue').addEventListener('click', () => startDownload(false));
  document.getElementById('btnAddDir').addEventListener('click', () => openDirModal('task'));
  document.getElementById('qList').addEventListener('click', e => {
    const b = e.target.closest('[data-q]');
    if (!b) return;
    state.sel = +b.dataset.q;
    renderAnalysis();
    document.querySelector('#qList .q-card.sel')?.focus();
  });

  // 队列操作
  const taskList = document.getElementById('taskList');
  taskList.addEventListener('click', async e => {
    const button = e.target.closest('[data-task-action]');
    const row = e.target.closest('.task');
    if (!row) return;
    state.selectedId = row.dataset.id;
    taskList.querySelectorAll('.task').forEach(n => n.classList.toggle('sel', n.dataset.id === state.selectedId));
    syncActions();
    if (!button) return;
    const task = selectedTask();
    const command = button.dataset.taskAction;
    if (!task || busyTaskActions.has(task.id) || !rowActions(task).some(([name]) => name === command)) return;
    busyTaskActions.add(task.id);
    try {
      await inv(command, { id: task.id });
      await refresh();
    } catch (er) {
      toast(String(er.message || er));
    } finally {
      busyTaskActions.delete(task.id);
    }
  });
  taskList.addEventListener('dblclick', async e => {
    if (e.target.closest('.row-actions')) return;
    const row = e.target.closest('.task');
    if (!row) return;
    const t = state.tasks.find(x => x.id === row.dataset.id);
    if (!t || t.status !== 'done') return;
    try { await inv('open_task_file', { id: t.id }); }
    catch (er) { toast(String(er.message || er)); }
  });
  document.getElementById('btnPauseSel').addEventListener('click', async () => {
    const t = selectedTask();
    if (!t || t.status !== 'active') return;
    try { await inv('pause_task', { id: t.id }); refresh(); }
    catch (er) { toast(String(er.message || er)); }
  });
  document.getElementById('btnPauseAll').addEventListener('click', () => inv('pause_all').then(refresh).catch(() => { }));
  document.getElementById('btnResumeAll').addEventListener('click', async () => {
    const t = selectedTask();
    try {
      if (t && t.status === 'file-deleted') await inv('redownload_task', { id: t.id });
      else if (t && (t.status === 'paused' || t.status === 'error')) await inv('resume_task', { id: t.id });
      else await inv('resume_all');
      refresh();
    } catch (er) { toast(String(er.message || er)); }
  });
  document.getElementById('btnDelete').addEventListener('click', async () => {
    const t = selectedTask();
    if (!t) return;
    try { await inv('remove_task', { id: t.id }); refresh(); }
    catch (er) { toast(String(er.message || er)); }
  });
  document.getElementById('btnOpen').addEventListener('click', async () => {
    const t = selectedTask();
    if (!t || t.status !== 'done') return;
    try { await inv('open_task_file', { id: t.id }); }
    catch (er) { toast(String(er.message || er)); }
  });
  document.getElementById('btnOpenFolder').addEventListener('click', async () => {
    const t = selectedTask();
    try {
      if (t) await inv('open_task_dir', { id: t.id });
      else await inv('open_download_dir');
    } catch (er) { toast(String(er.message || er)); }
  });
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
    closeClipPop();
    handleExternal(b.dataset.clip, true);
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
  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => {
    closeModal(document.getElementById(button.dataset.close));
  }));
  document.querySelectorAll('.modal').forEach(modal => {
    modal.addEventListener('click', event => {
      if (event.target === modal) closeModal(modal);
    });
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = [...document.querySelectorAll('.modal:not(.hidden)')];
    if (open.length) closeModal(open[open.length - 1]);
    else closeAllModals();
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
  const topRepo = document.getElementById('topRepo');
  if (topRepo) topRepo.addEventListener('click', event => {
    if (!TAURI) return;
    event.preventDefault();
    inv('open_url', { url: event.currentTarget.href }).catch(() => toast('无法打开 GitHub'));
  });
  document.getElementById('btnIssue').addEventListener('click', () => inv('open_url', { url: REPO + '/issues/new' }).catch(() => { }));

  // 后台 / 开机启动开关：点一下即存，失败回滚
  // 注意：Tauri 命令参数按驼峰取名（closeToTray 而不是 close_to_tray），
  // 写成下划线会被后端当未知字段静默忽略 —— 表现为"开关能点、但存不进去"
  const SWITCH_KEY = {
    setCloseTray: 'closeToTray',
    setMinTray: 'minToTray',
    setAutostart: 'autostart',
    setStartHidden: 'startHidden',
    setMagnet: 'magnetHandler',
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
        fillSettings();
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
      saveSettings({ sniffMode: b.dataset.mode });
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
    const receive = async () => {
      const links = await inv('take_pending_links');
      for (const link of links) handleExternal(link.url, link.grab, link.decodeKey);
    };
    // 先订阅，再取启动时累积的请求。由后端一次取走，避免重复解析。
    evtApi.listen('fs-incoming', () => receive().catch(() => {}))
      .then(receive).catch(() => {});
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
  const folderForm = document.getElementById('folderForm');
  const folderName = document.getElementById('folderName');
  const folderError = document.getElementById('folderError');
  document.getElementById('btnNewFolder').addEventListener('click', () => {
    if (!state.dirBrowse) return;
    folderError.textContent = '';
    folderName.value = '';
    folderForm.classList.remove('hidden');
    folderName.focus();
  });
  document.getElementById('btnCancelFolder').addEventListener('click', () => {
    folderForm.classList.add('hidden');
    document.getElementById('btnNewFolder').focus();
  });
  folderForm.addEventListener('submit', async event => {
    event.preventDefault();
    const current = state.dirBrowse;
    const button = document.getElementById('btnCreateFolder');
    if (!current || button.disabled) return;
    button.disabled = true;
    folderError.textContent = '';
    try {
      const next = await inv('create_download_folder', { parent: current.path, name: folderName.value });
      if (state.dirBrowse !== current) return;
      state.dirBrowse = next;
      state.dirShown = DIR_RENDER_LIMIT;
      renderDirBrowse();
      document.getElementById('btnDirPick').focus();
    } catch (error) {
      folderError.textContent = error.message || String(error);
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('btnDirUp').addEventListener('click', () => {
    const d = state.dirBrowse;
    if (d && d.parent) loadDir(d.parent);
  });
  document.getElementById('btnDirPick').addEventListener('click', async () => {
    const d = state.dirBrowse;
    if (!d) return;
    if (state.dirTarget === 'task') {
      state.taskDir = d.path;
      document.getElementById('dirModal').classList.add('hidden');
      renderAddDir();
      return;
    }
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
  document.getElementById('folderForm').classList.add('hidden');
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

async function openDirModal(purpose) {
  state.dirTarget = purpose === 'task' ? 'task' : 'settings';
  const pick = document.getElementById('btnDirPick');
  const title = document.querySelector('#dirModal h3');
  if (pick) pick.textContent = state.dirTarget === 'task' ? '用在这次下载' : '选择此目录';
  if (title) title.textContent = state.dirTarget === 'task' ? '这次保存到' : '选择下载目录';
  openModal('dirModal');
  const start = state.dirTarget === 'task'
    ? (state.taskDir || (state.settings && state.settings.dir) || (state.stats && state.stats.dir) || null)
    : ((state.settings && state.settings.dir) || (state.stats && state.stats.dir) || null);
  await loadDir(start);
}

async function changeDir() {
  await openDirModal();
}

/* ---------------- 启动 ---------------- */
async function boot() {
  bindEvents();
  const version = 'v' + await appVersion;
  setText('verNow', version);
  setText('brandVersion', version);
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













