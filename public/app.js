'use strict';
const $app = document.getElementById('app');
/* blue ramp taken from the XLabs report palette: navy -> royal -> steel -> cyan -> sky */
const BLUE = ['#0a2c5c','#0b43d8','#0f5fb0','#1478b5','#2a8ea6','#3fa3b8','#5cb8cc','#8fd0dd','#b9e3ea','#d8eef2'];
const PALETTE = BLUE;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const pct = (f) => (f * 100).toFixed(1) + '%';

function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
const svg = (tag, attrs, ...kids) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
  kids.flat().forEach((c) => c && e.append(c));
  return e;
};
async function api(path, opts = {}) {
  const r = await fetch(path, { method: opts.method || 'GET', headers: opts.body ? { 'Content-Type': 'application/json' } : {}, body: opts.body ? JSON.stringify(opts.body) : undefined, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || 'error'); e.status = r.status; throw e; }
  return j;
}
const raf = (fn) => requestAnimationFrame(() => requestAnimationFrame(fn));

/* ---------- brand ---------- */
function logoSrc() { return document.documentElement.dataset.theme === 'dark' ? '/logo-dark.png' : '/logo.png'; }
function logo() { return h('img', { src: logoSrc(), alt: 'XLabs Technology', class: 'logo-img' }); }
function toast(msg) { const t = h('div', { class: 'toast', role: 'status' }, h('span', { class: 'tick' }, '✓'), msg); document.body.append(t); setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, 1900); }
function skeleton() { return h('div', { class: 'skel-wrap' }, h('div', { class: 'skel skel-title' }), h('div', { class: 'skel skel-sub' }), h('div', { class: 'grid' }, [0, 1, 2, 3].map(() => h('div', { class: 'card w-quarter skel-card' }, h('div', { class: 'skel skel-line' }), h('div', { class: 'skel skel-num' }))), h('div', { class: 'card w-full skel-card' }, h('div', { class: 'skel skel-block' })))); }

/* ---------- charts ---------- */
function countUp(el, target, suffix) {
  if (reduced) { el.textContent = fmt(target) + suffix; return; }
  const t0 = performance.now(), ms = 1100, dec = String(target).includes('.');
  const step = (t) => {
    const p = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - p, 3), v = target * e;
    el.textContent = (dec ? v.toFixed(1) : fmt(Math.round(v))) + suffix;
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
const BAD_UP = new Set(['problemShipments', 'problemMeters', 'problemPct', 'naShipments', 'naMeters', 'problemAmount']);
function deltaEl(c) {
  if (c.prevValue == null || c.value == null) return null;
  const v = Number(c.value), p = Number(c.prevValue), isPct = c.suffix === '%';
  let txt, dirn = v > p ? 1 : v < p ? -1 : 0;
  if (isPct) txt = Math.abs(v - p).toFixed(1) + ' pt';
  else if (p === 0) { if (v === 0) dirn = 0; txt = v === 0 ? '0%' : 'new'; }
  else txt = Math.abs((v - p) / p * 100).toFixed(1) + '%';
  if (dirn === 0) txt = isPct ? '0.0 pt' : '0%';
  const bad = BAD_UP.has(c.config.metric), tone = dirn === 0 ? 'flat' : (dirn > 0) === bad ? 'bad' : (bad ? 'good' : 'flat');
  return h('div', { class: 'delta ' + tone, title: `${fmt(p)}${c.suffix || ''} ← ${c.prevDate}` },
    h('span', { class: 'dv', dir: 'ltr' }, (dirn > 0 ? '▲ ' : dirn < 0 ? '▼ ' : '▬ ') + txt), h('span', { class: 'dl' }, 'عن ', h('bdi', { dir: 'ltr' }, c.prevDate.slice(5))));
}
const KPI_EXPORT = { shipments: ['total', 'shipments'], meters: ['total', 'meters'], problemShipments: ['problem', 'shipments'], problemMeters: ['problem', 'meters'], naShipments: ['progress', 'shipments'], naMeters: ['progress', 'meters'] };
function chartKpi(c) { const el = h('div', { class: 'kpi' }, '0'); countUp(el, c.value ?? 0, c.suffix || ''); const ex = c.config.source === 'totals' && KPI_EXPORT[c.config.metric];
  if (ex) { const scp = ex[0] === 'total' && c.meta && c.meta.openMeters != null ? 'open' : ex[0]; const w = h('div', { class: 'kpi-dl', role: 'button', tabindex: '0', title: 'تنزيل القائمة (Excel)', onclick: () => exportList(scp, ex[1]), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); exportList(scp, ex[1]); } } }, el, h('span', { class: 'dlic', 'aria-hidden': 'true' }, '⬇')); return h('div', {}, w, deltaEl(c)); }
  return h('div', {}, el, deltaEl(c)); }

function bdrill(code, v) {
  const open = () => openDrill({ label: code, raw: code, building: true, shipments: v });
  return { class: 'row click', tabindex: '0', role: 'button', title: 'اضغط لعرض شحنات العمارة', onclick: open, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } };
}
function chartHBar(c) {
  const max = Math.max(1, ...c.values), total = c.values.reduce((a, b) => a + b, 0) || 1;
  const wrap = h('div', { class: 'hb' });
  c.labels.forEach((l, i) => {
    const fill = h('div', { class: 'fill' });
    wrap.append(h('div', c.config.source === 'buildings' ? bdrill(l, c.values[i]) : { class: 'row' },
      h('div', { class: 'line' }, h('span', {}, l), h('span', { class: 'v' }, `${fmt(c.values[i])} · ${pct(c.values[i] / total)}`)),
      h('div', { class: 'track' }, fill)));
    raf(() => { fill.style.width = Math.max(1.5, c.values[i] / max * 100) + '%'; fill.style.transitionDelay = i * 60 + 'ms'; });
  });
  return wrap;
}
function chartBar(c) {
  const max = Math.max(1, ...c.values), wrap = h('div', { class: 'bars' });
  c.labels.forEach((l, i) => {
    const b = h('div', { class: 'bar', title: `${l}: ${fmt(c.values[i])}` });
    wrap.append(h('div', { class: 'col' }, h('span', { dir: 'ltr' }, fmt(c.values[i])), b, h('span', {}, l)));
    raf(() => { b.style.height = c.values[i] / max * 80 + '%'; b.style.transitionDelay = i * 50 + 'ms'; });
  });
  return wrap;
}
function chartLine(c) {
  const W = 560, H = 220, P = { l: 40, r: 14, t: 14, b: 30 }, n = c.values.length;
  if (!n) return h('p', {}, 'مفيش بيانات');
  const max = Math.max(1, ...c.values) * 1.12;
  const x = (i) => P.l + (n === 1 ? (W - P.l - P.r) / 2 : i * (W - P.l - P.r) / (n - 1));
  const y = (v) => P.t + (H - P.t - P.b) * (1 - v / max);
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' });
  for (let g = 0; g <= 4; g++) {
    const v = max * g / 4;
    s.append(svg('line', { x1: P.l, x2: W - P.r, y1: y(v), y2: y(v), stroke: 'var(--c-grid)' }));
    s.append(Object.assign(svg('text', { x: P.l - 8, y: y(v) + 4, 'text-anchor': 'end' }), { textContent: fmt(Math.round(v)) }));
  }
  const d = c.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  s.append(svg('path', { d: d + ` L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z`, class: 'area' }));
  const path = svg('path', { d, class: 'line-path' }); s.append(path);
  const step = Math.ceil(n / 8);
  c.labels.forEach((l, i) => { if (i % step === 0) s.append(Object.assign(svg('text', { x: x(i), y: H - 8, 'text-anchor': 'middle' }), { textContent: l.length > 8 ? l.slice(5) : l })); });
  c.values.forEach((v, i) => {
    const dot = svg('circle', { cx: x(i), cy: y(v), r: 3.5, class: 'dot' });
    dot.append(Object.assign(svg('title'), { textContent: `${window.xlLang.tr(c.labels[i])}: ${fmt(v)}` }));
    s.append(dot);
  });
  if (!reduced) { path.style.strokeDasharray = 2400; path.style.strokeDashoffset = 2400; raf(() => { path.style.transition = 'stroke-dashoffset 1.4s ease'; path.style.strokeDashoffset = 0; }); }
  return s;
}
function chartDonut(c) {
  const total = c.values.reduce((a, b) => a + b, 0) || 1, R = 70, C = 2 * Math.PI * R;
  const s = svg('svg', { viewBox: '0 0 200 200', class: 'chart', style: 'max-height:230px' });
  const g = svg('g', { transform: 'rotate(-90 100 100)' }); s.append(g);
  let off = 0;
  c.values.forEach((v, i) => {
    const len = v / total * C;
    const arc = svg('circle', { cx: 100, cy: 100, r: R, fill: 'none', stroke: PALETTE[i % PALETTE.length], 'stroke-width': 26, 'stroke-dasharray': `0 ${C}`, 'stroke-dashoffset': -off, style: 'transition:stroke-dasharray .9s ease' });
    arc.append(Object.assign(svg('title'), { textContent: `${window.xlLang.tr(c.labels[i])}: ${fmt(v)}` }));
    g.append(arc);
    raf(() => setTimeout(() => arc.setAttribute('stroke-dasharray', `${len} ${C - len}`), i * 120));
    off += len;
  });
  s.append(Object.assign(svg('text', { x: 100, y: 106, 'text-anchor': 'middle', style: 'font-size:20px;fill:var(--c-pie-ink);font-weight:800' }), { textContent: fmt(total) }));
  const legend = h('div', { class: 'legend' }, c.labels.map((l, i) => h('span', {}, h('i', { style: `background:${PALETTE[i % PALETTE.length]}` }), `${l} `, h('b', {}, `(${pct(c.values[i] / total)})`))));
  return h('div', {}, s, legend);
}
/* ---------- pie + table (the XLabs report composition) ---------- */
function twoLines(s, max) {
  s = String(s || '');
  if (s.length <= max) return [s];
  const words = s.split(' '); let a = '', b = '';
  for (const w of words) { if (!a) a = w; else if ((a + ' ' + w).length <= max) a += ' ' + w; else b += (b ? ' ' : '') + w; }
  if (!b) return [a];
  if (b.length > max) b = b.slice(0, max - 1) + '…';
  return [a, b];
}
function pieRows(c) {
  if (Array.isArray(c.rows) && c.rows.length) return c.rows.filter((r) => Number(r.value) > 0);
  return (c.labels || []).map((l, i) => ({ label: l, raw: l, value: Number(c.values[i]) || 0 })).filter((r) => r.value > 0);
}
/* ---------- drill-down: click a category to list its shipments ---------- */
const PLABEL = {};
/* click a number -> download the list behind it (CSV, opens in Excel). Same file style as the existing downloads. */
const FLAGS = { en: "data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 16%27%3E%3Crect width=%2724%27 height=%2716%27 fill=%27%23fff%27/%3E%3Crect y=%270.00%27 width=%2724%27 height=%271.23%27 fill=%27%23b22234%27/%3E%3Crect y=%272.46%27 width=%2724%27 height=%271.23%27 fill=%27%23b22234%27/%3E%3Crect y=%274.92%27 width=%2724%27 height=%271.23%27 fill=%27%23b22234%27/%3E%3Crect y=%277.38%27 width=%2724%27 height=%271.23%27 fill=%27%23b22234%27/%3E%3Crect y=%279.85%27 width=%2724%27 height=%271.23%27 fill=%27%23b22234%27/%3E%3Crect y=%2712.31%27 width=%2724%27 height=%271.23%27 fill=%27%23b22234%27/%3E%3Crect y=%2714.77%27 width=%2724%27 height=%271.23%27 fill=%27%23b22234%27/%3E%3Crect width=%2710%27 height=%278.6%27 fill=%27%233c3b6e%27/%3E%3C/svg%3E", ar: "data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 24 16%27%3E%3Crect width=%2724%27 height=%275.4%27 fill=%27%23ce1126%27/%3E%3Crect y=%275.3%27 width=%2724%27 height=%275.4%27 fill=%27%23fff%27/%3E%3Crect y=%2710.6%27 width=%2724%27 height=%275.4%27 fill=%27%23000%27/%3E%3Ccircle cx=%2712%27 cy=%278%27 r=%271.6%27 fill=%27%23c09300%27/%3E%3C/svg%3E" };
function langPicker() {
  const cur = window.xlLang.get(); const flag = (l) => h('img', { class: 'flag', src: FLAGS[l], alt: '', width: 24, height: 16 });
  const menu = h('div', { class: 'langmenu', hidden: true, role: 'listbox' }, [['en', 'English'], ['ar', 'العربية']].map(([l, n]) => h('button', { type: 'button', class: 'langopt' + (l === cur ? ' on' : ''), role: 'option', 'aria-selected': String(l === cur), onclick: () => { menu.hidden = true; if (l !== cur) { window.xlLang.set(l); state.me.lang = l; api('/api/users/' + state.me.id, { method: 'PUT', body: { lang: l } }).catch(() => {}); state.tabAnim = false; render(); } } }, flag(l), h('span', {}, n))));
  const btn = h('button', { type: 'button', class: 'btn icon ghost langbtn', 'aria-label': 'Language', 'aria-haspopup': 'listbox', onclick: (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; } }, flag(cur));
  const close = (e) => { if (!wrap.contains(e.target)) menu.hidden = true; }; document.addEventListener('click', close);
  const wrap = h('div', { class: 'langwrap' }, btn, menu); return wrap;
}
function userChip() {
  const nm = String(state.me.name || state.me.email || '?').trim(); const ini = (nm.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('') || '?').toUpperCase();
  let hs = 0; for (const ch of String(state.me.email || nm)) hs = (hs * 31 + ch.codePointAt(0)) % 360;
  const av = (photo, big) => photo ? h('img', { class: 'avatar' + (big ? ' pic' : ''), src: photo, alt: '' }) : h('span', { class: 'avatar', style: `background:hsl(${hs} 55% 45%)`, 'aria-hidden': 'true' }, ini);
  const fi = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true });
  const shrink = (file) => new Promise((ok, no) => { const u = URL.createObjectURL(file); const im = new Image(); im.onload = () => { const S = 160, cv = document.createElement('canvas'); cv.width = cv.height = S; const x = cv.getContext('2d'); const m = Math.min(im.width, im.height); x.drawImage(im, (im.width - m) / 2, (im.height - m) / 2, m, m, 0, 0, S, S); URL.revokeObjectURL(u); ok(cv.toDataURL('image/jpeg', 0.82)); }; im.onerror = () => no(new Error('الصورة مش مقروءة')); im.src = u; });
  const btn = h('button', { type: 'button', class: 'avbtn', title: 'صورة البروفايل', 'aria-label': 'صورة البروفايل', onclick: () => { menu.hidden = !menu.hidden; } }, av(state.me.photo));
  const up = h('button', { type: 'button', class: 'langopt', onclick: () => { menu.hidden = true; fi.click(); } }, state.me.photo ? 'تغيير الصورة' : 'ارفع صورة');
  const rm = state.me.photo ? h('button', { type: 'button', class: 'langopt', onclick: async () => { menu.hidden = true; try { await api('/api/me/photo', { method: 'DELETE' }); state.me.photo = ''; render(); } catch (e) { toast(e.message || 'حصل خطأ'); } } }, 'شيل الصورة') : null;
  const menu = h('div', { class: 'langmenu', hidden: true, style: 'direction:rtl' }, up, rm);
  fi.addEventListener('change', async () => { const f = fi.files[0]; if (!f) return; if (f.size > 8_000_000) { toast('الصورة كبيرة قوي'); return; } try { const data = await shrink(f); const r = await api('/api/me/photo', { method: 'POST', body: { data } }); state.me.photo = r.photo; render(); toast('اتحفظت صورتك'); } catch (e) { toast(e.message || 'حصل خطأ'); } });
  document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) menu.hidden = true; });
  const wrap = h('div', { class: 'langwrap' }, btn, menu, fi);
  return h('div', { class: 'userchip' }, wrap, h('bdi', {}, nm));
}
const elecPk = () => (state.project && state.project !== 'water' && state.project !== 'all') ? state.project : null;
function exportList(scope, unit, reason) {
  const ek = elecPk();
  // the file always belongs to the project on screen and to the day on screen
  let q = ek ? `project=${ek}&scope=${scope}&unit=${unit}&date=${encodeURIComponent(pdate(ek))}`
    : `scope=${scope}&unit=${unit}&date=${encodeURIComponent(pdate('water'))}`;
  if (reason) q += `&reason=${encodeURIComponent(reason)}`;
  if (!ek && scope === 'success' && state.sday) q += `&day=${encodeURIComponent(state.sday)}`;
  fetch((ek ? '/api/proj-export?' : '/api/export?') + q, { credentials: 'same-origin' }).then(async (r) => { if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || 'حصل خطأ'); } const cd = r.headers.get('Content-Disposition') || ''; const nm = (cd.match(/filename="([^"]+)"/) || [])[1] || 'list.csv'; return r.blob().then((b) => ({ b, nm })); })
    .then(({ b, nm }) => { const u = URL.createObjectURL(b); const a = h('a', { href: u, download: nm }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); toast('بيتحمّل الملف'); })
    .catch((e) => toast(e.message || 'حصل خطأ'));
}
const dlNum = (text, scope, unit, reason, cls) => h('button', { type: 'button', class: 'dlnum' + (cls ? ' ' + cls : ''), title: 'تنزيل القائمة (Excel)', 'aria-label': 'تنزيل القائمة', onclick: (e) => { e.stopPropagation(); exportList(scope, unit, reason); } }, text, h('span', { class: 'dlic', 'aria-hidden': 'true' }, '⬇'));
function downloadAll() {
  const ek = elecPk();
  const a = h('a', { href: ek ? `/api/proj-export?project=${ek}&scope=total&unit=shipments&date=${encodeURIComponent(pdate(ek))}` : `/api/problem-rows?format=csv&date=${encodeURIComponent(pdate('water'))}&problem=*`, download: '' });
  document.body.append(a); a.click(); a.remove(); toast('بيتحمّل الملف');
}
const allClick = () => ({ tabindex: '0', role: 'button', title: 'اضغط لتحميل كل الشحنات CSV', onclick: downloadAll, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); downloadAll(); } } });
function drill(r) {
  if (!r || !r.raw || r.raw === 'N-A' || elecPk()) return {};
  const open = () => openDrill(r);
  return { class: 'click', tabindex: '0', role: 'button', title: 'اضغط لعرض التفاصيل', onclick: open, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } };
}
function closeDrill() { const m = document.getElementById('drill'); if (m) { m.removeAttribute('id'); m.classList.add('out'); document.body.classList.remove('noscroll'); if (m._key) document.removeEventListener('keydown', m._key); setTimeout(() => m.remove(), reduced ? 0 : 180); if (m._back) m._back.focus?.(); } }
const FOCUSABLE = 'a[href],button:not([disabled]),input,select,textarea,[tabindex]:not([tabindex="-1"])';
async function openDrill(r) {
  closeDrill();
  const body = h('div', { class: 'modal-body' }, h('div', { class: 'skel-rows' }, [0, 1, 2, 3, 4, 5].map(() => h('div', { class: 'skel skel-row' }))));
  const sub = h('div', { class: 'sub' }, '');
  const exp = h('a', { class: 'btn primary sm pop', href: '#', style: 'display:none', onclick: () => toast('بيتحمّل الملف') }, 'تصدير CSV');
  const back = document.activeElement;
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': r.label, tabindex: '-1' },
    h('div', { class: 'modal-head' }, h('div', {}, h('h2', {}, r.label), sub), h('div', { class: 'modal-actions' }, exp, h('button', { class: 'btn ghost icon', 'aria-label': 'إغلاق', onclick: closeDrill }, '✕'))), body);
  const m = h('div', { id: 'drill', class: 'overlay', onclick: (e) => { if (e.target === m) closeDrill(); } }, box); m._back = back;
  m._key = (e) => {
    if (e.key === 'Escape') { closeDrill(); return; }
    if (e.key !== 'Tab') return;
    const f = [...box.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null);
    if (!f.length) { e.preventDefault(); box.focus(); return; }
    const first = f[0], last = f[f.length - 1], act = document.activeElement;
    if (e.shiftKey && (act === first || act === box || !box.contains(act))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (act === last || !box.contains(act))) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', m._key);
  document.body.append(m); document.body.classList.add('noscroll'); box.focus({ preventScroll: true });
  try {
    const all = r.raw === '*', bld = !!r.building;
    const q = bld ? `date=${encodeURIComponent(pdate('water'))}&building=${encodeURIComponent(r.raw)}` : `date=${encodeURIComponent(pdate('water'))}&problem=${encodeURIComponent(r.raw)}`;
    const d = await api('/api/problem-rows?' + q);
    body.textContent = '';
    if (!d.available) { body.append(h('p', { class: 'muted' }, 'تفاصيل اليوم ده لسه مش متاحة.')); return; }
    sub.textContent = `${fmt(d.count)} شحنة · ${fmt(d.meters)} عداد · تقرير ${pdate('water')}`;
    exp.href = '/api/problem-rows?format=csv&' + q; exp.style.display = '';
    if (all) { if (d.count < Number(r.shipments)) body.append(h('p', { class: 'note' }, `الجدول فيه ${fmt(d.count)} شحنة من ${fmt(r.shipments)}، باقي التفاصيل لسه مش متاحة.`)); }
    else if (!bld && Number(r.shipments ?? r.value) !== d.count) body.append(h('p', { class: 'note' }, `ملحوظة: الشارت فيه ${fmt(r.shipments ?? r.value)} شحنة والجدول فيه ${fmt(d.count)}، الفرق شحنات على عدادات اتنقلت لـ "تم الانتهاء".`));
    const mixed = all || bld;
    const rows = d.rows.map((x) => { const p = mixed ? (PLABEL[x.problem] || 'بدون حالة') : r.label; return Object.assign({ _p: p, _s: [x.id, x.serial, x.unit, p, x.sdate, x.amount].join(' ').toLowerCase() }, x); });
    const cols = [['id', 'رقم الشحنة', ''], ['amount', 'المبلغ', ''], ['serial', 'رقم العداد', ''], ['unit', 'الوحدة', ''], ['_p', 'المشكلة', 'hide-sm'], ['sdate', 'تاريخ الشحنة', 'hide-sm']];
    let term = '', sk = null, sd = 1, shown = 100, first = true;
    const cnt = h('span', { class: 'cnt' }, '');
    const tb = h('tbody', {});
    const more = h('button', { class: 'btn more', type: 'button' }, '');
    const ths = cols.map(([k, label, cls]) => {
      const t = h('th', { class: (cls + ' sortable').trim(), tabindex: '0', role: 'columnheader', 'aria-sort': 'none', onclick: () => sortBy(k), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); sortBy(k); } } }, label, h('i', { class: 'arr' }));
      t._k = k; return t;
    });
    const cmp = (a, b) => { const x = a[sk], y = b[sk]; if (sk === 'amount') return ((x ?? -1) - (y ?? -1)) * sd; return String(x ?? '').localeCompare(String(y ?? ''), 'en', { numeric: true }) * sd; };
    const sortBy = (k) => { if (sk === k) sd = -sd; else { sk = k; sd = 1; } shown = 100; draw(); };
    const draw = () => {
      let list = term ? rows.filter((x) => x._s.includes(term)) : rows;
      if (sk) list = list.slice().sort(cmp);
      ths.forEach((t) => { const on = t._k === sk; t.setAttribute('aria-sort', on ? (sd > 0 ? 'ascending' : 'descending') : 'none'); t.querySelector('.arr').textContent = on ? (sd > 0 ? '▲' : '▼') : ''; });
      tb.replaceChildren(...list.slice(0, shown).map((x) => h('tr', {}, h('td', { class: 'raw' }, x.id || '-'), h('td', { class: 'num' }, x.amount == null ? '-' : fmt(x.amount)), h('td', { class: 'raw' }, x.serial || '-'), h('td', { class: 'raw' }, x.unit || '-'), h('td', { class: 'mean hide-sm' }, x._p), h('td', { class: 'raw hide-sm' }, x.sdate || '-'))));
      if (!list.length) tb.append(h('tr', { class: 'empty' }, h('td', { colspan: 6 }, 'مفيش نتايج')));
      if (!first) tb.classList.add('still'); first = false;
      cnt.textContent = term ? `${fmt(list.length)} نتيجة من ${fmt(rows.length)}` : `${fmt(rows.length)} شحنة`;
      const left = list.length - shown;
      more.style.display = left > 0 ? '' : 'none'; more.textContent = `عرض ${fmt(Math.min(100, left))} كمان (باقي ${fmt(left)})`;
    };
    more.onclick = () => { shown += 100; draw(); };
    let timer; const search = h('input', { type: 'search', class: 'dsearch', placeholder: 'ابحث: رقم شحنة، عداد، وحدة...', 'aria-label': 'بحث', autocomplete: 'off', oninput: (e) => { clearTimeout(timer); timer = setTimeout(() => { term = e.target.value.trim().toLowerCase(); shown = 100; draw(); }, 120); } });
    body.append(h('div', { class: 'dtools' }, search, cnt));
    body.append(h('div', { class: 'tscroll modal-scroll' }, h('table', { class: 'tbl drill' }, h('thead', {}, h('tr', {}, ths)), tb)), h('div', { class: 'morewrap' }, more));
    draw();
  } catch (e) { body.textContent = ''; body.append(h('p', { class: 'note' }, e.message === 'error' ? 'حصلت مشكلة في التحميل' : e.message)); }
}
function pieTable(rows, total) {
  rows.forEach((r) => { PLABEL[r.raw] = r.label; });
  const counts = rows.some((r) => r.meters != null && r.shipments != null);
  const th = counts ? ['المشكلة (الأصل)', 'المعنى', 'عدد العدادات', 'الشحنات', 'النسبة'] : ['العنصر', 'القيمة', 'النسبة'];
  const tb = h('tbody');
  rows.forEach((r) => {
    if (counts) tb.append(h('tr', Object.assign({}, drill(r)),
      h('td', { class: 'raw hide-sm' }, r.raw || r.label),
      h('td', { class: 'mean' }, r.label),
      h('td', { class: 'num' }, fmt(r.meters ?? 0)),
      h('td', { class: 'num' }, fmt(r.shipments ?? r.value)),
      h('td', { class: 'num' }, pct(r.value / total))));
    else tb.append(h('tr', {}, h('td', { class: 'mean' }, r.label), h('td', { class: 'num' }, fmt(r.value)), h('td', { class: 'num' }, pct(r.value / total))));
  });
  if (counts) {
    const tm = rows.reduce((a, r) => ({ meters: a.meters + (r.meters || 0), shipments: a.shipments + (r.shipments || 0) }), { meters: 0, shipments: 0 });
    tb.append(h('tr', Object.assign({}, allClick(), { class: 'total click' }), h('td', { class: 'hide-sm' }), h('td', { class: 'mean' }, 'الإجمالي'), h('td', { class: 'num' }, fmt(tm.meters)), h('td', { class: 'num' }, fmt(tm.shipments)), h('td', { class: 'num' }, '100.0%')));
  }
  return h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, th.map((x, i) => h('th', { class: counts && i === 0 ? 'hide-sm' : '' }, x)))), tb));
}

async function pullBar() {
  if (!state.me || state.me.role !== 'admin') return null;
  const r = await api('/api/pulls?scope=water').catch(() => null); if (!r) return null;
  const last = r.last; const head = last ? ['آخر سحب: ', h('b', { dir: 'ltr' }, last.at_cairo), ' (توقيت القاهرة) · ' + fmt(last.rows) + ' شحنة · ' + fmt(last.meters) + ' عداد', last.added ? ' · +' + fmt(last.added) + ' جديدة' : '', last.removed ? ' · -' + fmt(last.removed) + ' اختفت' : ''] : ['لسه مفيش سحب مسجّل'];
  const rows = r.list.map((x) => h('tr', {}, h('td', { dir: 'ltr' }, x.at_cairo), h('td', { dir: 'ltr' }, x.date), h('td', {}, fmt(x.rows)), h('td', {}, fmt(x.meters)), h('td', {}, x.added ? '+' + fmt(x.added) : '0'), h('td', {}, x.removed ? '-' + fmt(x.removed) : '0'), h('td', {}, x.status === 'ok' ? 'تم' : (x.status === 'rejected' ? 'مرفوض: ' + (x.note || '') : x.status))));
  return h('details', { class: 'pullbar' }, h('summary', {}, ...head),
    r.list.length ? h('div', { class: 'tablewrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['وقت السحب', 'تاريخ التقرير', 'شحنات', 'عدادات', 'جديد', 'اختفى', 'الحالة'].map((t) => h('th', {}, t)))), h('tbody', {}, rows))) : null);
}
function compactSummary(meta, k) {
  // One compact summary (replaces the 4 KPI cards + the summary table): same numbers, same download links, same day-over-day comparison.
  if (!meta || meta.naMeters == null || !k || k.length < 4) return null;
  // Summary table shows plain numbers only, no % badge / "vs" comparison (owner request 2026-12-01); the 4 top cards keep theirs.
  const cell = (v, sc, unit, kc) => h('td', { class: 'num' }, h('div', { class: 'sm-cell' }, dlNum(fmt(v), sc, unit)));
  const row = (label, sc, m, mk, s, sk, cls) => h('tr', { class: cls || '' }, h('td', { class: 'mean' }, dlNum(label, sc, 'all', '', 'rowlbl')), cell(m, sc, 'meters', mk), cell(s, sc, 'shipments', sk));
  return h('div', { class: 'card w-full t-summary', style: '--i:2' }, h('div', { class: 'cardhead' }, h('h3', {}, 'ملخص العدادات والشحنات')),
    h('div', { class: 'cardbody' }, h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini sumcmp' },
      h('thead', {}, h('tr', {}, ['', 'عدد العدادات', 'عدد الشحنات'].map((x) => h('th', {}, x)))),
      h('tbody', {}, row('إجمالي العدادات', 'total', meta.meters, k[1], meta.shipments, k[0], 'total'), row('العدادات التي بها مشاكل', 'problem', meta.problemMeters, k[2], meta.problemShipments, k[3]), row('جاري العمل عليها', 'progress', meta.naMeters, null, meta.naShipments, null))))));
}
function summaryCard(t) {
  // Under the 4 headline cards: one row per group, meters = shipments. Same definitions as the cards (total meters = card 2).
  if (!t || t.naMeters == null) return null;
  const open = t.openMeters != null; // electric Failed tab: the total row excludes Success (owner request 2026-12-01); water/total pages have no openMeters and keep the old numbers
  const tm = open ? t.openMeters : t.meters; const ts = open ? t.openShipments : t.shipments; const tsc = open ? 'open' : 'total';
  const row = (label, m, sh, cls, sc) => h('tr', { class: cls || '' }, h('td', { class: 'mean' }, dlNum(label, sc, 'all', '', 'rowlbl')), h('td', { class: 'num' }, dlNum(fmt(m), sc, 'meters')), h('td', { class: 'num' }, dlNum(fmt(sh), sc, 'shipments')));
  return h('div', { class: 'card w-full t-summary', style: '--i:2' }, h('div', { class: 'cardhead' }, h('h3', {}, 'ملخص العدادات والشحنات')),
    h('div', { class: 'cardbody' }, h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' },
      h('thead', {}, h('tr', {}, ['', 'عدد العدادات', 'عدد الشحنات'].map((x) => h('th', {}, x)))),
      h('tbody', {}, row('إجمالي العدادات', tm, ts, 'total', tsc), row('العدادات التي بها مشاكل', t.problemMeters, t.problemShipments, '', 'problem'), row('جاري العمل عليها', t.naMeters, t.naShipments, '', 'progress'))))));
}
function miniTable() { return null; }
function completedPie(v) {
  // Same pie (style, animation, legend) as the problems analysis, over the "solved by" breakdown.
  const rs = ((v && v.reasons) || []).filter((r) => r.shipments > 0);
  if (!rs.length) return null;
  const c = { rows: rs.map((r) => ({ label: r.reason, value: r.shipments })), config: { type: 'pie', width: 'full' } };
  const out = chartPie(c);
  return h('div', { class: 'card w-full t-pie', style: '--i:5' }, h('div', { class: 'cardhead' }, h('h3', {}, 'تحليل الشحنات المكتملة · تم الحل بواسطة'), h('span', { class: 'meta' }, 'عدد الشحنات')), h('div', { class: 'cardbody' }, out.body.lastChild));
}
function dayLabel(d, today) { const [y, m, dd] = String(d).split('-'); return (d === today ? 'النهارده · ' : '') + `${dd}/${m}/${y}`; }
function daysCard(v) {
  // Pick a day: every تم الحل number below (table, pie, export) then shows only what was solved that day.
  const days = (v && v.days) || []; if (!days.length) return null;
  if (state.sday && !days.some((x) => x.day === state.sday)) state.sday = '';
  const pick = (d) => { state.sday = d; state.tabAnim = false; render(); };
  const sel = h('select', { style: 'color:#0a2c5c;background:#fff;min-width:170px', 'aria-label': 'اختار اليوم', onchange: (e) => pick(e.target.value) }, h('option', { value: '' }, 'كل الأيام'), ...days.map((x) => h('option', { value: x.day, selected: x.day === state.sday }, dayLabel(x.day, v.today))));
  const tot = days.reduce((a, x) => ({ m: a.m + x.meters, s: a.s + x.shipments }), { m: 0, s: 0 });
  return h('div', { class: 'card w-full t-summary', style: '--i:3' }, h('div', { class: 'cardhead' }, h('h3', {}, 'اشتغلنا على كام كل يوم'), sel),
    h('div', { class: 'cardbody' }, h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' }, h('thead', {}, h('tr', {}, ['اليوم', 'عدد العدادات', 'عدد الشحنات'].map((x) => h('th', {}, x)))),
      h('tbody', {}, days.map((x) => h('tr', { class: x.day === state.sday ? 'total' : '', style: 'cursor:pointer', onclick: () => pick(x.day === state.sday ? '' : x.day) }, h('td', { class: 'mean' }, dayLabel(x.day, v.today)), h('td', { class: 'num' }, fmt(x.meters)), h('td', { class: 'num' }, fmt(x.shipments)))),
        h('tr', { class: state.sday ? '' : 'total', style: 'cursor:pointer', onclick: () => pick('') }, h('td', { class: 'mean' }, 'كل الأيام'), h('td', { class: 'num' }, fmt(tot.m)), h('td', { class: 'num' }, fmt(tot.s))))))));
}
function completedCard(v) {
  // Completed shipments: resolved technician visits grouped by resolution reason (placeholder: the visit "note" until the real reason source is defined).
  const rs = (v && v.reasons) || [];
  const tm = rs.reduce((a, r) => ({ m: a.m + r.meters, s: a.s + r.shipments }), { m: 0, s: 0 });
  const body = rs.length ? h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, ['تم الحل بواسطة', 'عدد العدادات', 'عدد الشحنات', 'النسبة'].map((x) => h('th', {}, x)))),
    h('tbody', {}, rs.map((r) => h('tr', {}, h('td', { class: 'mean' }, r.reason), h('td', { class: 'num' }, dlNum(fmt(r.meters), 'success', 'meters', r.reason)), h('td', { class: 'num' }, dlNum(fmt(r.shipments), 'success', 'shipments', r.reason)), h('td', { class: 'num' }, pct(tm.s ? r.shipments / tm.s : 0)))),
      h('tr', { class: 'total' }, h('td', { class: 'mean' }, 'الإجمالي'), h('td', { class: 'num' }, dlNum(fmt(tm.m), 'success', 'meters')), h('td', { class: 'num' }, dlNum(fmt(tm.s), 'success', 'shipments')), h('td', { class: 'num' }, '100.0%')))))
    : h('p', { class: 'notice' }, 'لسه مفيش شحنات مكتملة متسجلة.');
  return h('div', { class: 'card w-full t-summary', style: '--i:4' }, h('div', { class: 'cardhead' }, h('h3', {}, 'الشحنات المكتملة' + (state.sday ? ' · ' + dayLabel(state.sday, v.today) : '')), h('span', { class: 'meta' }, dlNum(`${fmt(tm.s)} شحنة`, 'success', 'shipments', '', 'inhead'), ' · ', dlNum(`${fmt(tm.m)} عداد`, 'success', 'meters', '', 'inhead'))), h('div', { class: 'cardbody' }, body));
}
/* the pie animation starts the moment the pie is on screen (not at page load while it is still below the fold) */
function playWhenSeen(el) {
  el.classList.add('wait'); let done = false; const go = () => { if (done) return; done = true; el.classList.remove('wait'); el.classList.add('go'); };
  if (!('IntersectionObserver' in window)) { go(); return; }
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { go(); io.disconnect(); } }, { threshold: 0.35 });
  requestAnimationFrame(() => io.observe(el));
}
function chartPie(c) {
  const rows = pieRows(c).map((x) => (x.raw === 'N-A' || /بدون حالة/.test(x.label || '')) ? Object.assign({}, x, { label: 'جاري العمل عليها' }) : x);
  if (!rows.length) return h('p', { class: 'notice' }, 'مفيش مشاكل متسجلة لسه');
  const PCOL = (c.config && c.config.colors) || {}; const colOf = (r, i) => PCOL[r.label] || BLUE[i % BLUE.length];
  const total = rows.reduce((a, r) => a + Number(r.value), 0) || 1;
  const W = 400, H = 330, CX = 200, CY = 165, R = 140;
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pie', role: 'img' });
  const defs = svg('defs');
  const sheen = svg('radialGradient', { id: 'pieSheen', cx: '38%', cy: '24%', r: '82%' });
  sheen.append(svg('stop', { offset: '0', 'stop-color': '#ffffff', 'stop-opacity': '.22' }),
    svg('stop', { offset: '.6', 'stop-color': '#ffffff', 'stop-opacity': '0' }),
    svg('stop', { offset: '1', 'stop-color': '#04122a', 'stop-opacity': '.18' }));
  const shadow = svg('filter', { id: 'pieShadow', x: '-25%', y: '-25%', width: '150%', height: '150%' });
  shadow.append(svg('feDropShadow', { dx: '0', dy: '6', stdDeviation: '8', 'flood-color': '#0a2c5c', 'flood-opacity': '.20' }));
  defs.append(sheen, shadow); s.append(defs);
  const g = svg('g', { filter: 'url(#pieShadow)' });
  let ang = -Math.PI / 2; const slices = [];
  rows.forEach((r, i) => {
    const frac = Number(r.value) / total, a0 = ang, a1 = ang + frac * Math.PI * 2; ang = a1;
    const x0 = CX + R * Math.cos(a0), y0 = CY + R * Math.sin(a0), x1 = CX + R * Math.cos(a1), y1 = CY + R * Math.sin(a1);
    const d = frac > 0.9995
      ? `M ${CX} ${CY - R} A ${R} ${R} 0 1 1 ${CX - 0.01} ${CY - R} Z`
      : `M ${CX} ${CY} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${R} ${R} 0 ${frac > 0.5 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
    const p = svg('path', { d, fill: colOf(r, i), stroke: '#fff', 'stroke-width': '1.5', 'stroke-linejoin': 'round', style: `--k:${i};--dx:${(Math.cos((a0 + a1) / 2) * 22).toFixed(1)}px;--dy:${(Math.sin((a0 + a1) / 2) * 22).toFixed(1)}px` });
    p.append(Object.assign(svg('title'), { textContent: `${window.xlLang.tr(r.label)}: ${fmt(r.value)} (${pct(frac)})` }));
    if (r.raw && r.raw !== 'N-A') { const dr = drill(r); p.setAttribute('class', 'click'); for (const [k, v] of Object.entries(dr)) if (k.startsWith('on')) p.addEventListener(k.slice(2), v); else if (k !== 'class') p.setAttribute(k, v); }
    g.append(p); slices.push(Object.assign({ frac, mid: (a0 + a1) / 2 }, r));
  });
  g.append(svg('circle', { cx: CX, cy: CY, r: R, fill: 'url(#pieSheen)', 'pointer-events': 'none' }));
  s.append(g);
  if (!reduced) playWhenSeen(s);
  if (!reduced) { s.append(svg('circle', { cx: CX, cy: CY, r: R, class: 'pie-ring', fill: 'none' }), svg('circle', { cx: CX, cy: CY, r: R, class: 'pie-ring r2', fill: 'none' })); }
  slices.forEach((x, i) => { x.i = i; }); slices.filter((x) => x.frac >= 0.2).forEach((x) => {
    const rr = R * .62, lx = CX + rr * Math.cos(x.mid), ly = CY + rr * Math.sin(x.mid);
    const lines = twoLines(window.xlLang.tr(x.label), 15); const lite = x.i >= 6;
    const t = svg('text', { x: lx, y: ly - lines.length * 7, 'text-anchor': 'middle', 'font-size': '12', 'font-weight': '700', style: `fill:${lite ? '#0a2c5c' : '#fff'}` });
    lines.forEach((ln, i) => t.append(Object.assign(svg('tspan', { x: lx, dy: i ? 15 : 0 }), { textContent: ln })));
    t.append(Object.assign(svg('tspan', { x: lx, dy: 16, style: `fill:${lite ? '#0a2c5c' : '#cfe0f3'}`, 'font-size': '11.5', 'font-weight': '600' }), { textContent: `${pct(x.frac)} (${fmt(x.value)})` }));
    s.append(t);
  });
  const legend = h('div', { class: 'legend' }, slices.map((x, i) => h('span', drill(x), h('i', { style: `background:${colOf(x, i)}` }), `${x.label} `, h('b', {}, `(${fmt(x.value)})`))));
  const t = c.meta;
  const ek = elecPk(); // electric: download THIS project's problem sheet, not the water one (owner request 2026-12-01)
  const head = t && t.shipments ? h('a', { class: 'click', href: ek ? '/api/problem-sheet?format=csv&project=' + ek + '&date=' + encodeURIComponent(pdate(ek)) : '/api/meters?format=csv&date=' + encodeURIComponent(pdate('water')), download: '', title: 'تنزيل شيت عدادات المشاكل CSV' }, `عدادات المشاكل: ${fmt(t.problemMeters)}  |  شحناتها: ${fmt(t.problemShipments)}  ⬇`) : null;
  const right = h('div', {}, pieTable(rows, total), miniTable(t));
  const left = h('div', { class: 'pieside' }, s, legend);
  return { head, body: h('div', { class: 'piegrid' }, right, left) };
}

const RENDER = { kpi: chartKpi, hbar: chartHBar, bar: chartBar, line: chartLine, donut: chartDonut, pie: chartPie };
function chartCard(c, i) {
  const out = (RENDER[c.config.type] || chartHBar)(c);
  const boxed = out && !out.nodeType && (out.body || out.head);
  const body = boxed ? out.body : out;
  const extra = boxed ? out.head : null;
  const head = h('div', { class: 'cardhead' }, h('h3', {}, c.title === 'شحنة النهاردة' ? ['شحنات يوم ', h('bdi', { dir: 'ltr' }, pdate('water'))] : c.title), extra ? h('span', { class: 'meta' }, extra) : null);
  return h('div', { class: `card w-${c.config.width || 'half'} t-${c.config.type}${c.config.type === 'kpi' && !i ? ' hero-kpi' : ''}`, style: `--i:${Math.min(i || 0, 8)}` }, head, h('div', { class: 'cardbody' }, body));
}

/* ---------- trend: top 3 problem types across stored days ---------- */
const TCOL = ['#0b43d8', '#16a3b8', '#e8890c'];
function trendCard(t, i) {
  const n = t.dates.length, W = 640, H = 240, P = { l: 44, r: 16, t: 14, b: 30 };
  const max = Math.max(1, ...t.series.flatMap((s) => s.values)) * 1.12;
  const x = (k) => P.l + (n === 1 ? (W - P.l - P.r) / 2 : k * (W - P.l - P.r) / (n - 1));
  const y = (v) => P.t + (H - P.t - P.b) * (1 - v / max);
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart trend', role: 'img', 'aria-label': 'trend' });
  for (let g = 0; g <= 4; g++) { const v = max * g / 4; s.append(svg('line', { x1: P.l, x2: W - P.r, y1: y(v), y2: y(v), stroke: 'var(--c-grid)' })); s.append(Object.assign(svg('text', { x: P.l - 8, y: y(v) + 4, 'text-anchor': 'end' }), { textContent: fmt(Math.round(v)) })); }
  const step = Math.ceil(n / 7);
  t.dates.forEach((dt, k) => { if (k % step === 0 || k === n - 1) s.append(Object.assign(svg('text', { x: x(k), y: H - 8, 'text-anchor': 'middle' }), { textContent: dt.slice(5) })); });
  t.series.forEach((se, j) => {
    const col = TCOL[j % 3];
    if (n > 1) { const p = svg('path', { d: se.values.map((v, k) => `${k ? 'L' : 'M'}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join(' '), fill: 'none', stroke: col, 'stroke-width': 2.6, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', pathLength: 1, class: 'tline' }); p.style.setProperty('--j', j); s.append(p); }
    se.values.forEach((v, k) => { const dot = svg('circle', { cx: x(k), cy: y(v), r: 4, fill: col, stroke: 'var(--c-surface)', 'stroke-width': 1.5 }); dot.append(Object.assign(svg('title'), { textContent: `${se.label} · ${t.dates[k]}: ${fmt(v)}` })); s.append(dot); });
  });
  const legend = h('div', { class: 'legend trendleg' }, t.series.map((se, j) => h('span', {}, h('i', { style: `background:${TCOL[j % 3]}` }), se.label, ' ', h('b', {}, `(${fmt(se.values[n - 1])})`))));
  return h('div', { class: 'card w-full t-trend', style: `--i:${Math.min(i || 0, 8)}` }, h('div', { class: 'cardhead' }, h('h3', {}, 'اتجاه أكتر ٣ مشاكل عبر الأيام'), h('span', { class: 'meta' }, `${n} يوم · عدد الشحنات`)), h('div', { class: 'cardbody' }, s, legend, n < 2 ? h('p', { class: 'muted' }, 'الخط بيظهر لما يبقى فيه يومين أو أكتر.') : null));
}

/* ---------- views ---------- */
const theme = {
  get: () => document.documentElement.dataset.theme || 'light',
  set(v) { const r = document.documentElement; r.classList.add('theming'); clearTimeout(theme._t); theme._t = setTimeout(() => r.classList.remove('theming'), 350); r.dataset.theme = v; document.querySelectorAll('.logo-img').forEach((i) => { i.src = logoSrc(); }); try { localStorage.setItem('xl-theme', v); } catch {} const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = v === 'dark' ? '#0b1d38' : '#092b59'; },
};
const themeIcon = (dark) => { const k = { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  return dark ? svg('svg', k, svg('circle', { cx: 12, cy: 12, r: 4 }), svg('path', { d: 'M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4' })) : svg('svg', k, svg('path', { d: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z' })); }; // moon in light mode, sun in dark mode (SVG, no font glyph)
const themeBtn = () => h('button', { class: 'btn icon ghost', title: 'Dark / light mode', 'aria-label': 'Toggle theme', onclick: (e) => { const b = e.currentTarget; if (!reduced) b.animate({ transform: ['rotate(0)', 'rotate(360deg)'] }, { duration: 500, easing: 'cubic-bezier(.2,.8,.2,1)' }); theme.set(theme.get() === 'dark' ? 'light' : 'dark'); b.replaceChildren(themeIcon(theme.get() === 'dark')); } }, themeIcon(theme.get() === 'dark'));
const state = { me: null, tab: 'dash', date: null, dates: {}, project: 'all', ldate: '', lfrom: '', lto: '' };
/* One chosen day per project ('' = that project's latest pull day). A view only ever reads/writes its own project's day. */
const pjKey = () => (state.project && state.project !== 'all' ? state.project : 'water');
const pdate = (k) => (state.dates[k || pjKey()] || '');
const setPdate = (k, v) => { state.dates[k || pjKey()] = v || ''; };

async function boot() {
  // Show the login form immediately on first load instead of a blank page while /api/me loads (owner request 2026-12-01); a valid session swaps it for the app.
  if (!state.me && !$app.firstChild) renderLogin();
  try { state.me = (await api('/api/me')).user; if (state.me.lang && window.xlLang.get() !== state.me.lang) window.xlLang.set(state.me.lang); if (state.me.mustChange) renderForceChange(); else render(); }
  catch { state.me = null; if (!$app.querySelector('.login')) renderLogin(); }
}

function renderLogin() {
  const err = h('div', { class: 'err' });
  const user = h('input', { type: 'text', placeholder: 'الاسم أو الإيميل', autocomplete: 'username', required: true });
  const pw = h('input', { type: 'password', placeholder: 'الباسورد', autocomplete: 'current-password', required: true });
  const submit = async (e) => {
    e.preventDefault(); err.textContent = ''; const f = e.currentTarget;
    const btn = f.querySelector('button[type=submit]'); let orb = null;
    if (!reduced) { f.classList.add('lgo-busy'); orb = h('div', { class: 'lgo-w', 'aria-hidden': 'true' }, h('div', { class: 'lgo-s' }, [['-63px', '0px', '-34px'], ['-21px', '-34px', '0px'], ['21px', '34px', '0px'], ['63px', '0px', '34px']].map(([rx, dx, dy]) => h('i', { style: `--rx:${rx};--dx:${dx};--dy:${dy}` }, '•')))); f.append(orb); }
    btn.disabled = true; const bt = btn.textContent; btn.textContent = 'جاري الدخول…';
    try { await api('/api/login', { method: 'POST', body: { email: user.value, password: pw.value } }); await boot(); }
    catch (x) { f.classList.remove('lgo-busy'); if (orb) orb.remove(); btn.disabled = false; btn.textContent = bt; err.textContent = x.message; f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }
  };
  state.entered = false;
  $app.replaceChildren(h('div', { class: 'loginwrap' }, h('div', { style: 'position:absolute;top:16px;inset-inline-end:16px' }, themeBtn()),
    h('form', { class: 'login', onsubmit: submit },
      h('div', { class: 'brand' }, logo()),
      user, pw, err,
      h('button', { class: 'btn primary block', type: 'submit' }, 'دخول'))));
}

function renderForceChange() {
  const err = h('div', { class: 'err' });
  const p1 = h('input', { type: 'password', placeholder: 'الباسورد الجديد (8 حروف على الأقل)', autocomplete: 'new-password', required: true });
  const p2 = h('input', { type: 'password', placeholder: 'اكتبه تاني للتأكيد', autocomplete: 'new-password', required: true });
  const submit = async (e) => {
    e.preventDefault(); err.textContent = '';
    if (p1.value.length < 8) { err.textContent = 'الباسورد 8 حروف على الأقل'; return; }
    if (p1.value !== p2.value) { err.textContent = 'الباسوردين مش زي بعض'; return; }
    try { await api('/api/change-password', { method: 'POST', body: { password: p1.value } }); await boot(); }
    catch (x) { err.textContent = x.message; }
  };
  $app.replaceChildren(h('div', { class: 'loginwrap' }, h('div', { style: 'position:absolute;top:16px;inset-inline-end:16px' }, themeBtn()),
    h('form', { class: 'login', onsubmit: submit },
      h('div', { class: 'brand' }, logo()),
      h('h1', {}, 'اختار باسورد جديد'),
      h('div', { class: 'hint' }, 'ده أول دخول، لازم تغيّر الباسورد المؤقت قبل ما تكمل'),
      p1, p2, err,
      h('button', { class: 'btn primary block', type: 'submit' }, 'حفظ ودخول'),
      h('button', { class: 'btn ghost block', type: 'button', onclick: async () => { await api('/api/logout', { method: 'POST' }); state.me = null; renderLogin(); } }, 'خروج'))));
}

const SECTIONS = [['dash', 'Dashboard', 'لوحة التحكم'], ['pulls', 'Pull log', 'سجل السحب'],
  ['modem', 'Modem report', 'تقرير المودم'],
  ['users', 'Users', 'المستخدمين'], ['db', 'Database', 'قاعدة البيانات']];
const TAB_SECTION = { dash: 'dash', pulls: 'pulls', users: 'users', db: 'db', scan: 'scan', charts: 'scan', modem: 'modem' };
const permsOf = (u) => { const p = String((u && u.perms) || '').split(',').map((x) => x.trim()).filter(Boolean); return p.length ? p : ['dash']; };
const canSection = (k) => { const me = state.me; if (!me) return false; if (me.role === 'admin') return true; return permsOf(me).includes(k); };
// projects: ONE toggle per user (1 = every project, 0 = no project at all). Separate from the sections; admin always has all.
const canProjects = () => { const me = state.me; if (!me) return false; if (me.role === 'admin') return true; return me.projects == null ? true : Number(me.projects) !== 0; };

function shell(content) {
  // the water project tabs only exist for an account that has projects at all (one toggle per user, all or none)
  const tabs = canProjects() ? [['dash', 'لوحة التحكم'], ['meters', 'عدادات المشاكل'], ['visits', 'زيارات الفنيين'], ['history', 'السجل']] : [];
  if (canSection('users')) tabs.push(['users', 'المستخدمين']);
  if (canSection('pulls')) tabs.push(['pulls', 'سجل السحب']);
  if (canSection('db')) tabs.push(['db', 'قاعدة البيانات']);
  return [
    h('header', { class: 'topbar' + (state.entered ? '' : ' enter') + (state.tabAnim ? ' tabsw' : '') },
      h('div', { class: 'brand' }, logo()),
      h('nav', { class: 'nav' }, tabs.map(([k, l]) => h('button', { class: 'btn' + (state.tab === k ? ' on' : ''), onclick: () => { state.tabAnim = true; state.tab = k; render(); } }, l))),
      state.me.role === 'admin' ? langPicker() : null,
      themeBtn(),
      userChip(),
      h('button', { class: 'btn ghost', onclick: async () => { await api('/api/logout', { method: 'POST' }); state.me = null; renderLogin(); } }, 'تسجيل الخروج')),
    h('div', { class: 'layout' }, projNav(), h('main', { class: 'page' + (state.tabAnim ? ' tabsw' : '') }, content))];
}

/* One timer for the whole page. It patches numbers in place instead of rebuilding the page, it stops when the tab
   changes, and it stays quiet while an input is focused, so typing is never interrupted. */
let xlAutoT = null, xlAutoTab = null;
function xlAuto(fn, ms) {
  clearTimeout(xlAutoT); xlAutoTab = state.tab;
  xlAutoT = setTimeout(() => {
    if (!state.me || state.tab !== xlAutoTab) return;
    const a = document.activeElement;
    if (a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) { xlAuto(fn, ms); return; }
    fn();
  }, ms);
}

async function render() {
  if (xlAutoTab && xlAutoTab !== state.tab) { clearTimeout(xlAutoT); xlAutoT = null; xlAutoTab = null; }
  if (state.project && state.project !== 'water' && state.tab === 'dash') state.dview = state.dview;
  const elec = state.project && state.project !== 'water' && state.project !== 'all';
  const sc = (k, fn) => async () => { if (elec) return [projChips(), ...(await viewProjTab(k, state.project))]; const r = await fn(); return [projChips(), ...(Array.isArray(r) ? r : [r])]; };
  const blocked = (() => { const sec = TAB_SECTION[state.tab]; if (!sec) return false; if (canSection(sec)) return false; const first = SECTIONS.find(([k]) => canSection(k)); state.tab = first ? ({ dash: 'dash', pulls: 'pulls', users: 'users', db: 'db' }[first[0]] || 'dash') : 'dash'; return true; })();
  if (blocked) { state.tabAnim = false; }
  // no projects for this account: no project page, no project numbers, no project picker (the sections stay as they are)
  const noProj = !canProjects();
  const PROJ_TABS = ['dash', 'meters', 'visits', 'history'];
  if (noProj) { state.project = ''; if (PROJ_TABS.includes(state.tab) && !canSection('dash')) { const f = SECTIONS.find(([k]) => canSection(k)); state.tab = f ? ({ dash: 'dash', pulls: 'pulls', users: 'users', db: 'db' }[f[0]] || 'dash') : 'dash'; } }
  const noProjView = async () => [h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'المشاريع')), h('div', { class: 'cardbody' }, h('p', {}, 'حسابك مش متاح له أي مشروع، فمفيش أرقام ولا صفحات مشاريع. كلّم الأدمن لو محتاج تشوفها.')))];
  const view = blocked
    ? async () => [h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'مفيش صلاحية')), h('div', { class: 'cardbody' }, h('p', {}, 'القسم ده مش مفتوح لحسابك. كلّم الأدمن.')))]
    : (noProj && PROJ_TABS.includes(state.tab)) ? noProjView
    : (state.project && state.project !== 'water' && state.tab === 'dash') ? viewProject : { dash: viewDash, meters: sc('meters', viewMeters), visits: sc('visits', viewVisits), history: sc('history', viewHistory), users: viewUsers, pulls: viewPulls, db: viewDb, scan: viewScan, charts: viewCharts, modem: viewModem }[state.tab] || viewDash;
  try {
    if (state.me && !$app.querySelector('.topbar')) { $app.replaceChildren(...shell(skeleton())); state.entered = true; }
    else $app.classList.add('busy');
    const content = await view();
    $app.replaceChildren(...shell(content)); state.entered = true; state.tabAnim = false;
  }
  catch (e) {
    if (e.status === 401) { state.me = null; renderLogin(); } else if (e.status === 403 && /الباسورد/.test(e.message)) renderForceChange();
    else $app.replaceChildren(...shell(h('p', { class: 'err' }, e.message)));
  } finally { $app.classList.remove('busy'); state.tabAnim = false; }
}

async function waterReasonsLoad() { try { const r = await api('/api/reasons'); if (Array.isArray(r.reasons) && r.reasons.length) MT_OK = r.reasons; if (Array.isArray(r.field) && r.field.length) MT_BAD = r.field; return r.all || null; } catch { return null; } }
async function waterReasonAdmin() {
  if (!state.me || state.me.role !== 'admin') return null; const RR = (await api('/api/proj-reasons')).reasons.water; if (!RR) return null; const e2 = h('div', { class: 'err', role: 'alert' });
  const call = async (path, body) => { e2.textContent = ''; try { await api(path, { method: 'POST', body }); await render(); } catch (e) { e2.textContent = e.message; } };
  const block = (kind, title) => { const nw = h('input', { placeholder: 'اسم السبب' });
    return h('div', { class: 'pf-rs' }, h('b', {}, title), ...RR[kind].map((x) => h('div', { class: 'pf-r' }, h('span', {}, x.label), h('button', { class: 'btn sm', onclick: () => { const v = prompt('اسم السبب', x.label); if (v && v.trim() && v.trim() !== x.label) call('/api/proj-reason-rename', { id: x.id, label: v.trim() }); } }, 'تعديل'), h('button', { class: 'btn sm ghost', onclick: () => { if (confirm('تخفي السبب ده من القايمة؟ العدادات اللي عليه بتفضل زي ما هي.')) call('/api/proj-reason-del', { id: x.id }); } }, 'إخفاء'))),
      h('div', { class: 'pf-r' }, nw, h('button', { class: 'btn sm primary', onclick: () => { if (nw.value.trim()) call('/api/proj-reason-add', { project: 'water', kind, label: nw.value.trim() }); } }, 'إضافة'))); };
  return h('div', { class: 'card w-full' }, h('div', { class: 'cardbody' }, h('details', { class: 'pf-admin' }, h('summary', {}, 'إدارة الأسباب (للأدمن)'), block('problem', 'أسباب لم يُحل'), block('solved', 'أسباب تم الحل'), e2)));
}
async function viewDash() {
  const out = await viewDashBase();
  try { return [...(Array.isArray(out) ? out : [out]), await uploadCard('water')]; } catch { return out; }
}
async function viewDashBase() {
  await waterReasonsLoad();
  const d = await api('/api/dashboard' + (pdate('water') ? `?date=${encodeURIComponent(pdate('water'))}` : ''));
  setPdate('water', d.date);
  (d.types || []).forEach((t) => { PLABEL[t.raw || t.key] = t.label; });
  const di = d.dates.indexOf(d.date);
  const go = (k) => { setPdate('water', d.dates[k]); render(); };
  const sel = h('select', { 'aria-label': 'تاريخ التقرير', onchange: (e) => { setPdate('water', e.target.value); render(); } },
    d.dates.slice().reverse().map((x) => h('option', { value: x, selected: x === d.date }, x)));
  const prevB = h('button', { class: 'btn sm', disabled: di <= 0, onclick: () => go(di - 1) }, 'السابق');
  const nextB = h('button', { class: 'btn sm', disabled: di >= d.dates.length - 1, onclick: () => go(di + 1) }, 'التالي');
  const hero = h('div', { class: 'hero' },
    h('h1', {}, 'تحليل مشاكل العدادات والشحنات'),
    h('div', { class: 'sub' }, 'تقرير يوم ', h('bdi', { dir: 'ltr' }, d.date)));
  const toolbar = h('div', { class: 'toolbar daynav' }, h('span', { class: 'lbl' }, 'تاريخ التقرير'), prevB, sel, nextB);
  const pb = await pullBar();
  const stc = await api('/api/status-counter?date=' + encodeURIComponent(d.date)).catch(() => null);
  const cardsAll = d.charts.map((c, i) => chartCard(c, i)); const ccard = counterCard(stc);
  const pieIdx = d.charts.findIndex((c) => c.config && c.config.type === 'pie');
  // Failed tab: the problem-type pie shows only the Failed problem types (the "no status" / In Progress slice belongs to the In Progress tab).
  let failedPart = null;
  if (pieIdx >= 0) { const pc = d.charts[pieIdx]; const keep = (r) => r.raw !== 'N-A'; const rows = (pc.rows || []).filter(keep); const idx = (pc.raws || []).map((r, i) => (r !== 'N-A' ? i : -1)).filter((i) => i >= 0);
    failedPart = rows.length ? chartCard(Object.assign({}, pc, { rows, labels: idx.map((i) => pc.labels[i]), values: idx.map((i) => pc.values[i]), raws: idx.map((i) => pc.raws[i]), pairs: idx.map((i) => (pc.pairs || [])[i]) }), pieIdx) : h('div', { class: 'card w-full' }, h('div', { class: 'cardbody' }, h('p', { class: 'notice' }, 'مفيش عدادات Failed.'))); }
  const restCards = cardsAll.filter((_, i) => i >= 4 && i !== pieIdx);
  const sumCard = d.charts.length ? compactSummary((d.charts.find((c) => c.meta) || {}).meta, d.charts.slice(0, 4)) : null;
  const analysis = d.charts.length ? h('div', { class: 'grid' }, h('h2', { class: 'sec-title', style: 'grid-column:1/-1;margin:var(--s-4) 0 0' }, 'التحليل'), ...restCards, d.trend && d.trend.series.length ? trendCard(d.trend, d.charts.length) : null) : null;
  const statusRow = ccard ? h('div', { class: 'grid' }, ccard) : null;
  const dv = state.dview || 'problems';
  const vis = dv === 'completed' ? await api('/api/visits' + (state.sday ? '?day=' + encodeURIComponent(state.sday) : '')).catch(() => null) : null;
  const sw = h('div', { class: 'seg', role: 'tablist' }, [['problems', 'Failed'], ['pending', 'In Progress'], ['completed', 'Success']].map(([k, l]) => h('button', { class: 'btn' + (dv === k ? ' on' : ''), role: 'tab', 'aria-selected': String(dv === k), onclick: () => { state.dview = k; state.tabAnim = true; render(); } }, l)));
  if (dv === 'completed') { const h1 = hero.querySelector('h1'); if (h1) h1.textContent = 'الشحنات المكتملة'; } if (dv === 'completed') return [hero, toolbar, sw, h('div', { class: 'grid' }, daysCard(vis), completedCard(vis), completedPie(vis), manualCard(vis))];
  if (dv === 'pending') { const h1 = hero.querySelector('h1'); if (h1) h1.textContent = 'عدادات جاري العمل عليها'; return [hero, toolbar, sw, await pendingView()]; }
  const sin = h('input', { placeholder: 'ابحث برقم العداد', inputmode: 'numeric', dir: 'ltr', autocomplete: 'off', 'aria-label': 'رقم العداد' });
  const found = meterSearch('water', sin); sin.addEventListener('keydown', (e) => { if (e.key === 'Enter') found.go(); });
  const head = h('div', { class: 'card w-full wl-head' }, h('div', { class: 'cardbody' }, h('div', { class: 'wl-row' }, toolbar, pb, h('div', { class: 'wl-find' }, sin, h('button', { class: 'btn primary', onclick: () => found.go() }, 'بحث')))));
  // The 4 headline cards are back on Water (owner request 2026-12-01), same as the electricity projects, with the compact summary under them.
  const top4 = cardsAll.slice(0, 4);
  return [hero, head, sw, found, top4.length ? h('div', { class: 'grid' }, ...top4) : null, sumCard ? h('div', { class: 'grid' }, sumCard) : null, failedPart ? h('div', { class: 'grid' }, failedPart) : null, analysis, await waterReasonAdmin()];
}


/* ---------- manual result control: set a meter's result from the dashboard ---------- */
const PENDING_NAME = 'جاري العمل'; // placeholder, the user will name this tab
async function setResult(serial, resolved, reason) {
  try { await api('/api/visit-set', { method: 'POST', body: { serial, resolved, reason } }); } catch (e) { toast(e.message || 'حصل خطأ'); return false; }
  state.tabAnim = false; undoToast(serial, resolved ? 'اتنقل لـ تم الحل' : 'اتنقل لـ لم يُحل'); await render(); return true;
}
function undoToast(serial, msg) {
  const t = h('div', { class: 'toast', role: 'status' }, h('span', { class: 'tick' }, '✓'), msg, h('button', { class: 'toast-undo', onclick: async () => { t.remove(); try { await api('/api/visit-undo', { method: 'POST', body: { serial } }); toast('تم التراجع'); await render(); } catch (e) { toast(e.message || 'حصل خطأ'); } } }, 'تراجع'));
  document.body.append(t); setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, 7000);
}
async function pendingView() {
  const d = await api('/api/pending').catch(() => null);
  const out = h('div', { class: 'grid' });
  const res = h('div', { class: 'w-full' });
  const inp = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'رقم العداد', style: 'flex:0 1 320px;max-width:320px', dir: 'ltr', 'aria-label': 'رقم العداد', onkeydown: (e) => { if (e.key === 'Enter') look(null, 'meter'); } });
  const binp = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'رقم المبنى (مثال: 1 أو 100)', style: 'flex:0 1 320px;max-width:320px', dir: 'ltr', 'aria-label': 'رقم المبنى', onkeydown: (e) => { if (e.key === 'Enter') look(null, 'building'); } });
  async function look(serial, kind) {
    kind = kind || 'meter'; if (serial) inp.value = serial; const q = (kind === 'building' ? binp.value : inp.value).trim(); if (!q) { (kind === 'building' ? binp : inp).focus(); return; }
    res.replaceChildren(h('p', { class: 'notice' }, 'بيدوّر...'));
    if (kind === 'building') {
      let bd; try { bd = await api('/api/building-lookup?b=' + encodeURIComponent(q)); } catch (e) { res.replaceChildren(h('p', { class: 'notice', role: 'alert' }, e.message || 'حصل خطأ')); return; }
      const GL = { success: 'Success', field: 'Failed', progress: 'In Progress' }; // the tab names
      const mt = h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, ['رقم العداد', 'الوحدة', 'عدد الشحنات', 'القيمة', 'موجود في', 'السبب', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, bd.meters.map((x) => h('tr', {}, h('td', { class: 'num', dir: 'ltr' }, x.serial || '-'), h('td', { dir: 'ltr' }, x.unit), h('td', { class: 'num' }, fmt(x.shipments)), h('td', { class: 'num' }, fmt(x.amount)), h('td', {}, GL[x.group]), h('td', {}, x.reason || '-'), h('td', {}, x.serial ? h('button', { class: 'btn sm', onclick: () => look(x.serial, 'meter') }, 'فتح العداد') : ''))))));
      const st = h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, ['التاريخ', 'الوحدة', 'رقم العداد', 'رقم الشحنة', 'القيمة', 'الحالة', 'السبب'].map((x) => h('th', {}, x)))),
        h('tbody', {}, bd.rows.map((r) => h('tr', {}, h('td', { class: 'num' }, r.sdate || bd.date), h('td', { dir: 'ltr' }, r.unit), h('td', { class: 'num', dir: 'ltr' }, r.serial), h('td', { class: 'num', dir: 'ltr' }, r.id), h('td', { class: 'num' }, r.amount == null ? '' : fmt(r.amount)), h('td', {}, GL[r.status] || 'In Progress'), h('td', {}, r.reason ? (PLABEL[r.reason] || r.reason) : '-'))))));
      res.replaceChildren(h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'المبنى ', h('bdi', { dir: 'ltr' }, bd.building)), h('span', { class: 'meta' }, `${fmt(bd.meters.length)} عداد · ${fmt(bd.shipments)} شحنة`)),
        h('div', { class: 'cardbody' }, h('h4', {}, 'العدادات'), mt, h('h4', { style: 'margin-top:var(--s-4)' }, 'الشحنات'), st)));
      return;
    }
    let m; try { m = await api('/api/meter-lookup?serial=' + encodeURIComponent(q)); } catch (e) { res.replaceChildren(h('p', { class: 'notice', role: 'alert' }, e.message || 'حصل خطأ')); return; }
    const rs = (await api('/api/reasons').catch(() => ({ reasons: [] }))).reasons;
    const dl = h('span', {}); const FR = MT_OK; const FF = MT_BAD; const optsFor = (st) => (st === 'success' ? FR : st === 'field' ? FF : []);
    const GL0 = { success: 'تم الحل', field: 'لم يُحل', progress: 'جاري العمل' };
    const apply = async () => { try { const r = await api('/api/meter-apply', { method: 'POST', body: { serial: m.serial } });
        if (r.group === 'progress') { toast(`اتحفظت. العداد لسه في جاري العمل (${fmt(r.resolved)} من ${fmt(r.total)} اتحلت)`); return; }
        undoToast(m.serial, 'اتنقل لـ ' + GL0[r.group]); state.tabAnim = false; render(); } catch (e) { toast(e.message || 'حصل خطأ'); } };
    const gl = GL0[m.group];
    if (m.group === 'success') {
      const rt = h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, ['رقم الشحنة', 'القيمة', 'الحالة', 'نوع المشكلة (تم الحل بواسطة)'].map((x) => h('th', {}, x)))),
        h('tbody', {}, m.rows.map((x) => h('tr', { class: 'st-success' }, h('td', { class: 'num', dir: 'ltr' }, x.id || ''), h('td', { class: 'num' }, x.amount == null ? '' : fmt(x.amount)), h('td', {}, 'تم الحل'), h('td', {}, [x.note, x.extra].filter(Boolean).join(' - ') || '-'))))));
      res.replaceChildren(h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'العداد ', h('bdi', { dir: 'ltr' }, m.serial)), h('span', { class: 'meta' }, `${fmt(m.shipments)} شحنة · تم الحل`)),
        h('div', { class: 'cardbody' }, h('p', { class: 'rd-sub' }, 'الوحدة: ', h('bdi', { dir: 'ltr' }, m.unit || '-')), h('p', { class: 'notice' }, '✓ المشكلة اتحلت وتفاصيلها محفوظة.'), rt, h('div', { class: 'rd-actions', style: 'justify-content:flex-start;margin-top:var(--s-3)' }, h('button', { class: 'btn', onclick: async () => { if (!confirm('ترجّع العداد للشغل؟')) return; try { await api('/api/visit-undo', { method: 'POST', body: { serial: m.serial } }); toast('اتراجع'); state.tabAnim = false; render(); } catch (e) { toast(e.message || 'حصل خطأ'); } } }, 'رجّع العداد للشغل')))));
      return;
    }
    const STATES = [['field', 'لم يتم حلها'], ['success', 'تم الحل']];
    const mc = meterCtl(m.serial, { state: m.rows.every((r) => r.state === 'success') && m.rows.length ? 'success' : m.rows.some((r) => r.state === 'field') ? 'field' : '', note: '' });
    const tbl = h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist ship-edit' }, h('thead', {}, h('tr', {}, ['رقم الشحنة', 'القيمة', 'المشكلة الأصلية', 'حالة الشحنة', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, m.rows.map((r) => {
        const sel = h('select', { 'aria-label': 'حالة الشحنة', disabled: !r.id || r.locked, oninput: () => { btn.textContent = 'حفظ'; msg.textContent = ''; } }, h('option', { value: '', disabled: true, selected: !r.state }, 'اختار الحالة'), ...STATES.map(([v, l]) => h('option', { value: v, selected: r.state === v }, l)));
        const msg = h('span', { class: 'ship-msg', role: 'status' });
        const btn = h('button', { class: 'btn sm primary', disabled: !r.id || r.locked, title: r.locked ? 'اتحلت قبل كده ومقفولة' : '', onclick: async () => {
          if (!sel.value) { msg.textContent = 'اختار حالة الشحنة الأول'; msg.classList.remove('ok'); sel.focus(); return; }
          btn.disabled = true; try { await api('/api/shipment-status', { method: 'POST', body: { id: r.id, state: sel.value } }); r.state = sel.value; tr.className = 'st-' + r.state; msg.textContent = '✓ اتحفظ'; msg.classList.add('ok'); } catch (e) { msg.textContent = e.message || 'حصل خطأ'; msg.classList.remove('ok'); } btn.disabled = !r.id || r.locked; } }, r.locked ? '🔒' : 'حفظ');
        const tr = h('tr', { class: r.state ? 'st-' + r.state : '' }, h('td', { class: 'num', dir: 'ltr' }, r.id || ''), h('td', { class: 'num' }, r.amount == null ? '' : fmt(r.amount)), h('td', {}, r.problem ? (PLABEL[r.problem] || r.problem) : 'بدون حالة'), h('td', {}, sel), h('td', { class: 'ship-act' }, btn, msg)); return tr; }),
        h('tr', { class: 'total' }, h('td', { class: 'mean' }, 'الإجمالي'), h('td', { class: 'num' }, fmt(m.amount)), h('td', {}, ''), h('td', {}, ''), h('td', {}, '')))));
    res.replaceChildren(h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'العداد ', h('bdi', { dir: 'ltr' }, m.serial)), h('span', { class: 'meta' }, `${fmt(m.shipments)} شحنة · دلوقتي في ${gl}`)),
      h('div', { class: 'cardbody' }, h('p', { class: 'rd-sub' }, 'الوحدة: ', h('bdi', { dir: 'ltr' }, m.unit || '-')), m.rows.some((x) => x.closed) ? h('p', { class: 'notice' }, 'العداد ده رجعله شحنة جديدة: جرّب عليها تاني. الشحنات القديمة (🔒) مقفولة.') : null,
        h('h4', {}, 'حالة العداد'), h('div', { class: 'toolbar', style: 'margin:0 0 var(--s-3);flex-wrap:wrap;gap:8px' }, mc.st, mc.nt, mc.btn, mc.msg), h('h4', {}, 'الشحنات'), tbl)));
  }
  const find = h('div', { class: 'card w-full t-summary', style: '--i:3' }, h('div', { class: 'cardhead' }, h('h3', {}, 'دوّر على عداد أو مبنى')),
    h('div', { class: 'cardbody' }, h('div', { class: 'toolbar', style: 'margin:0 0 var(--s-3)' }, h('span', { class: 'lbl' }, 'العداد'), inp, h('button', { class: 'btn primary', onclick: () => look(null, 'meter') }, 'عرض شحنات العداد')),
      h('div', { class: 'toolbar', style: 'margin:0' }, h('span', { class: 'lbl' }, 'المبنى'), binp, h('button', { class: 'btn primary', onclick: () => look(null, 'building') }, 'عرض شحنات المبنى')), res));
  const stc = await api('/api/status-counter').catch(() => null); { const cc = counterCard(stc); if (cc) out.append(cc); }
  out.append(find);
  if (d && d.available) {
    const SB = { success: ['ok', 'تم الحل'], field: ['bad', 'لم يُحل'] };
    // pendingView() only ever renders the water page, so its project key is the same implicit one pdate()/setPdate() use.
    // Before this, `pk` was read here with nothing named pk in scope, so the In Progress tab threw "pk is not defined".
    const pkey = pjKey();
    const cols = [{ h: 'رقم العداد', v: (x) => serialDisp(pkey, x.serial), num: true }, { h: 'تاريخ الشحنة', v: (x) => String(x.sdate || '').slice(0, 40), num: true }, { h: 'عدد الشحنات', v: (x) => x.shipments, num: true }, { h: 'الحالة', v: () => '', node: (x) => { x._c = x._c || meterCtl(x.serial, { state: x.status === 'success' || x.status === 'field' ? x.status : '', note: '' }); return x._c.st; } }, { h: 'نوع المشكلة', v: () => '', node: (x) => x._c.nt }, { h: '', v: () => '', node: (x) => h('span', { class: 'ship-act' }, x._c.btn, x._c.msg) }];
    const lt = listTable(d.rows, cols, { filter: [['all', 'الكل'], ['success', 'تم الحل'], ['field', 'لم يُحل'], ['none', 'بدون حالة']], test: (x, f) => (f === 'none' ? !x.status : x.status === f) });
    out.append(h('div', { class: 'card w-full t-summary', style: '--i:3' }, h('div', { class: 'cardhead' }, h('h3', {}, 'العدادات اللي جاري العمل عليها'), h('span', { class: 'meta' }, dlNum(`${fmt(d.shipments)} شحنة`, 'progress', 'shipments', '', 'inhead'), ' · ', dlNum(`${fmt(d.meters)} عداد`, 'progress', 'meters', '', 'inhead'))), h('div', { class: 'cardbody' }, h('p', { class: 'rd-sub' }, 'ابحث برقم العداد، اختار حالته ونوع المشكلة واضغط حفظ. العداد بيروح تم الحل أو لم يُحل.'), lt))); }
  return out;
}
function manualCard(v) {
  const rows = ((v && v.rows) || []).filter((x) => x.manual && (!state.sday || x.visited === state.sday)); if (!rows.length) return null;
  const cols = [{ h: 'رقم العداد', v: (x) => x.serial, num: true }, { h: 'النتيجة', v: (x) => (x.resolved ? 'تم الحل' : 'لم يتم الحل') }, { h: 'تم الحل بواسطة', v: (x) => x.reason || '' }, { h: 'عدد الشحنات', v: (x) => x.shipments, num: true }, { h: 'تاريخ الحل', v: (x) => x.visited || '', num: true },
    { h: '', v: () => '', node: (x) => h('button', { class: 'btn sm', onclick: async () => { try { await api('/api/visit-undo', { method: 'POST', body: { serial: x.serial } }); toast('تم التراجع'); render(); } catch (e) { toast(e.message || 'حصل خطأ'); } } }, 'تراجع') }];
  return h('div', { class: 'card w-full t-summary', style: '--i:6' }, h('div', { class: 'cardhead' }, h('h3', {}, 'اللي اتحدد يدويًا')), h('div', { class: 'cardbody' }, listTable(rows, cols)));
}

async function viewHistory() {
  const d = await api('/api/history');
  const hero = h('div', { class: 'hero' }, h('h1', {}, 'سجل التقارير'), h('div', { class: 'sub' }, `آخر ${d.keepDays} يوم، وبعدها بتتمسح تلقائي`));
  const warn = d.warning ? h('div', { class: 'notice', role: 'alert' },
    h('b', {}, `تنبيه: ${d.warning.count} ${d.warning.count > 1 ? 'تقارير' : 'تقرير'} (من ${d.warning.from} إلى ${d.warning.to}) هتتمسح ${d.warning.daysLeft <= 0 ? 'النهاردة' : 'يوم ' + d.warning.purgeOn}.`),
    h('span', {}, ' نزّلها الأول من الزرار "تنزيل" قبل ما تتمسح.')) : null;
  const rows = d.list.map((x) => h('tr', { class: x.expiring ? 'exp' : '' },
    h('td', { class: 'num' }, x.date), h('td', { class: 'num' }, fmt(x.shipments)), h('td', { class: 'num' }, fmt(x.meters)), h('td', { class: 'num' }, x.problemPct + '%'),
    h('td', { class: 'num hide-sm' }, x.expiring ? h('span', { class: 'badge warn' }, x.daysLeft <= 0 ? 'النهاردة' : `باقي ${x.daysLeft} يوم`) : `${x.daysLeft} يوم`),
    h('td', {}, h('div', { class: 'toolbar', style: 'margin:0;justify-content:center' },
      h('button', { class: 'btn sm primary', onclick: () => { setPdate('water', x.date); state.tab = 'dash'; render(); } }, 'فتح'),
      h('a', { class: 'btn sm', href: '/api/report.xlsx?date=' + x.date, download: '' }, 'Excel'),
      h('a', { class: 'btn sm', href: '/api/report.csv?date=' + x.date, download: '' }, 'CSV')))));
  return [hero, warn, h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'التقارير المحفوظة'), h('span', { class: 'meta' }, `${d.list.length} يوم`)),
    h('div', { class: 'cardbody', style: 'padding:0' }, d.list.length ? h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, ['التاريخ', 'الشحنات', 'العدادات', '% مشاكل', 'يتمسح بعد', ''].map((x, i) => h('th', { class: i === 4 ? 'hide-sm' : '' }, x)))), h('tbody', {}, rows))) : h('p', { style: 'padding:16px' }, 'مفيش تقارير لسه.')))];
}

/* ---------- problem meters: one row per meter, no duplicates ---------- */
function statChips(items) { return h('div', { class: 'chips' }, items.map(([l, v]) => h('div', { class: 'chip' }, h('b', { class: 'num' }, fmt(v)), h('span', {}, l)))); }
let MT_OK = ['مشكلة توصيلات', 'مشكلة مودم', 'الشريحة مش مطابقة للسيستم']; // solved: what was done
let MT_BAD = ['شاشة العداد لا تعمل', 'سلك العداد', 'لا يوجد عداد', 'مشكلة مودم']; // not solved: why
// Meter-level status: solved / not solved + the problem type, saved on the meter (all its open shipments follow).
function meterCtl(serial, init, done) {
  const st = h('select', { 'aria-label': 'حالة العداد' }, h('option', { value: '', disabled: true, selected: !init.state }, 'اختار الحالة'), h('option', { value: 'success', selected: init.state === 'success' }, 'تم الحل'), h('option', { value: 'field', selected: init.state === 'field' }, 'لم يُحل'));
  const nt = h('select', { 'aria-label': 'نوع المشكلة' }); const msg = h('span', { class: 'ship-msg', role: 'status' });
  const fill = (keep) => { const o = st.value === 'success' ? MT_OK : st.value === 'field' ? MT_BAD : []; nt.replaceChildren(h('option', { value: '', disabled: true, selected: !o.includes(keep) }, 'اختار نوع المشكلة'), ...o.map((v) => h('option', { value: v, selected: keep === v }, v))); nt.disabled = !o.length; nt.value = o.includes(keep) ? keep : ''; };
  st.addEventListener('input', () => { fill(''); msg.textContent = ''; }); fill(init.note || '');
  const btn = h('button', { type: 'button', class: 'btn sm primary', onclick: async () => {
    if (!st.value) { msg.textContent = 'اختار الحالة'; return; } if (!nt.value) { msg.textContent = 'اختار نوع المشكلة'; return; }
    btn.disabled = true; try { await api('/api/meter-set', { method: 'POST', body: { serial, state: st.value, note: nt.value } }); undoToast(serial, st.value === 'success' ? 'اتنقل لـ تم الحل' : 'اتنقل لـ لم يُحل'); state.tabAnim = false; await render(); if (done) done(); }
    catch (e) { msg.textContent = e.message || 'حصل خطأ'; } btn.disabled = false; } }, 'حفظ');
  return { st, nt, btn, msg };
}
function counterCard(c) {
  // Two boxes (solved / not solved) with the problem types, plus in progress. Counted in meters.
  if (!c || !c.groups) return null; const G = c.groups; if (!(G.success.meters + G.field.meters + G.progress.meters)) return null;
  const defs = [['success', 'Success', 'ok'], ['field', 'Failed', 'bad'], ['progress', 'In Progress', 'wip']];
  const box = ([k, label, cls]) => { const g = G[k]; return h('div', { class: 'sc-box sc-' + cls, 'data-status': k }, h('div', { class: 'sc-head' }, h('span', { class: 'sc-lbl' }, label), h('b', { class: 'sc-n' }, fmt(g.meters)), h('span', { class: 'sc-sub' }, `عداد · ${fmt(g.shipments)} شحنة`)),
    g.types.length ? h('ul', { class: 'sc-types' }, g.types.map((t) => h('li', {}, h('span', {}, t.label), h('span', {}, h('b', {}, fmt(t.meters)), h('small', { style: 'opacity:.7;margin-inline-start:6px' }, `عداد · ${fmt(t.shipments)} شحنة`))))) : h('p', { class: 'sc-none' }, 'لا يوجد')); };
  return h('div', { class: 'card w-full t-summary', style: '--i:3' }, h('div', { class: 'cardhead' }, h('h3', {}, 'عداد حالة العدادات'), h('span', { class: 'meta' }, 'مع نوع المشكلة')), h('div', { class: 'cardbody' }, h('div', { class: 'sc-grid' }, defs.map(box))));
}
function listTable(rows, cols, opts = {}) {
  const PAGE = 200; let q = '', page = 1, flt = 'all';
  const wrap = h('div', {}), body = h('tbody'), more = h('button', { class: 'btn sm', style: 'display:none', onclick: () => { page++; draw(); } }, 'عرض المزيد'), cnt = h('span', { class: 'meta' });
  const search = h('input', { type: 'search', placeholder: 'ابحث برقم العداد أو الوحدة أو المشكلة', oninput: (e) => { q = e.target.value.trim().toLowerCase(); page = 1; draw(); } });
  const fsel = opts.filter ? h('select', { onchange: (e) => { flt = e.target.value; page = 1; draw(); } }, opts.filter.map(([v, l]) => h('option', { value: v }, l))) : null;
  function draw() {
    const list = (opts.needQuery && !q) ? [] : rows.filter((x) => (flt === 'all' || opts.test(x, flt)) && (!q || cols.some((c) => String(c.v(x)).toLowerCase().includes(q))));
    body.replaceChildren(...list.slice(0, page * PAGE).map((x) => h('tr', opts.onRow ? { class: 'rowlink', style: 'cursor:pointer', onclick: () => opts.onRow(x) } : {}, cols.map((c) => h('td', { class: (c.num ? 'num' : '') + (c.cls ? ' ' + c.cls : '') }, c.node ? c.node(x) : String(c.v(x)))))));
    more.style.display = list.length > page * PAGE ? '' : 'none'; cnt.textContent = (opts.needQuery && !q) ? 'ابحث برقم العداد عشان يظهر' : fmt(list.length) + ' صف';
  }
  draw();
  wrap.append(h('div', { class: 'toolbar', style: 'margin:0 0 var(--s-3)' }, search, fsel, cnt),
    h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, cols.map((c) => h('th', {}, c.h)))), body)), h('div', { style: 'text-align:center;margin-top:var(--s-3)' }, more));
  return wrap;
}
// "Problem meter serials sheet" card: one project (pk) or all of them; always shown, even with zero counts
async function problemSheetCard(pk) {
  const d = await api('/api/problem-sheet?project=' + pk + (pdate(pk) ? '&date=' + encodeURIComponent(pdate(pk)) : '')); const all = pk === 'all';
    const cols = [...(all ? [{ h: 'المشروع', v: (x) => x.project }] : []), { h: 'رقم العداد', v: (x) => x.serial, num: true }, { h: 'الوحدة', v: (x) => x.unit }, { h: 'المشكلة', v: (x) => PLABEL[x.problem] || x.problem, node: (x) => { const lab = PLABEL[x.problem] || x.problem || ''; return x.problem_raw && x.problem_raw !== lab ? [h('div', {}, lab), h('div', { class: 'muted', style: 'font-size:var(--fs-small)', dir: 'ltr', title: x.problem_raw }, x.problem_raw)] : lab; } }, { h: 'عدد الشحنات', v: (x) => x.shipments, num: true }];
  return { d, card: h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'شيت عدادات المشاكل'), h('span', { class: 'meta' }, h('a', { class: 'btn sm', href: '/api/problem-sheet?format=csv&project=' + pk + (pdate(pk) ? '&date=' + encodeURIComponent(pdate(pk)) : ''), download: '' }, 'تنزيل CSV'))),
    h('div', { class: 'cardbody' }, statChips([['عدد العدادات', d.meters], ['إجمالي الشحنات', d.shipments]]), listTable(d.rows || [], cols))) };
}
async function viewMeters() {
  const pk = state.project === 'all' ? 'all' : 'water'; const { d, card } = await problemSheetCard(pk);
  const hero = h('div', { class: 'hero' }, h('h1', {}, 'عدادات المشاكل'), h('div', { class: 'sub' }, 'كل عداد مرة واحدة بدون تكرار، مع عدد شحناته', d.date ? [' · تقرير ', h('bdi', { dir: 'ltr' }, d.date)] : ''));
  return [hero, card];
}
/* ---------- technician visits: cumulative, resolved and not resolved ---------- */
async function viewVisits() {
  const d = await api('/api/visits');
  const hero = h('div', { class: 'hero' }, h('h1', {}, 'زيارات الفنيين'), h('div', { class: 'sub' }, 'تراكمي (مش يومي): كل عداد نزل له فني، مشكلته، شحناته، وهل اتحلت'));
  const note = !d.total ? h('p', { class: 'notice' }, 'لسه مفيش زيارات متسجلة. البيانات بتتضاف من الـ API (ingest-visits) أو من ملف الفنيين.') : null;
  const badge = (x) => x.resolved === null ? h('span', { class: 'badge soft' }, 'غير محدد') : x.resolved ? h('span', { class: 'badge ok' }, 'اتحلت') : h('span', { class: 'badge warn' }, 'لسه');
  const cols = [{ h: 'رقم العداد', v: (x) => x.serial, num: true }, { h: 'الوحدة', v: (x) => x.unit }, { h: 'المشكلة', v: (x) => PLABEL[x.problem] || x.problem }, { h: 'عدد الشحنات', v: (x) => x.shipments, num: true },
    { h: 'اتحلت؟', v: (x) => (x.resolved === null ? 'غير محدد' : x.resolved ? 'اتحلت' : 'لسه'), node: badge }, { h: 'تاريخ الزيارة', v: (x) => x.visited, num: true }];
  const flt = [['all', 'الكل'], ['resolved', 'اتحلت'], ['unresolved', 'لسه ما اتحلتش']];
  const test = (x, f) => (f === 'resolved' ? x.resolved === true : x.resolved !== true);
  return [hero, h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'عدادات نزل لها فني'), h('span', { class: 'meta' }, h('a', { class: 'btn sm', href: '/api/visits?format=csv', download: '' }, 'تنزيل CSV'))),
    h('div', { class: 'cardbody' }, note, statChips([['عدادات نزل لها فني', d.total], ['اتحلت', d.resolved], ['لسه ما اتحلتش', d.unresolved], ['إجمالي شحناتها', d.shipments]]), listTable(d.rows, cols, { filter: flt, test })))];
}

async function viewPulls() {
  const r = await api('/api/pulls?limit=100'); const last = r.last; const pr = (await api('/api/pull-requests').catch(() => ({}))).last;
  const prTxt = !pr ? '' : pr.status === 'pending' ? 'طلب السحب اتبعت (' + pr.at.slice(11, 16) + ' UTC) وبانتظار الـpuller...' : pr.status === 'done' ? 'آخر طلب سحب اتنفذ' : pr.status === 'expired' ? 'آخر طلب سحب انتهى من غير ما الـpuller يرد' : 'آخر طلب سحب فشل' + (pr.note ? ': ' + pr.note : '');
  const nowBtn = h('button', { class: 'btn primary', disabled: !!pr && pr.status === 'pending', onclick: async () => { nowBtn.disabled = true; try { await api('/api/pull-requests', { method: 'POST', body: {} }); toast('اتبعت طلب السحب'); await render(); } catch (e) { nowBtn.disabled = false; alert(e.message); } } }, 'اسحب دلوقتي');
  const prSpan = h('span', { class: 'meta' }, prTxt);
  if (pr && pr.status === 'pending') {
    const tick = () => api('/api/pull-requests').catch(() => ({})).then((n) => {
      const q = n && n.last; if (!q) return;
      prSpan.textContent = q.status === 'pending' ? 'طلب السحب اتبعت (' + String(q.at || '').slice(11, 16) + ' UTC) وبانتظار الـpuller...' : q.status === 'done' ? 'آخر طلب سحب اتنفذ' : q.status === 'expired' ? 'آخر طلب سحب انتهى من غير ما الـpuller يرد' : 'آخر طلب سحب فشل' + (q.note ? ': ' + q.note : '');
      if (q.status === 'pending') xlAuto(tick, 8000);
    });
    xlAuto(tick, 8000);
  }

  const ago = last ? Math.max(0, Math.round((Date.now() - new Date(String(last.at).replace(' ', 'T') + 'Z').getTime()) / 60000)) : null;
  const agoTxt = ago == null ? '' : ago < 60 ? 'من ' + ago + ' دقيقة' : ago < 1440 ? 'من ' + Math.round(ago / 60) + ' ساعة' : 'من ' + Math.round(ago / 1440) + ' يوم';
  const stTxt = (x) => x.status === 'ok' ? 'تم' : x.status === 'rejected' ? 'مرفوض' + (x.note ? ': ' + x.note : '') : x.status;
  const rows = r.list.map((x) => h('tr', { class: x.status === 'ok' ? '' : 'st-field' }, h('td', { dir: 'ltr' }, x.at_cairo), h('td', { dir: 'ltr' }, x.date || ''), h('td', { dir: 'ltr' }, x.source || ''), h('td', { class: 'num' }, fmt(x.rows)), h('td', { class: 'num' }, fmt(x.meters)), h('td', { class: 'num' }, x.added ? '+' + fmt(x.added) : '0'), h('td', { class: 'num' }, x.removed ? '-' + fmt(x.removed) : '0'), h('td', {}, stTxt(x))));
  return h('div', {},
    h('div', { class: 'hero' }, h('h1', {}, 'سجل السحب'), h('div', { class: 'toolbar', style: 'justify-content:center' }, nowBtn, prTxt ? prSpan : null), h('div', { class: 'sub' }, last ? ['آخر سحب: ', h('bdi', { dir: 'ltr' }, last.at_cairo), ' (توقيت القاهرة) ', agoTxt] : 'لسه مفيش سحب مسجّل')),
    h('div', { class: 'card w-full' }, h('div', { class: 'cardbody' }, r.list.length ? h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, ['وقت السحب (القاهرة)', 'تاريخ التقرير', 'المصدر', 'شحنات', 'عدادات', 'جديد', 'اختفى', 'الحالة'].map((t) => h('th', {}, t)))), h('tbody', {}, rows))) : h('p', {}, 'مفيش سحوبات.'))));
}
async function viewUsers() {
  const { users } = await api('/api/users');
  const ik = await api('/api/ingest-key').catch(() => ({ set: false }));
  const keyBox = h('div', { class: 'keybox' });
  const mkKey = async () => { if (!confirm(ik.set ? 'ده هيلغي المفتاح القديم. تكمل؟' : 'تنشئ مفتاح رفع جديد؟')) return; try { const r = await api('/api/ingest-key', { method: 'POST', body: {} }); keyBox.textContent = ''; keyBox.append(h('p', { class: 'muted' }, 'المفتاح بيظهر مرة واحدة بس. انسخه وخزّنه في الـ vault، ماتبعتوش في شات:'), h('input', { readonly: true, value: r.key, dir: 'ltr', onfocus: (e) => e.target.select() })); } catch (e) { keyBox.textContent = e.message; } };
  const err = h('div', { class: 'err' });
  const name = h('input', { placeholder: 'الاسم (بيدخل بيه)', autocomplete: 'off' });
  const pw = h('input', { type: 'password', placeholder: '8 حروف على الأقل' });
  const role = h('select', {}, h('option', { value: 'viewer' }, 'مشاهد'), h('option', { value: 'admin' }, 'أدمن'));
  const add = async () => {
    try { await api('/api/users', { method: 'POST', body: { name: name.value, password: pw.value, role: role.value } }); render(); }
    catch (e) { err.textContent = e.message; }
  };
  const rows = users.map((u) => h('tr', {},
    h('td', { class: 'mean nm' }, u.photo ? h('img', { class: 'avatar sm', src: u.photo, alt: '', style: 'vertical-align:middle;margin-inline-end:8px' }) : null, u.name || u.email),
    h('td', { class: 'mean hide-sm' }, /@users\.local$/.test(u.email) ? '—' : u.email),
    h('td', { class: 'lg' }, h('select', { 'aria-label': 'اللغة', onchange: async (e) => { try { await api('/api/users/' + u.id, { method: 'PUT', body: { lang: e.target.value } }); toast('اتحفظت اللغة'); } catch (x) { alert(x.message); } } }, h('option', { value: 'ar', selected: u.lang !== 'en' }, 'عربي'), h('option', { value: 'en', selected: u.lang === 'en' }, 'English'))),
    h('td', { class: 'lg' }, u.role === 'admin'
      ? h('span', { class: 'badge soft' }, 'كل الأقسام + كل المشاريع')
      : h('div', { style: 'display:flex;flex-direction:column;gap:7px;align-items:center' },
          h('label', { style: 'display:inline-flex;align-items:center;gap:5px;font-size:var(--fs-tiny);white-space:nowrap;font-weight:700' },
            h('input', { type: 'checkbox', 'aria-label': 'المشاريع', checked: Number(u.projects) !== 0, onchange: async (e) => {
              try { await api('/api/users/' + u.id, { method: 'PUT', body: { projects: e.target.checked ? 1 : 0 } }); toast('اتحفظ'); } catch (x) { e.target.checked = !e.target.checked; alert(x.message); }
            } }), 'المشاريع'),
          h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px 10px;justify-content:center;max-width:340px' },
            SECTIONS.map(([k, en, ar]) => h('label', { style: 'display:inline-flex;align-items:center;gap:4px;font-size:var(--fs-tiny);white-space:nowrap' },
              h('input', { type: 'checkbox', 'aria-label': ar, checked: permsOf(u).includes(k), onchange: async (e) => {
                const cur = new Set(permsOf(u)); if (e.target.checked) cur.add(k); else cur.delete(k);
                try { await api('/api/users/' + u.id, { method: 'PUT', body: { perms: [...cur] } }); toast('اتحفظ'); } catch (x) { e.target.checked = !e.target.checked; alert(x.message); }
              } }), ar))))),
    h('td', { class: 'rl' }, h('span', { class: 'badge ' + (u.role === 'admin' ? 'warn' : 'soft') }, u.role === 'admin' ? 'أدمن' : 'مشاهد')),
    h('td', { class: 'act' }, h('div', { class: 'toolbar', style: 'margin:0;justify-content:center' },
      h('button', { class: 'btn sm', onclick: async () => { const n = prompt('الاسم الجديد', u.name || ''); if (n && n.trim() && n.trim() !== u.name) { try { await api('/api/users/' + u.id, { method: 'PUT', body: { name: n } }); render(); toast('اتحفظ'); } catch (e) { alert(e.message); } } } }, 'تغيير الاسم'),
      h('button', { class: 'btn sm', onclick: async () => { const p = prompt('باسورد جديد (8 حروف على الأقل)'); if (p) { try { await api('/api/users/' + u.id, { method: 'PUT', body: { password: p } }); alert('اتغير'); } catch (e) { alert(e.message); } } } }, 'تغيير الباسورد'),
      h('button', { class: 'btn sm', onclick: async () => { try { await api('/api/users/' + u.id, { method: 'PUT', body: { role: u.role === 'admin' ? 'viewer' : 'admin' } }); render(); toast('اتحفظ'); } catch (e) { alert(e.message); } } }, u.role === 'admin' ? 'خليه مشاهد' : 'خليه أدمن'),
      h('button', { class: 'btn sm danger', onclick: async () => { if (confirm('تمسح ' + (u.name || u.email) + '؟')) { try { await api('/api/users/' + u.id, { method: 'DELETE' }); render(); toast('اتحفظ'); } catch (e) { alert(e.message); } } } }, 'مسح')))));
  return h('div', {},
    h('div', { class: 'hero' }, h('h1', {}, 'المستخدمين')),
    h('div', { class: 'card' },
      h('div', { class: 'cardhead' }, h('h3', {}, 'مستخدم جديد')),
      h('div', { class: 'cardbody' },
        h('div', { class: 'form' },
          h('label', { class: 'field' }, 'الاسم', name),
          h('label', { class: 'field' }, 'الباسورد', pw),
          h('label', { class: 'field' }, 'الصلاحية', role),
          h('button', { class: 'btn primary', onclick: add }, 'إضافة')),
        err)),
    h('div', { class: 'card', style: 'margin-top:16px' },
      h('div', { class: 'cardhead' }, h('h3', {}, 'مفتاح رفع التفاصيل (للتحديث اليومي)')),
      h('div', { class: 'cardbody' }, h('p', { class: 'muted' }, ik.set ? 'فيه مفتاح شغال.' : 'مفيش مفتاح لسه.'), h('button', { class: 'btn', onclick: mkKey }, ik.set ? 'إنشاء مفتاح جديد' : 'إنشاء مفتاح'), keyBox)),
    h('div', { class: 'card', style: 'margin-top:16px' },
      h('div', { class: 'cardhead' }, h('h3', {}, 'المستخدمين')),
      h('div', { class: 'cardbody', style: 'padding:0' },
        h('table', { class: 'tbl users' },
          h('thead', {}, h('tr', {}, ['الاسم', 'الإيميل', 'اللغة', 'الأقسام', 'الصلاحية', 'إجراءات'].map((x) => h('th', {}, x)))),
          h('tbody', {}, rows)))));
}

(function () { let last = 0, tick = false; const mq = matchMedia('(max-width:640px)');
  addEventListener('scroll', () => { if (tick) return; tick = true; requestAnimationFrame(() => { tick = false; const y = scrollY, b = document.querySelector('.topbar'); if (b) { if (!mq.matches || y < 60) b.classList.remove('hide'); else if (y > last + 6) b.classList.add('hide'); else if (y < last - 6) b.classList.remove('hide'); } last = y; }); }, { passive: true }); })();
boot();

async function viewDb() {
  const t = await api('/api/db/tables');
  const out = h('div', { class: 'card dbout' });
  const inp = h('input', { placeholder: 'رقم العداد', inputmode: 'numeric', autocomplete: 'off' });
  const show = async () => { if (!inp.value.trim()) return; try { const r = await api('/api/meter-history?serial=' + encodeURIComponent(inp.value.trim()));
    out.replaceChildren(h('b', {}, 'عداد ' + r.serial + ' · الحالة الحالية: ' + (r.state ? (r.state.state === 'solved' ? 'تم الحل' : 'لم يُحل') : 'لا تعديل')),
      ...(r.edits.length ? r.edits.map((e) => h('div', {}, e.at + ' · ' + (e.actor || '') + ' · ' + e.action + ' · ' + (e.old || '—') + ' ← ' + (e.new || '—'))) : [h('div', {}, 'مفيش تعديلات مسجلة')]),
      h('div', {}, 'ردود الشحن: ' + r.recharges.length + ' · أحداث: ' + r.recharge_events.length),
      ...r.recharges.map((c) => h('div', {}, c.tx + ' · ' + c.amount + ' · ' + (c.recharged || 'ok') + (c.gone ? ' · اختفى' : ''))));
  } catch (e) { out.textContent = e.message; } };
  return h('div', { class: 'card dbview', dir: 'rtl', style: 'padding:16px' },
    h('h2', {}, 'قاعدة البيانات'),
    h('p', {}, 'كل تعديل (مين/إمتى/قبل/بعد) وكل ردود الشحن بتتخزن هنا. حجم القاعدة: ' + Math.round(t.size / 1024) + ' KB'),
    h('div', {}, t.tables.map((x) => h('div', { class: 'dbrow' }, x.name + ': ' + x.rows + ' صف'))),
    h('p', {}, h('a', { class: 'btn', href: '/api/db/xlsx', download: '' }, 'تنزيل Excel (كل الجداول)'), ' ',
      h('a', { class: 'btn', href: '/api/db/backup', download: '' }, 'نسخة SQLite')),
    h('h3', {}, 'تاريخ عداد'), h('div', {}, inp, ' ', h('button', { class: 'btn', onclick: show }, 'عرض')), out);
}

/* ---------- projects (side menu). Water = everything built so far; the others are empty until data is added ---------- */
const PROJECTS = [
  { key: 'water', name: 'Gardenia Water', erp: 'Gardenia Water Network FM', kind: 'water' },
  { key: 'station', name: 'Gardenia Station', erp: 'Gardenia Station FM', kind: 'electric' },
  { key: 'sherouk', name: 'West Sherouk City', erp: 'West Shorouk City', kind: 'electric' },
  { key: 'narges', name: 'Narges & Yasmin', erp: 'Narges and Yasmin', kind: 'electric' },
  { key: 'taj', name: 'Taj City', erp: 'Taj City FM', kind: 'electric' },
];
const KPI_TITLES = ['إجمالي الشحنات', 'إجمالي العدادات لهذه الشحنات', 'إجمالي العدادات التي بها مشاكل', 'إجمالي الشحنات لهذه العدادات'];
const projOpen = () => { try { return localStorage.getItem('xl-proj-open') !== '0'; } catch { return true; } };
function projNav() {
  const scan = state.tab === 'scan' || state.tab === 'charts' || state.tab === 'modem';
  const cur = scan ? '' : (state.project || 'water');
  const pick = (k) => { state.project = k; state.dates[k === 'all' ? 'water' : k] = ''; if (!['dash', 'meters', 'visits', 'history'].includes(state.tab) || (k === 'all' && !['dash', 'meters'].includes(state.tab))) state.tab = 'dash'; state.tabAnim = true; render(); };
  const item = (k, label, sub) => h('button', { class: 'pitem' + (cur === k ? ' on' : ''), type: 'button', 'aria-current': cur === k ? 'page' : null, onclick: () => pick(k) }, h('span', { class: 'pname' }, label), sub ? h('span', { class: 'psub' }, sub) : null);
  const open = projOpen();
  const head = h('button', { class: 'phead', type: 'button', 'aria-expanded': String(open), 'aria-controls': 'plist', onclick: (e) => {
    const b = e.currentTarget; const now = b.getAttribute('aria-expanded') === 'true'; b.setAttribute('aria-expanded', String(!now));
    const list = document.getElementById('plist'); if (list) list.hidden = now;
    try { localStorage.setItem('xl-proj-open', now ? '0' : '1'); } catch {}
  } }, h('span', {}, 'المشاريع'), h('i', { class: 'chev', 'aria-hidden': 'true' }, '▾'));
  const list = h('div', { class: 'plist', id: 'plist', hidden: !open },
    item('all', 'الإجمالي', 'كل المشاريع'),
    h('div', { class: 'psep' }),
    ...PROJECTS.map((p) => item(p.key, p.name, p.kind === 'water' ? 'مياه' : 'كهرباء')));
  // The scan is its own expandable section under PROJECTS (owner 2026-12-09: it belongs under Projects, like the
  // group that was here before). One section for the whole fleet, not one per project: the survey reads the
  // broker and its sheet carries no project column.
  const scanOpen = () => { try { return localStorage.getItem('xl-scan-open') !== '0'; } catch { return true; } };
  const so = scanOpen();
  const scanHead = h('button', { class: 'phead', type: 'button', 'aria-expanded': String(so), 'aria-controls': 'scanlist', onclick: (e) => {
    const b = e.currentTarget; const now = b.getAttribute('aria-expanded') === 'true'; b.setAttribute('aria-expanded', String(!now));
    const el = document.getElementById('scanlist'); if (el) el.hidden = now;
    try { localStorage.setItem('xl-scan-open', now ? '0' : '1'); } catch {}
  } }, h('span', {}, 'Modems'), h('i', { class: 'chev', 'aria-hidden': 'true' }, '▾'));
  const scanItem = (tab, label, sub) => h('button', { class: 'pitem' + (state.tab === tab ? ' on' : ''), type: 'button', 'aria-current': state.tab === tab ? 'page' : null, onclick: () => { state.tab = tab; state.tabAnim = true; render(); } },
    h('span', { class: 'pname' }, label), sub ? h('span', { class: 'psub' }, sub) : null);
  const scanList = h('div', { class: 'plist', id: 'scanlist', hidden: !so },
    [(state.me && state.me.role === 'admin') ? scanItem('scan', 'Survey', 'Read meters from the broker') : null,
      (state.me && state.me.role === 'admin') ? scanItem('charts', 'Charts', 'Modems and meters at a glance') : null].filter(Boolean));
  // The modem report is its own section, under the projects and under Modems, and only an account granted the 'modem'
  // section sees it (owner 2026-12-09: separate section, its own data, nothing of the projects or the survey touched).
  const modemOpen = () => { try { return localStorage.getItem('xl-modem-open') !== '0'; } catch { return true; } };
  const mo = modemOpen();
  const modemHead = h('button', { class: 'phead', type: 'button', 'aria-expanded': String(mo), 'aria-controls': 'modemlist', onclick: (e) => {
    const b = e.currentTarget; const now = b.getAttribute('aria-expanded') === 'true'; b.setAttribute('aria-expanded', String(!now));
    const el = document.getElementById('modemlist'); if (el) el.hidden = now;
    try { localStorage.setItem('xl-modem-open', now ? '0' : '1'); } catch {}
  } }, h('span', {}, 'Modem'), h('i', { class: 'chev', 'aria-hidden': 'true' }, '▾'));
  const modemList = h('div', { class: 'plist', id: 'modemlist', hidden: !mo }, scanItem('modem', 'Report', 'Meter details from the chat export'));
  const isAdmin = !!(state.me && state.me.role === 'admin');
  return h('aside', { class: 'projnav', 'aria-label': 'المشاريع' },
    ...(canProjects() ? [head, list, h('div', { class: 'psep' })] : []),
    ...(isAdmin ? [scanHead, scanList] : []),
    ...(canSection('modem') ? [h('div', { class: 'psep' }), modemHead, modemList] : []));
}
/* project upload card + serial display (kept: the projects screens use them) */
const NOZ_PROJ = new Set(['taj', 'sherouk']);
const serialDisp = (pk, s) => { const v = String(s == null ? '' : s).trim(); return NOZ_PROJ.has(pk) && /^\d+$/.test(v) ? v.replace(/^0+(?=\d)/, '') : v; };
const zeroFreeText = (pk, s) => { const v = String(s == null ? '' : s); return NOZ_PROJ.has(pk) ? v.replace(/(^|\D)0+(\d{7,})(?!\d)/g, '$1$2') : v; };
const upUI = {};
async function uploadCard(pk) {
  const L = (ar, en) => (window.xlLang.get() === 'en' ? en : ar);
  const st = upUI[pk] || (upUI[pk] = { problem: '', msg: '' });
  const d = await api('/api/proj-uploads?project=' + pk).catch((e) => ({ error: e.message, batches: [], counts: [], total: 0 }));
  const r = await api('/api/proj-upload-rows?project=' + pk + '&limit=200&problem=' + encodeURIComponent(st.problem)).catch(() => ({ rows: [], total: 0 }));
  const admin = !!(state.me && state.me.role === 'admin');
  const msg = h('div', { class: 'err', role: 'alert' }, st.msg || d.error || '');
  const fi = h('input', { type: 'file', accept: '.xlsx,.csv', hidden: true, 'aria-label': L('ملف العدادات والمشاكل', 'Meters and problems file') });
  const fname = h('span', { class: 'muted', style: 'font-size:var(--fs-small)' }, L('مفيش ملف مختار', 'No file chosen'));
  fi.addEventListener('change', () => { const f = fi.files && fi.files[0]; fname.textContent = f ? f.name : L('مفيش ملف مختار', 'No file chosen'); msg.textContent = ''; });
  const pick = h('button', { class: 'btn sm', type: 'button', onclick: () => fi.click() }, L('اختار ملف', 'Choose file'));
  const btn = h('button', { class: 'btn sm primary', type: 'button', onclick: async () => {
    const f = fi.files && fi.files[0];
    if (!f) { st.msg = L('اختار ملف الأول (.xlsx أو .csv)', 'Choose a file first (.xlsx or .csv)'); msg.textContent = st.msg; return; }
    btn.disabled = true; msg.textContent = '';
    try {
      const res = await fetch('/api/proj-upload?project=' + pk + '&filename=' + encodeURIComponent(f.name), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'error');
      st.problem = '';
      st.msg = L('اترفع ' + fmt(j.rows) + ' صف · ' + (j.problems || []).length + ' مشكلة مختلفة · ' + fmt(j.matched) + ' صف لقى عداد في المشروع (' + fmt(j.matched_meters) + ' عداد) · ' + fmt(j.unmatched) + ' صف مفيش له عداد هنا', 'Uploaded ' + fmt(j.rows) + ' rows · ' + (j.problems || []).length + ' problems · ' + fmt(j.matched) + ' rows matched a meter in this project (' + fmt(j.matched_meters) + ' meters) · ' + fmt(j.unmatched) + ' rows matched nothing here');
      toast(L('الملف اترفع', 'File uploaded')); await render();
    } catch (e) { st.msg = e.message || 'error'; msg.textContent = st.msg; btn.disabled = false; }
  } }, L('ارفع الملف', 'Upload'));
  const chip = (label, val, n) => h('button', { class: 'chip' + (st.problem === val ? ' on' : ''), type: 'button', onclick: () => { st.problem = val; render(); } }, h('span', {}, label), h('b', {}, fmt(n)));
  const chips = [chip(L('الكل', 'All'), '', d.total || 0)].concat((d.counts || []).map((c) => chip(c.problem || L('غير محدد', 'Unspecified'), c.problem, c.c)));
  const probCell = (x) => {
    const exact = String(x.problem || '');
    const label = String(x.problem_label || '') || exact || L('غير محدد', 'Unspecified');
    if (!exact || label === exact) return h('td', {}, label);
    return h('td', {}, h('div', {}, label), h('div', { class: 'muted', style: 'font-size:var(--fs-small)', dir: 'ltr', title: exact }, exact));
  };
  const rows = (r.rows || []).map((x) => h('tr', {}, h('td', { dir: 'ltr' }, serialDisp(pk, x.serial) || '—'), h('td', { dir: 'ltr' }, x.modem || '—'), probCell(x), h('td', {}, x.note || '')));
  const list = rows.length
    ? h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' }, h('thead', {}, h('tr', {}, [L('العداد', 'Meter serial'), L('المودم', 'Modem'), L('المشكلة', 'Problem'), L('ملاحظة', 'Note')].map((x) => h('th', {}, x)))), h('tbody', {}, rows)))
    : h('p', { class: 'notice' }, st.problem ? L('مفيش صفوف بالمشكلة دي.', 'No rows with this problem.') : L('لسه مفيش ملف مرفوع للمشروع ده. ارفع شيت الإكسل أو الـCSV فوق.', 'No file uploaded for this project yet. Upload the Excel or CSV sheet above.'));
  const batches = (d.batches || []).length
    ? h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' },
      h('thead', {}, h('tr', {}, [L('الملف', 'File'), L('الوقت (UTC)', 'Time (UTC)'), L('صفوف', 'Rows'), L('مشاكل', 'Problems'), L('على عداد', 'On a meter'), L('رفعه', 'Uploaded by'), ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, (d.batches || []).map((b) => h('tr', {}, h('td', { dir: 'ltr' }, b.filename || ''), h('td', { dir: 'ltr' }, String(b.at || '').slice(0, 16)), h('td', { class: 'num' }, fmt(b.rows)), h('td', { class: 'num' }, fmt(b.problems)), h('td', { class: 'num' }, b.matched == null ? '—' : fmt(b.matched) + ' / ' + fmt(b.rows)), h('td', {}, b.by_user || ''),
        h('td', {}, admin ? h('button', { class: 'btn sm', type: 'button', onclick: async () => {
          if (!confirm(L('تمسح الدفعة دي وكل صفوفها؟', 'Delete this upload and all its rows?'))) return;
          try { await api('/api/proj-upload-batch?id=' + b.id, { method: 'DELETE' }); toast(L('اتمسحت', 'Deleted')); await render(); } catch (e) { alert(e.message || 'error'); }
        } }, L('امسح', 'Delete')) : null))))))
    : null;
  return h('div', { class: 'card w-full' },
    h('div', { class: 'cardhead' }, h('h3', {}, L('عدادات ومشاكل مرفوعة', 'Uploaded meters and problems')), h('span', { class: 'meta' }, fmt(d.total || 0) + ' ' + L('صف', 'rows') + ' · ' + fmt(d.distinct || 0) + ' ' + L('رقم عداد', 'meters') + ' · ' + fmt((d.batches || []).length) + ' ' + L('دفعة', 'uploads'))),
    h('div', { class: 'cardbody' },
      h('div', { style: 'display:flex;gap:var(--s-2);flex-wrap:wrap;align-items:center' }, fi, pick, btn, fname),
      msg,
      h('div', { class: 'chips upchips' }, chips),
      (r.total || 0) > (r.rows || []).length ? h('p', { class: 'notice' }, L('بيتعرض أول ' + fmt((r.rows || []).length) + ' من ' + fmt(r.total) + ' صف — استخدم الفلتر تشوف الباقي.', 'Showing the first ' + fmt((r.rows || []).length) + ' of ' + fmt(r.total) + ' rows — use the filter to narrow it.')) : null,
      list,
      batches ? h('h4', { style: 'margin:var(--s-3) 0 var(--s-2)' }, L('الدفعات المرفوعة', 'Uploads')) : null,
      batches));
}
async function viewElecDash(pk, p) {
  const out = await viewElecDashBase(pk, p);
  // the day card sits in the same row as the status switcher, to its right, tops aligned (owner's placement, 2026-12-10)
  const day = await projDayCard(pk).catch(() => null);
  if (day && Array.isArray(out)) {
    const i = out.findIndex((x) => x && x.classList && x.classList.contains('seg') && x.getAttribute('role') === 'tablist');
    if (i < 0) out.push(day); else out.splice(i, 1, h('div', { class: 'dayrow' }, out[i], day));
  }
  try { return [...(Array.isArray(out) ? out : [out]), await uploadCard(pk)]; } catch { return out; }
}
async function viewElecDashBase(pk, p) {
  const d = await api('/api/proj-dashboard?project=' + pk + (pdate(pk) ? '&date=' + encodeURIComponent(pdate(pk)) : ''));
  setPdate(pk, d.date); (d.types || []).forEach((t) => { PLABEL[t.raw || t.key] = t.label; });
  const di = d.dates.indexOf(d.date); const go = (k) => { setPdate(pk, d.dates[k]); render(); };
  const hero = h('div', { class: 'hero' }, h('h1', {}, p.name), h('div', { class: 'sub' }, d.date ? ['تقرير يوم ', h('bdi', { dir: 'ltr' }, d.date)] : 'مشروع كهرباء'));
  const toolbar = d.dates.length ? h('div', { class: 'toolbar daynav' }, h('span', { class: 'lbl' }, 'تاريخ التقرير'), h('button', { class: 'btn sm', disabled: di <= 0, onclick: () => go(di - 1) }, 'السابق'),
    h('select', { 'aria-label': 'تاريخ التقرير', onchange: (e) => { setPdate(pk, e.target.value); render(); } }, d.dates.slice().reverse().map((x) => h('option', { value: x, selected: x === d.date }, x))),
    h('button', { class: 'btn sm', disabled: di >= d.dates.length - 1, onclick: () => go(di + 1) }, 'التالي')) : null;
  const dv = ['completed', 'pending'].includes(state.dview) ? state.dview : 'problems';
  const sw = h('div', { class: 'seg', role: 'tablist' }, [['completed', 'Success'], ['pending', 'In Progress'], ['problems', 'Failed']].map(([k, l]) => h('button', { class: 'btn' + (dv === k ? ' on' : ''), role: 'tab', 'aria-selected': String(dv === k), onclick: () => { state.dview = k; state.tabAnim = false; render(); } }, l)));
  const flow = await projFlow(pk); const chips = projChips();
  if (!d.dates.length) return [chips, hero, sw, h('p', { class: 'notice' }, 'لسه مفيش بيانات للمشروع ده. هتظهر هنا أول ما الـpuller يسحب.'), flow];
  if (dv === 'pending') {
    const pd = await api('/api/proj-pending?project=' + pk + '&date=' + encodeURIComponent(d.date)); hero.querySelector('h1').textContent = p.name + ' · عدادات جاري العمل عليها'; hero.querySelector('.sub').textContent = fmt(pd.meters) + ' عداد · ' + fmt(pd.shipments) + ' شحنة (من غير حالة مسجلة)';
    const pstc = await api('/api/proj-status-counter?project=' + pk + '&date=' + encodeURIComponent(d.date)).catch(() => null); const pcc = counterCard(pstc);
    return [chips, hero, toolbar, sw, pcc, flow, meterSearch(pk), h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'جاري العمل عليها'), dlNum('تنزيل', 'progress', 'meters')), h('div', { class: 'cardbody' }, pd.rows.length ? listTable(pd.rows, [{ h: 'العداد', v: (x) => serialDisp(pk, x.serial) || '—' }, { h: 'الوحدة', v: (x) => x.unit, cls: 'unitx' }, { h: 'رقم الشحنة', v: (x) => (x.ids || []).join(' '), node: (x) => h('div', { class: 'vstack' }, (x.ids || []).map((id) => h('div', {}, id))) }, { h: 'تاريخ الشحنة', v: (x) => (x.dates || []).map((d) => String(d).slice(0, 16)).join(' '), node: (x) => h('div', { class: 'vstack' }, (x.dates || []).map((d) => h('div', {}, String(d).slice(0, 16)))), num: true }, { h: 'الشحنات', v: (x) => x.shipments, node: (x) => h('div', { class: 'vstack' }, (x.ids || []).map(() => h('div', {}, '1'))) }]) /* owner request 2026-12-02: one RCH per line with its own date on the same line (ids/dates are index-aligned from the server), unit spread on one line, count 1 per line */ : h('p', { class: 'notice' }, 'فاضي.')))];
  }
  if (dv === 'completed') {
    const L = (await api('/api/proj-meters?project=' + pk)).list.filter((m) => m.resolved); const by = {}; L.forEach((m) => { by[m.solved_reason || 'غير محدد'] = (by[m.solved_reason || 'غير محدد'] || 0) + 1; });
    const tb = (cols, r) => h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' }, h('thead', {}, h('tr', {}, cols.map((x) => h('th', {}, x)))), h('tbody', {}, r)));
    hero.querySelector('h1').textContent = p.name + ' · العدادات المكتملة'; hero.querySelector('.sub').textContent = L.length + ' عداد اتحل';
    const pieC = L.length ? h('div', { class: 'card w-full t-pie', style: '--i:2' }, h('div', { class: 'cardhead' }, h('h3', {}, 'تحليل العدادات المكتملة · سبب الحل'), h('span', { class: 'meta' }, 'عدد العدادات')), h('div', { class: 'cardbody' }, chartPie({ rows: Object.entries(by).map(([k, v]) => ({ label: k, value: v })), config: { type: 'pie', width: 'full' } }).body.lastChild)) : null;
    return [chips, hero, toolbar, sw, L.length ? h('div', { class: 'grid' }, pieC, h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'حسب سبب الحل')), h('div', { class: 'cardbody' }, tb(['سبب الحل', 'العدادات'], Object.entries(by).map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', { class: 'num' }, dlNum(fmt(v), 'success', 'meters', k))))))),
      h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'العدادات اللي اتحلت'), dlNum('تنزيل', 'success', 'meters')), h('div', { class: 'cardbody' }, tb(['العداد', 'سبب المشكلة', 'سبب الحل', 'تاريخ الحل', 'بواسطة'], L.map((m) => h('tr', {}, h('td', { dir: 'ltr' }, serialDisp(pk, m.serial)), h('td', {}, m.reason || ''), h('td', {}, m.solved_reason || ''), h('td', { dir: 'ltr' }, (m.solved_at || m.updated || '').slice(0, 16)), h('td', {}, m.by_user || ''))))))) : h('p', { class: 'notice' }, 'فاضي لحد ما الفني يسجل عدادات اتحلت.'), flow, meterSearch(pk)];
  }
  const stc = await api('/api/proj-status-counter?project=' + pk + '&date=' + encodeURIComponent(d.date)).catch(() => null);
  const cards = d.charts.map((c, i) => chartCard(c, i)); const sc = summaryCard((d.charts.find((c) => c.meta) || {}).meta); if (sc) cards.splice(4, 0, sc); 
  return [chips, hero, toolbar, sw, h('div', { class: 'grid' }, cards), d.trend && d.trend.series.length ? trendCard(d.trend, d.charts.length) : null, flow, meterSearch(pk)];
}
async function viewProject() {
  const cur = state.project; const p = PROJECTS.find((x) => x.key === cur);
  if (cur !== 'all' && p && p.kind === 'electric') return viewElecDash(cur, p);
  let vals = [0, 0, 0, 0]; const rows = [];
  const pj = (await api('/api/projects').catch(() => ({ projects: {} }))).projects || {}; const pt = (k) => (pj[k] && pj[k].totals) || [0, 0, 0, 0]; let dayNote = '';
  if (cur !== 'all') { vals = pt(cur); if (pj[cur] && pj[cur].day) dayNote = pj[cur].day; }
  if (cur === 'all') {
    const d = await api('/api/dashboard' + (pdate('water') ? `?date=${encodeURIComponent(pdate('water'))}` : '')).catch(() => null);
    const w = d ? d.charts.slice(0, 4).map((c) => Number(c.value) || 0) : [0, 0, 0, 0];
    PROJECTS.forEach((x) => rows.push([x.name, ...(x.key === 'water' ? w : pt(x.key))]));
    vals = [0, 1, 2, 3].map((i) => rows.reduce((s, r) => s + (Number(r[i + 1]) || 0), 0));
  }
  const hero = h('div', { class: 'hero' }, h('h1', {}, cur === 'all' ? 'كل المشاريع' : p.name), h('div', { class: 'sub' }, cur === 'all' ? 'إجمالي المشاريع الخمسة' : (p.kind === 'electric' ? 'مشروع كهرباء' : 'مشروع مياه')));
  const KT = (cur !== 'all' && p && p.kind === 'electric') ? KPI_TITLES.map((t, i) => i === 2 ? 'عدادات المفروض نشتغل عليها (لم تُحل)' : i === 3 ? 'شحنات العدادات اللي نشتغل عليها' : t) : KPI_TITLES;
  // Total view: only Total charges + Total meter serials stay on top (owner request 2026-12-01); the per-project table below keeps all four numbers.
  const cards = KT.slice(0, 2).map((t, i) => chartCard({ title: t, value: vals[i], config: { type: 'kpi', width: 'quarter' } }, i));
  const note = cur === 'all' ? null : (dayNote ? h('p', { class: 'notice' }, 'آخر بيانات: ' + dayNote) : h('p', { class: 'notice' }, 'لسه مفيش بيانات للمشروع ده. هتظهر هنا أول ما تتضاف.'));
  const tbl = rows.length ? h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'حسب المشروع')), h('div', { class: 'cardbody' }, h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' }, h('thead', {}, h('tr', {}, ['المشروع', ...KPI_TITLES].map((x) => h('th', {}, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, h('td', { class: 'mean' }, r[0]), ...r.slice(1).map((v) => h('td', { class: 'num' }, fmt(v)))))))))) : null;
  const flow = (cur !== 'all' && p && p.kind === 'electric') ? await projFlow(cur) : null;
  let pies = [];
  if (cur === 'all') {
    const mk = (title, f, pm) => { const rs = rows.map((r) => ({ label: r[0], raw: '', value: f(r), meters: pm ? r[3] : r[2], shipments: pm ? r[4] : r[1] })); return { title, config: { type: 'pie', width: 'full' }, labels: rs.map((x) => x.label), values: rs.map((x) => x.value), rows: rs }; };
    pies = [chartCard(mk('توزيع الشحنات حسب المشروع', (r) => Number(r[1]) || 0), 4), chartCard(mk('العدادات اللي بها مشاكل حسب المشروع', (r) => Number(r[3]) || 0, true), 5)];
  }
  // Total view: the two top cards sit dead center (owner request 2026-12-01).
  return [hero, h('div', { class: 'grid' + (cur === 'all' ? ' ctr2' : '') }, ...cards, ...pies), tbl, note, flow, (cur === 'all' || flow) ? null : meterSearch(cur)];
}

async function projFlow(pk) {
  const RR = (await api('/api/proj-reasons')).reasons[pk]; const R = { problem: RR.problem.map((x) => x.label), solved: RR.solved.map((x) => x.label) }; const admin = state.me && state.me.role === 'admin'; 
  const err = h('div', { class: 'err', role: 'alert' }); const info = h('div', { class: 'pf-info' });
  const serial = h('input', { placeholder: 'رقم العداد', inputmode: 'numeric', dir: 'ltr', autocomplete: 'off', onkeydown: (e) => { if (e.key === 'Enter') look(); } });
  const stSel = h('select', { 'aria-label': 'الحالة', onchange: fillReasons }, h('option', { value: '' }, 'اختر الحالة'), h('option', { value: 'problem' }, 'لم يُحل'), h('option', { value: 'solved' }, 'تم الحل'));
  const reason = h('select', { 'aria-label': 'السبب' });
  function fillReasons() { reason.replaceChildren(h('option', { value: '' }, 'اختر السبب'), ...(R[stSel.value] || []).map((x) => h('option', { value: x }, x))); reason.disabled = !stSel.value; }
  fillReasons();
  const ms = meterSearch(pk, serial);
  const recBox = h('div', {}); const histBox = h('div', {});
  const hl = (e) => { const f = (v) => { try { const o = JSON.parse(v); return o ? (o.ship ? o.ship + ' · ' : '') + o.state + (o.reason ? ' · ' + o.reason : '') : '—'; } catch { return v || '—'; } }; return h('tr', {}, h('td', { dir: 'ltr' }, (e.at || '').slice(0, 16)), h('td', {}, e.actor || ''), h('td', { dir: 'ltr' }, (e.key || '').split(':')[1] || ''), h('td', {}, f(e.old)), h('td', {}, f(e.new))); };
  async function showRecords(sr) { if (!sr) { recBox.replaceChildren(); histBox.replaceChildren(); return; }
    const L = ((await api('/api/proj-meters?project=' + pk)).list || []).filter((m) => serialDisp(pk, m.serial) === serialDisp(pk, sr) || String(m.serial) === String(sr)); const HL = ((await api('/api/proj-history?project=' + pk)).list || []).filter((e) => (e.key || '').split(':')[1] === sr);
    const rows = L.map((m) => h('tr', {}, h('td', { dir: 'ltr' }, serialDisp(pk, m.serial)), h('td', {}, m.resolved ? 'تم الحل' : 'لم يُحل'), h('td', {}, m.resolved ? (m.solved_reason || '') : m.reason), h('td', { dir: 'ltr' }, (m.updated || '').slice(0, 16)), h('td', {}, m.by_user || '')));
    recBox.replaceChildren(h('h4', {}, 'حالة العداد المسجلة'), rows.length ? h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' }, h('thead', {}, h('tr', {}, ['العداد', 'الحالة', 'السبب', 'آخر تحديث', 'بواسطة'].map((x) => h('th', {}, x)))), h('tbody', {}, rows))) : h('p', { class: 'notice' }, 'مفيش حالة متسجلة للعداد ده.'));
    histBox.replaceChildren(h('h4', {}, 'السجل (مين / إمتى / قبل / بعد)'), HL.length ? h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' }, h('thead', {}, h('tr', {}, ['الوقت', 'مين', 'العداد', 'قبل', 'بعد'].map((x) => h('th', {}, x)))), h('tbody', {}, HL.map(hl)))) : h('p', { class: 'notice' }, 'مفيش سجل للعداد ده.')); }
  const shipBox = h('div', {});
  async function look() { err.textContent = ''; info.textContent = ''; shipBox.replaceChildren(); ms.go(); const sr = serial.value.trim(); await showRecords(sr).catch(() => {}); if (!sr) return; try { const r = await api('/api/proj-meter?project=' + pk + '&serial=' + encodeURIComponent(sr));
    if (!r.shipments.length) { err.textContent = 'العداد ده مش في آخر سحب للمشروع'; return; }
    const GR = { success: 'تم الحل', field: 'لم يُحل', progress: 'جاري العمل' }; const mg = r.state ? (r.state.resolved ? 'success' : 'field') : 'progress';
    info.textContent = 'عدد الشحنات: ' + r.shipments.length + ' · حالة العداد: ' + GR[mg];
    // like water: the meter has the state + the reason (problem type); a shipment only has solved / not solved
    const mCur = r.state ? { state: r.state.resolved ? 'solved' : 'problem', reason: r.state.resolved ? r.state.solved_reason : r.state.reason } : null;
    const mst = h('select', { 'aria-label': 'حالة العداد' }, h('option', { value: '', disabled: true, selected: !mCur }, 'اختر الحالة'), h('option', { value: 'solved', selected: !!mCur && mCur.state === 'solved' }, 'تم الحل'), h('option', { value: 'problem', selected: !!mCur && mCur.state === 'problem' }, 'لم يُحل'));
    const mrs = h('select', { 'aria-label': 'السبب' }); const mmsg = h('span', { class: 'ship-msg', role: 'status' });
    const mfill = (keep) => { mrs.replaceChildren(h('option', { value: '' }, 'اختر السبب'), ...(R[mst.value] || []).map((v) => h('option', { value: v, selected: v === keep }, v))); mrs.disabled = !mst.value; }; mfill(mCur ? mCur.reason : ''); mst.addEventListener('change', () => { mfill(''); mmsg.textContent = ''; });
    const mbtn = h('button', { class: 'btn sm primary', onclick: async () => { if (!mst.value) { mmsg.textContent = 'اختر الحالة'; return; } if (!mrs.value) { mmsg.textContent = 'اختر السبب'; return; } mbtn.disabled = true; try { await api('/api/proj-meter', { method: 'POST', body: { project: pk, serial: sr, state: mst.value, reason: mrs.value } }); toast('اتسجل'); await look(); } catch (e) { mmsg.textContent = e.message || 'حصل خطأ'; mbtn.disabled = false; } } }, 'حفظ');
    const mkRow = (x) => { const eff = x.st || (r.state ? { state: r.state.resolved ? 'solved' : 'problem' } : null);
      const ss = h('select', { 'aria-label': 'حالة الشحنة', style: 'max-width:150px' }, h('option', { value: '', disabled: true, selected: !eff }, 'اختر الحالة'), h('option', { value: 'problem', selected: !!eff && eff.state === 'problem' }, 'لم يُحل'), h('option', { value: 'solved', selected: !!eff && eff.state === 'solved' }, 'تم الحل'));
      const msg = h('span', { class: 'ship-msg', role: 'status' });
      const b = h('button', { class: 'btn sm primary', onclick: async () => { if (!ss.value) { msg.textContent = 'اختر الحالة'; return; } b.disabled = true; try { const rr = await api('/api/proj-shipment', { method: 'POST', body: { project: pk, serial: sr, id: x.id, state: ss.value } }); toast(rr.need_reason ? 'اتسجل. اختر سبب العداد واحفظه' : 'اتسجل'); await look(); } catch (e) { msg.textContent = e.message || 'حصل خطأ'; b.disabled = false; } } }, 'حفظ');
      return h('tr', {}, h('td', { dir: 'ltr', class: 'num', 'data-l': window.xlLang.tr('رقم الشحنة'), style: 'font-size:11px;word-break:break-all;min-width:150px' }, x.id), h('td', { class: 'num', 'data-l': window.xlLang.tr('القيمة') }, x.amount == null ? '' : fmt(x.amount)), h('td', { dir: 'ltr', 'data-l': window.xlLang.tr('الوقت'), style: 'white-space:nowrap' }, (x.tx || '').slice(0, 16)), h('td', { 'data-l': window.xlLang.tr('حالة الشحنة') }, ss), h('td', {}, b, ' ', msg)); };
    shipBox.replaceChildren(h('h4', {}, 'حالة العداد'), h('div', { class: 'toolbar', style: 'margin:0 0 var(--s-3);flex-wrap:wrap;gap:8px' }, mst, mrs, mbtn, mmsg), h('h4', {}, 'الشحنات'), h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist ship-edit ship-stack' }, h('thead', {}, h('tr', {}, ['رقم الشحنة', 'القيمة', 'الوقت', 'حالة الشحنة', ''].map((t) => h('th', {}, t)))), h('tbody', {}, r.shipments.map(mkRow))))); } catch (e) { err.textContent = e.message; } }
  const rowsOld = [].map((m) => h('tr', {}, h('td', { dir: 'ltr' }, m.serial), h('td', {}, m.resolved ? 'تم الحل' : 'لم يُحل'), h('td', {}, m.resolved ? (m.solved_reason || '') : m.reason), h('td', { dir: 'ltr' }, (m.updated || '').slice(0, 16)), h('td', {}, m.by_user || '')));
  const reasonAdmin = () => {
    if (!admin) return null; const e2 = h('div', { class: 'err', role: 'alert' });
    const call = async (path, body) => { e2.textContent = ''; try { await api(path, { method: 'POST', body }); await render(); } catch (e) { e2.textContent = e.message; } };
    const block = (kind, title) => { const nw = h('input', { placeholder: 'Reason name (English)', dir: 'ltr', lang: 'en' });
      return h('div', { class: 'pf-rs' }, h('b', {}, title), ...RR[kind].map((x) => h('div', { class: 'pf-r' }, h('span', { dir: 'ltr', lang: 'en' }, x.label), h('button', { class: 'btn sm', onclick: () => { const v = prompt('Reason name (English)', x.label); if (v && v.trim() && v.trim() !== x.label) call('/api/proj-reason-rename', { id: x.id, label: v.trim() }); } }, 'تعديل'), h('button', { class: 'btn sm ghost', onclick: () => { if (confirm('تخفي السبب ده من القايمة؟ العدادات اللي عليه بتفضل زي ما هي.')) call('/api/proj-reason-del', { id: x.id }); } }, 'إخفاء'))),
        h('div', { class: 'pf-r' }, nw, h('button', { class: 'btn sm primary', onclick: () => { if (nw.value.trim()) call('/api/proj-reason-add', { project: pk, kind, label: nw.value.trim() }); } }, 'إضافة'))); };
    return h('details', { class: 'pf-admin' }, h('summary', {}, 'إدارة الأسباب (للأدمن)'), block('problem', 'أسباب المشكلة (لم يُحل)'), block('solved', 'أسباب الحل (تم الحل)'), e2);
  };
  const bld = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'رقم المبنى (مثال: 1 أو 100)', dir: 'ltr', autocomplete: 'off', 'aria-label': 'رقم المبنى', onkeydown: (e) => { if (e.key === 'Enter') lookBuilding(); } });
  const bBox = h('div', {}); const bErr = h('div', { class: 'err', role: 'alert' });
  async function lookBuilding() { bErr.textContent = ''; bBox.replaceChildren(); const q = bld.value.trim(); if (!q) { bld.focus(); return; }
    try { const r = await api('/api/proj-building?project=' + pk + '&b=' + encodeURIComponent(q) + '&date=' + encodeURIComponent(pdate(pk)));
      const rows = r.meters.map((m) => h('tr', {}, h('td', { dir: 'ltr', class: 'num', 'data-l': window.xlLang.tr('العداد') }, serialDisp(pk, m.serial)), h('td', { dir: 'ltr', 'data-l': window.xlLang.tr('الوحدة') }, m.unit), h('td', { class: 'num', 'data-l': window.xlLang.tr('الشحنات') }, m.shipments), h('td', { 'data-l': 'State' }, ({ success: 'Success', field: 'Failed' }[m.group] || 'In Progress') + (m.reason ? ' · ' + m.reason : '')), h('td', {}, h('button', { class: 'btn sm', onclick: () => { serial.value = m.serial; look(); serial.scrollIntoView({ block: 'center', behavior: 'smooth' }); } }, 'فتح العداد'))));
      bBox.replaceChildren(h('h4', {}, 'المبنى ', h('bdi', { dir: 'ltr' }, r.building), ' · ' + r.meters.length + ' عداد · ' + r.shipments + ' شحنة'), h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini ship-stack' }, h('thead', {}, h('tr', {}, ['العداد', 'الوحدة', 'الشحنات', 'State', ''].map((x) => h('th', {}, x)))), h('tbody', {}, rows)))); } catch (e) { bErr.textContent = e.message || 'حصل خطأ'; } }
  return h('div', { class: 'card w-full pflow' }, h('div', { class: 'cardhead' }, h('h3', {}, 'دوّر على عداد أو مبنى')),
    h('div', { class: 'cardbody' }, h('div', { class: 'toolbar pf-find' }, h('span', { class: 'lbl' }, 'العداد'), serial, h('button', { class: 'btn primary', onclick: look }, 'عرض شحنات العداد')), h('div', { class: 'toolbar pf-find' }, h('span', { class: 'lbl' }, 'المبنى'), bld, h('button', { class: 'btn primary', onclick: lookBuilding }, 'عرض شحنات المبنى')), bErr, bBox, info, err, shipBox, ms, reasonAdmin(),
      recBox, histBox));
}

function meterSearch(pk, ext) {
  const out = h('div', { class: 'ms-out' }); const inp = ext || h('input', { placeholder: 'ابحث برقم العداد', inputmode: 'numeric', dir: 'ltr', autocomplete: 'off', 'aria-label': 'رقم العداد', onkeydown: (e) => { if (e.key === 'Enter') go(); } });
  const f = (v) => { try { const o = JSON.parse(v); return o ? (o.state === 'solved' || o.state === 'problem' ? (o.state === 'solved' ? 'تم الحل' : 'لم يُحل') : o.state || '') + (o.reason ? ' · ' + o.reason : '') + (o.problem_type ? ' · ' + o.problem_type : '') : '—'; } catch { return v || '—'; } };
  const tbl = (cols, rows) => h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' }, h('thead', {}, h('tr', {}, cols.map((x) => h('th', {}, x)))), h('tbody', {}, rows)));
  async function go() { const sr = inp.value.trim(); if (!sr) return; out.replaceChildren(h('p', { class: 'notice' }, 'بيدوّر...'));
    let r; try { r = await api('/api/meter-card?project=' + pk + '&serial=' + encodeURIComponent(sr)); } catch (e) { out.replaceChildren(h('p', { class: 'notice', role: 'alert' }, e.message)); return; }
    if (!r.found) { out.replaceChildren(h('p', { class: 'notice' }, 'مفيش بيانات للعداد ' + serialDisp(pk, r.serial) + ' في المشروع ده')); return; }
    const pb = r.problem; const rs = pb ? (pb.state === 'solved' ? 'تم الحل' + (pb.solved_reason ? ' · ' + pb.solved_reason : '') + (pb.reason ? ' (المشكلة: ' + pb.reason + ')' : '') : 'لم يُحل · ' + (pb.reason || '')) : 'مفيش مشكلة متسجلة';
    out.replaceChildren(h('div', { class: 'card ms-card' }, h('h3', { dir: 'ltr' }, 'عداد ' + serialDisp(pk, r.serial)),
      h('div', { class: 'ms-kv' }, h('b', {}, 'المكان: '), r.units.length ? r.units.join(' ، ') : '—'), h('div', { class: 'ms-kv' }, h('b', {}, 'المشكلة والحالة: '), rs),
      h('div', { class: 'ms-kv' }, h('b', {}, 'آخر سحب: '), r.day || '—'),
      h('h4', {}, 'الشحنات (' + r.shipments.length + ')'), r.shipments.length ? tbl(['الشحنة', 'القيمة', 'الوقت', 'رد الشحن'], r.shipments.map((x) => h('tr', {}, h('td', { dir: 'ltr' }, x.id), h('td', {}, x.amount == null ? '' : String(x.amount)), h('td', { dir: 'ltr' }, x.tx || ''), h('td', {}, x.recharged || (x.problem && x.problem !== 'N-A' ? x.problem : ''))))) : h('p', {}, 'مفيش شحنات في آخر سحب'),
      r.visits && r.visits.length ? [h('h4', {}, 'الزيارات'), tbl(['الحالة', 'التاريخ', 'ملاحظة', 'بواسطة'], r.visits.map((v) => h('tr', {}, h('td', {}, v.resolved ? 'تم الحل' : 'لم يُحل'), h('td', { dir: 'ltr' }, v.visited || ''), h('td', {}, v.reason || v.note || v.problem || ''), h('td', {}, v.by_user || ''))))] : null,
      r.solved.length ? [h('h4', {}, 'شحنات اختفت من السحب (اتحلت)'), tbl(['الشحنة', 'اتحلت (UTC)', 'رجعت'], r.solved.map((x) => h('tr', {}, h('td', { dir: 'ltr' }, x.id), h('td', { dir: 'ltr' }, x.solved_at || ''), h('td', { dir: 'ltr' }, x.reopened_at || ''))))] : null,
      h('h4', {}, 'السجل (مين / إمتى / قبل / بعد)'), r.history.length ? tbl(['الوقت', 'مين', 'قبل', 'بعد'], r.history.map((e) => h('tr', {}, h('td', { dir: 'ltr' }, (e.at || '').slice(0, 16)), h('td', {}, e.actor || ''), h('td', {}, f(e.old)), h('td', {}, f(e.new))))) : h('p', {}, 'مفيش تعديلات متسجلة'))); }
  if (state.pendingSearch) { inp.value = state.pendingSearch; state.pendingSearch = null; setTimeout(ext ? () => ext.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })) : go, 0); }
  if (ext) { out.go = go; return out; }
  return h('div', { class: 'card w-full meter-search' }, h('div', { class: 'cardbody' }, h('div', { class: 'pf-row' }, inp, h('button', { class: 'btn primary', onclick: go }, 'بحث برقم العداد')), out));
}

function projChips() { // project picker at the top of Problem Meters / Visits / History
  const cur = state.project === 'all' || !state.project ? 'water' : state.project;
  return h('div', { class: 'pchips', role: 'tablist', 'aria-label': 'المشروع' }, PROJECTS.map((p) => h('button', { class: 'btn sm' + (cur === p.key ? ' on' : ''), type: 'button', role: 'tab', 'aria-selected': String(cur === p.key), onclick: () => { state.project = p.key; state.date = ''; state.tabAnim = true; render(); } }, p.name)));
}
async function viewProjTab(kind, pk) {
  const p = PROJECTS.find((x) => x.key === pk); const tb = (cols, rows) => h('div', { class: 'tscroll' }, h('table', { class: 'tbl mini' }, h('thead', {}, h('tr', {}, cols.map((x) => h('th', {}, x)))), h('tbody', {}, rows)));
  const card = (title, body) => h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, title)), h('div', { class: 'cardbody' }, body));
  const f = (v) => { try { const o = JSON.parse(v); return o ? (o.state === 'solved' ? 'تم الحل' : o.state === 'problem' ? 'لم يُحل' : o.state || '') + (o.reason ? ' · ' + o.reason : '') : '—'; } catch { return v || '—'; } };
  const seeMeter = (serial) => h('a', { href: '#', dir: 'ltr', onclick: (e) => { e.preventDefault(); state.tab = 'dash'; state.tabAnim = true; state.pendingSearch = serial; render(); } }, serialDisp(pk, serial));
  if (kind === 'meters') { const L = (await api('/api/proj-meters?project=' + pk)).list.filter((m) => !m.resolved); const by = {}; L.forEach((m) => { by[m.reason] = (by[m.reason] || 0) + 1; });
    const sheet = (await problemSheetCard(pk)).card;
    return [h('div', { class: 'hero' }, h('h1', {}, 'عدادات المشاكل · ' + p.name), h('div', { class: 'sub' }, L.length + ' عداد لسه لم يُحل')),
      sheet,
      Object.keys(by).length ? card('حسب السبب', tb(['السبب', 'العدادات'], Object.entries(by).map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', { class: 'num' }, fmt(v)))))) : null,
      L.length ? card('العدادات', tb(['العداد', 'السبب', 'آخر تحديث', 'بواسطة'], L.map((m) => h('tr', {}, h('td', {}, seeMeter(m.serial)), h('td', {}, m.reason || '', m.reason_raw && m.reason_raw !== m.reason ? h('div', { class: 'muted', style: 'font-size:var(--fs-small)', dir: 'ltr', title: m.reason_raw }, m.reason_raw) : null), h('td', { dir: 'ltr' }, (m.updated || '').slice(0, 16)), h('td', {}, m.by_user || ''))))) : null]; }
  if (kind === 'visits') { const L = (await api('/api/proj-meters?project=' + pk)).list.filter((m) => m.resolved);
    return [h('div', { class: 'hero' }, h('h1', {}, 'زيارات الفنيين · ' + p.name), h('div', { class: 'sub' }, L.length + ' عداد اتحل')),
      L.length ? card('العدادات اللي اتحلت', tb(['العداد', 'سبب المشكلة', 'سبب الحل', 'تاريخ الحل', 'بواسطة'], L.map((m) => h('tr', {}, h('td', {}, seeMeter(m.serial)), h('td', {}, m.reason || ''), h('td', {}, m.solved_reason || ''), h('td', { dir: 'ltr' }, (m.solved_at || m.updated || '').slice(0, 16)), h('td', {}, m.by_user || ''))))) : card('العدادات اللي اتحلت', h('p', { class: 'notice' }, 'مفيش عدادات اتحلت لسه.'))]; }
  const H = (await api('/api/proj-history?project=' + pk)).list; const S = (await api('/api/proj-solved?project=' + pk)).list;
  return [h('div', { class: 'hero' }, h('h1', {}, 'السجل · ' + p.name), h('div', { class: 'sub' }, 'مين / إمتى / قبل / بعد')),
    card('تعديلات العدادات', H.length ? tb(['الوقت', 'مين', 'العداد', 'قبل', 'بعد'], H.map((e) => h('tr', {}, h('td', { dir: 'ltr' }, (e.at || '').slice(0, 16)), h('td', {}, e.actor || ''), h('td', { dir: 'ltr' }, (e.key || '').split(':')[1] || ''), h('td', {}, f(e.old)), h('td', {}, f(e.new))))) : h('p', { class: 'notice' }, 'مفيش تعديلات لسه.')),
    card('شحنات اختفت من السحب (اتحلت)', S.length ? tb(['الشحنة', 'العداد', 'اتحلت (UTC)', 'رجعت'], S.map((x) => h('tr', {}, h('td', { dir: 'ltr' }, x.id), h('td', { dir: 'ltr' }, x.serial || ''), h('td', { dir: 'ltr' }, x.solved_at || ''), h('td', { dir: 'ltr' }, x.reopened_at || '')))) : h('p', { class: 'notice' }, 'لسه مفيش.'))];
}

/* ---------- the survey: a list of modems in, one row per modem out ---------- */
/* One ordered queue, ten workers (the number is set here), every modem finished whole before the next one is
   taken, three whole attempts for a modem that will not come through and then it is left and the run goes on.
   The results appear as they arrive and the page is patched in place: nothing is rebuilt under the reader. */
const SCAN_LABEL = { online: 'OK', no_meters: 'Online, no meters', failed: 'Failed', offline: 'No reply', gateway_error: 'Bad reply', unknown_gw: 'Unknown modem', pending: 'Waiting', running: 'Running', stopped: 'Stopped' };
const scanLabel = (s) => SCAN_LABEL[s] || s;

/* Modem report: the meter-chat processor, moved over from its own Streamlit app as it was. Same inputs, same
   sheets, same three saved files; only the frame around it is the charts app, and the page sits behind its login. */
async function viewModem() {
  let st = {};
  try { st = await api('/api/modem'); } catch (e) { return h('div', { class: 'card w-full' }, h('div', { class: 'cardbody' }, h('p', { class: 'err' }, e.message))); }
  const b64Of = (f) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(f); });
  const hero = h('div', { class: 'hero' }, h('h1', {}, 'تقرير المودم'),
    h('div', { class: 'sub' }, 'ارفع تصدير الشات، وهيتجهز تقرير العدادات والتحديثات والنشر تلقائيًا. شيتا Update Daily Report و customer PUBLISH تراكميان وبيحتفظوا بالسجلات السابقة.'));
  const refLine = h('div', { class: 'meta', dir: 'auto' }, '');
  const refPaint = (s) => {
    const one = (x, n) => (x ? n + ': محفوظ · ' + fmt(Math.round(x.bytes / 1024)) + ' كيلو · ' + x.at + ' UTC' : n + ': مش مرفوع');
    refLine.textContent = [one(s.legacy, 'ملف legacy'), one(s.meter, 'ملف Meter.xlsx'), one(s.latest, 'آخر تقرير محفوظ')].join('   ·   ');
  };
  refPaint(st);
  const legacyIn = h('input', { type: 'file', accept: '.xlsx', class: 'inp' });
  const meterIn = h('input', { type: 'file', accept: '.xlsx', class: 'inp' });
  const uploadBtn = (kind, input, label) => h('button', { class: 'btn sm', onclick: async (ev) => {
    const f = input.files && input.files[0]; if (!f) { alert('اختار الملف الأول'); return; }
    const b = ev.currentTarget; b.disabled = true;
    try { await api('/api/modem/upload?kind=' + kind, { method: 'POST', body: { b64: await b64Of(f), name: f.name } }); st = await api('/api/modem'); refPaint(st); toast(label + ' اتحفظ'); }
    catch (x) { alert(x.message); } finally { b.disabled = false; }
  } }, 'ارفع');
  const refCard = h('div', { class: 'card w-full' },
    h('div', { class: 'cardhead' }, h('h3', {}, 'ملفات المرجع المحفوظة')),
    h('div', { class: 'cardbody' },
      h('p', { class: 'meta' }, 'ارفع ملفي المرجع أول مرة. التطبيق بيحتفظ بيهم للاستخدام في التشغيلات الجاية.'),
      refLine,
      h('div', { class: 'toolbar', style: 'justify-content:flex-start;flex-wrap:wrap' }, h('span', { class: 'lbl' }, 'ملف legacy'), legacyIn, uploadBtn('legacy', legacyIn, 'ملف legacy')),
      h('div', { class: 'toolbar', style: 'justify-content:flex-start;flex-wrap:wrap' }, h('span', { class: 'lbl' }, 'ملف Meter.xlsx'), meterIn, uploadBtn('meter', meterIn, 'ملف Meter.xlsx'))));
  const chatIn = h('input', { type: 'file', accept: '.txt,text/plain', class: 'inp' });
  const prevIn = h('input', { type: 'file', accept: '.xlsx', class: 'inp' });
  const useLatest = h('input', { type: 'checkbox', checked: !!st.latest, disabled: !st.latest, style: 'width:18px;height:18px;margin:0;flex:0 0 auto' });
  const chips = h('div', { class: 'chips' });
  const out = h('div', { class: 'meta', dir: 'auto' }, st.latest ? 'آخر تقرير محفوظ: ' + st.latest.at + ' UTC' : 'مفيش تقرير محفوظ بعد، أول تشغيل هيعمل تقرير جديد.');
  const dl = h('div', { class: 'toolbar', style: 'justify-content:flex-start;display:none' }, h('a', { class: 'btn primary sm', href: '/api/modem/download', download: '' }, 'تحميل ملف Excel'));
  prevIn.addEventListener('change', () => { const has = !!(prevIn.files && prevIn.files[0]); useLatest.disabled = !st.latest || has; if (has) useLatest.checked = false; });
  const runBtn = h('button', { class: 'btn primary', onclick: () => runNow() }, 'جهّز التقارير');
  async function runNow() {
    const f = chatIn.files && chatIn.files[0]; if (!f) { alert('ارفع تصدير الشات الأول'); return; }
    runBtn.disabled = true; out.textContent = 'بجهز الشيتات…';
    try {
      let use_previous = false; const p = prevIn.files && prevIn.files[0];
      if (p) { await api('/api/modem/upload?kind=previous', { method: 'POST', body: { b64: await b64Of(p), name: p.name } }); use_previous = true; }
      const r = await api('/api/modem/run', { method: 'POST', body: { chat: await f.text(), use_previous, use_latest: useLatest.checked } });
      let job = null;
      for (let i = 0; i < 450; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const s2 = await api('/api/modem/status'); job = s2.job;
        if (job && job.done) break;
        out.textContent = 'بجهز الشيتات… (' + i * 2 + ' ثانية)';
      }
      if (!job || !job.done) throw new Error('خد وقت أطول من المتوقع');
      if (!job.ok) throw new Error(job.error || 'فشل التشغيل');
      const s = job.summary || {};
      chips.replaceChildren(...[['صفوف العدادات', s.meters], ['إضافات اليوم', s.new], ['مطابقات ID', s.matched_ids]].map(([k, v]) => h('div', { class: 'chip' }, h('b', { class: 'num' }, v == null ? '—' : fmt(v)), h('span', {}, k))));
      out.textContent = 'التقارير جاهزة. موديمات legacy جديدة: ' + (s.legacy_models == null ? '—' : fmt(s.legacy_models)) + ' · صفوف legacy جديدة: ' + (s.legacy_rows == null ? '—' : fmt(s.legacy_rows)) + ' · ID بلا مطابقة: ' + (s.missing_ids == null ? '—' : fmt(s.missing_ids)) + (job.previous ? ' · اتحدّث فوق ' + job.previous : ' · تقرير جديد من الصفر');
      dl.style.display = ''; st = await api('/api/modem'); refPaint(st); toast('التقارير جاهزة');
    } catch (x) { out.textContent = 'ماقدرتش أجهز الملف: ' + x.message; }
    finally { runBtn.disabled = false; }
  }
  const runCard = h('div', { class: 'card w-full' },
    h('div', { class: 'cardhead' }, h('h3', {}, 'تشغيل شات جديد')),
    h('div', { class: 'cardbody' },
      h('div', { class: 'toolbar', style: 'justify-content:flex-start;flex-wrap:wrap' }, h('span', { class: 'lbl' }, 'تصدير الشات (.txt)'), chatIn),
      h('div', { class: 'toolbar', style: 'justify-content:flex-start;flex-wrap:wrap' }, h('span', { class: 'lbl' }, 'تقرير سابق (اختياري)'), prevIn),
      h('label', { style: 'display:flex;align-items:center;gap:8px;margin:10px 0;font-weight:600;cursor:pointer' }, useLatest, h('span', {}, 'استخدم آخر تقرير محفوظ للتحديث التراكمي')),
      h('div', { class: 'toolbar', style: 'justify-content:flex-start' }, runBtn, dl),
      chips, out,
      h('p', { class: 'meta' }, 'إذا عدّلت مودمًا في شيت Needs Review، ارفع نسخة التقرير المعدّلة في خانة التقرير السابق في التشغيل اللي بعده.')));
  return h('div', {}, hero, refCard, runCard);
}

/* Two filled pies for the last run: the modems read against the modem total, the meters against the meter total.
   Owner request 2026-12-09: filled pie, blue gradient slices, thin white separators, and every slice labelled on the
   chart itself with its name, its percentage and its count in brackets. The slices wait a beat and then sweep and
   gather into place, and the same happens again on every refresh. */
let pie2uid = 0;
function shadeHex(hex, k) {
  const n = parseInt(String(hex).slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k)));
  const r = f((n >> 16) & 255), g = f((n >> 8) & 255), b = f(n & 255);
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}
function twoPie(title, sub) {
  const id = 'pie2-' + (++pie2uid);
  const S = 260, CX = 130, CY = 130, R = 122;
  const s = svg('svg', { viewBox: `-42 -42 ${S + 84} ${S + 84}`, class: 'pie', role: 'img', style: 'width:100%;max-height:300px' });
  const defs = svg('defs'); s.append(defs);
  const gSlices = svg('g', { class: 'pie2slices' });
  const gLabels = svg('g', { class: 'pie2labels' });
  s.append(gSlices, gLabels);
  const stats = h('div', { class: 'cstats' });
  const card = h('div', { class: 'card w-full' },
    h('div', { class: 'cardhead' }, h('h3', {}, title), h('span', { class: 'meta' }, sub)),
    h('div', { class: 'cardbody' }, h('div', { class: 'piesplit' }, h('div', { class: 'piehold' }, s), stats)));
  const ease = (k) => 1 - Math.pow(1 - k, 3);
  let token = 0;
  // Owner request 2026-12-09 (second, explicit description): one piece at a time, a second and a half apart, in a
  // fixed order - the total first, then the first slice growing visibly from nothing to its share, then the second.
  // Each slice's own number lands with that slice. Plays on first open and only when the numbers change.
  const GAP = 1500, DUR = 700, BEAT = 120;
  // A slice drawn as a sector from a0 to a1. Past half a turn it is split into two arcs, so a nearly full circle
  // still draws and grows instead of collapsing on a degenerate arc.
  function sectorPath(a0, a1) {
    const sweep = a1 - a0;
    if (!(sweep > 0.0002)) return '';
    const pt = (a) => [CX + R * Math.cos(a), CY + R * Math.sin(a)];
    const [x0, y0] = pt(a0);
    if (sweep >= Math.PI * 2 - 0.0002) {
      return `M ${CX} ${(CY - R).toFixed(2)} A ${R} ${R} 0 1 1 ${CX} ${(CY + R).toFixed(2)} A ${R} ${R} 0 1 1 ${CX} ${(CY - R).toFixed(2)} Z`;
    }
    if (sweep <= Math.PI) {
      const [x1, y1] = pt(a1);
      return `M ${CX} ${CY} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${R} ${R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
    }
    const [xm, ym] = pt(a0 + sweep / 2), [x1, y1] = pt(a1);
    return `M ${CX} ${CY} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${R} ${R} 0 0 1 ${xm.toFixed(2)} ${ym.toFixed(2)} A ${R} ${R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
  }
  function animate(pieces, totalRow) {
    const my = ++token;
    const hide = (pc) => {
      if (pc.el) pc.el.setAttribute('d', '');
      if (pc.lab) pc.lab.style.opacity = '0';
      if (pc.row) { pc.row.style.opacity = '0'; pc.row.style.transform = 'translateY(8px)'; }
    };
    const land = () => {
      pieces.forEach((pc) => {
        if (pc.el) pc.el.setAttribute('d', sectorPath(pc.a0, pc.a1));
        if (pc.lab) pc.lab.style.opacity = '1';
        if (pc.row) { pc.row.style.opacity = '1'; pc.row.style.transform = 'none'; }
      });
      if (totalRow) { totalRow.style.opacity = '1'; totalRow.style.transform = 'none'; }
    };
    if (reduced) { land(); return; }
    pieces.forEach(hide);
    if (totalRow) { totalRow.style.opacity = '0'; totalRow.style.transform = 'translateY(8px)'; }
    const t0 = performance.now();
    const loop = () => {
      if (my !== token) return;
      const now = performance.now() - t0;
      // the total comes in first, on its own, before any slice
      if (totalRow) {
        const et = ease(Math.min(1, Math.max(0, (now - BEAT) / 420)));
        totalRow.style.opacity = et.toFixed(2);
        totalRow.style.transform = `translateY(${(8 * (1 - et)).toFixed(1)}px)`;
      }
      let done = true;
      pieces.forEach((pc, i) => {
        const t = now - (BEAT + GAP * (i + 1));
        if (t <= 0) { hide(pc); done = false; return; }
        const k = Math.min(1, t / DUR), e = ease(k);
        if (pc.el) pc.el.setAttribute('d', sectorPath(pc.a0, pc.a0 + (pc.a1 - pc.a0) * e));
        if (pc.lab) pc.lab.style.opacity = String(Math.max(0, (k - 0.3) / 0.7).toFixed(2));
        if (pc.row) {
          pc.row.style.opacity = String(Math.min(1, k * 1.5).toFixed(2));
          pc.row.style.transform = `translateY(${(8 * (1 - k)).toFixed(1)}px)`;
        }
        if (k < 1) done = false;
      });
      if (!done) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    // a background tab throttles animation frames: land on the final state anyway, so the pie is never left mid-way
    setTimeout(() => { if (my === token) land(); }, BEAT + GAP * pieces.length + DUR + 600);
  }
  let lastKey = null;
  function set(parts, caption) {
    const total = parts.reduce((a, p) => a + Number(p.value || 0), 0);
    // Owner decision 2026-12-09: gather only when the numbers actually changed, so a live run does not leave it
    // permanently mid-motion. Same numbers on a refresh: the chart is left exactly as it stands.
    const key = total + '|' + parts.map((p) => `${p.label}:${Number(p.value || 0)}`).join('|');
    if (key === lastKey) return;
    lastKey = key;
    defs.replaceChildren(); gSlices.replaceChildren(); gLabels.replaceChildren();
    if (!total) {
      gSlices.append(svg('circle', { cx: CX, cy: CY, r: R, fill: 'var(--c-btn-hover)', stroke: 'var(--c-line)', 'stroke-width': '1.5' }));
    }
    const pieces = [];
    let ang = -Math.PI / 2;
    parts.forEach((p, i) => {
      const frac = total ? Number(p.value || 0) / total : 0;
      if (frac <= 0) {
        // a part with nothing in it draws no slice, but its number still comes in on its own beat, in order
        pieces.push({ el: null, lab: null, mid: 0, a0: ang, a1: ang, label: p.label });
        return;
      }
      const a0 = ang, a1 = ang + frac * Math.PI * 2; ang = a1;
      const base = PALETTE[(i * 2) % PALETTE.length] || BLUE[i % BLUE.length];
      const gid = `${id}-${i}`;
      const grad = svg('linearGradient', { id: gid, x1: '10%', y1: '0%', x2: '90%', y2: '100%' });
      grad.append(svg('stop', { offset: '0', 'stop-color': shadeHex(base, 0.16) }), svg('stop', { offset: '1', 'stop-color': shadeHex(base, -0.22) }));
      defs.append(grad);
      const path = svg('path', { d: sectorPath(a0, a1), fill: `url(#${gid})`, stroke: '#fff', 'stroke-width': '1.4', 'stroke-linejoin': 'round' });
      path.append(Object.assign(svg('title'), { textContent: `${p.label}: ${fmt(p.value)} (${pct(frac)})` }));
      gSlices.append(path);
      const mid = (a0 + a1) / 2;
      let lab = null;
      // the label sits on the slice itself: the name, then the percentage and the count in brackets
      if (frac >= 0.1) {
        const rr = R * 0.63;
        const lx = CX + rr * Math.cos(mid), ly = CY + rr * Math.sin(mid);
        const lines = twoLines(String(p.label), 14);
        const t = svg('text', { x: lx.toFixed(1), y: (ly - lines.length * 6).toFixed(1), 'text-anchor': 'middle', 'font-size': '12', 'font-weight': '800', style: 'fill:#fff' });
        lines.forEach((ln, k) => t.append(Object.assign(svg('tspan', { x: lx.toFixed(1), dy: k ? 15 : 0 }), { textContent: ln })));
        t.append(Object.assign(svg('tspan', { x: lx.toFixed(1), dy: 16, 'font-size': '11.5', 'font-weight': '700', style: 'fill:#dbe9fb' }), { textContent: `${pct(frac)} (${fmt(p.value)})` }));
        gLabels.append(t); lab = t;
      }
      pieces.push({ el: path, lab, mid, a0, a1, label: p.label });
    });
    const totalRow = h('div', { class: 'cstat total' }, h('span', { class: 'k' }, 'Total'), h('span', { class: 'v' }, h('b', {}, fmt(total)), h('s', {}, '100.0%')));
    const partRows = parts.map((p, i) => {
      const frac = total ? Number(p.value || 0) / total : 0;
      const col = PALETTE[(i * 2) % PALETTE.length] || BLUE[0];
      return h('div', { class: 'cstat' },
        h('span', { class: 'k' }, h('i', { style: `background:${col}` }), p.label),
        h('span', { class: 'v' }, h('b', {}, fmt(p.value)), h('s', {}, pct(frac))));
    });
    stats.replaceChildren(totalRow, ...partRows);
    // each slice's own number comes in together with that slice
    pieces.forEach((pc) => { const i = parts.findIndex((p) => p.label === pc.label); pc.row = i >= 0 ? partRows[i] : null; });
    animate(pieces, totalRow);
  }
  return { card, set };
}
async function viewCharts() {
  const hero = h('div', { class: 'hero' }, h('h1', {}, 'Charts'),
    h('div', { class: 'sub' }, 'The last run at a glance: the modems against the modem total, the meters against the meter total'));
  const when = h('div', { class: 'meta', dir: 'auto', style: 'text-align:center;margin-bottom:12px' }, 'Loading...');
  const modems = twoPie('Modems', 'online / offline');
  const meters = twoPie('Meters', 'answered / not answered');
  const note = h('p', { class: 'notice', style: 'display:none' }, '');
  const apply = (st) => {
    const mt = Number(st.total) || 0, mo = Number(st.ok) || 0;
    const et = Number(st.meters_total) || 0, eo = Number(st.meters_ok) || 0;
    modems.set([{ label: 'Online', value: mo, color: PALETTE[1] }, { label: 'Offline', value: Math.max(0, mt - mo), color: PALETTE[0] }], 'modems');
    meters.set([{ label: 'Answered', value: eo, color: PALETTE[1] }, { label: 'Not answered', value: Math.max(0, et - eo), color: PALETTE[0] }], 'meters');
    const run = st.run_id ? ('Run ' + st.run_id) : 'No run yet';
    const state1 = st.error ? ' · error: ' + st.error : (st.finished ? ' · finished' : ' · running now');
    when.textContent = run + state1 + (st.started_at ? ' · started ' + String(st.started_at).replace('T', ' ').slice(0, 16) + ' UTC' : '');
    const empty = !(st.total || st.meters_total);
    note.textContent = empty ? 'No run numbers yet: start a run on the Survey page and these two pies fill from it.' : '';
    note.style.display = empty ? '' : 'none';
  };
  let first;
  try { first = await api('/api/scan/state?lean=1'); } catch (e) { return [hero, h('p', { class: 'err' }, e.message)]; }
  apply(first.state || {});
  const poll = async () => {
    let j; try { j = await api('/api/scan/state?lean=1'); } catch { return; }
    apply(j.state || {});
    xlAuto(poll, j.running ? 2000 : 15000);
  };
  xlAuto(poll, 3000);
  return [hero, when, h('div', { class: 'grid' }, modems.card, meters.card), note];
}
// Owner placement 2026-12-10: this card belongs inside each electricity project's page, full width, directly under
// the status switcher (Success / In Progress / Failed) and above the KPI grid. It reads the day the page is showing,
// from the same read-only /api/proj-status-counter route the page already uses, so the two can never disagree.
async function projDayCard(pk) {
  const L = (ar, en) => (window.xlLang.get() === 'en' ? en : ar);
  const when = h('div', { class: 'meta', dir: 'auto', style: 'text-align:center;margin:12px 0' }, L('بيقرأ...', 'Loading...'));
  const meters = twoPie(L('العدادات', 'Meters'), L('نجاح / فشل / بدون حالة', 'success / failed / no status'));
  // Owner wording 2026-12-10: this count is called Recharge, not Shipments. Same rows, same source, same number.
  const ships = twoPie(L('إعادة الشحن', 'Recharge'), L('نجاح / فشل / بدون حالة', 'success / failed / no status'));
  // inside each card the numbers stay beside the donut, so the pie gets the narrower hold of a half-width card
  [meters, ships].forEach((p) => {
    p.card.classList.remove('w-full'); p.card.classList.add('w-half');
    const sp = p.card.querySelector('.piesplit'); const ph = sp && sp.querySelector('.piehold'); const cs = sp && sp.querySelector('.cstats');
    if (ph) { ph.style.flex = '0 0 200px'; ph.style.maxWidth = '200px'; }
    if (cs) { cs.style.flex = '1 1 235px'; cs.style.minWidth = '235px'; }
  });
  let curDay = '';
  // A row that carries a scope is a download: the sheet holds one row per recharge behind that number.
  function tagRows(card, unit, scopeFor) {
    const cs = card.querySelector('.cstats'); if (!cs) return;
    [...cs.children].filter((r) => r.classList.contains('cstat')).forEach((r, i) => {
      const sc = scopeFor(r, i); if (!sc) return;
      r.dataset.scope = sc; r.dataset.unit = unit; r.style.cursor = 'pointer'; r.title = L('نزّل شيت الشحنات ورا الرقم ده', 'Download the recharges behind this number');
    });
  }
  function wireDownload(card) {
    card.addEventListener('click', (ev) => {
      const r = ev.target.closest && ev.target.closest('.cstat'); if (!r || !r.dataset.scope) return;
      const a = document.createElement('a');
      a.href = '/api/proj-day-sheet?project=' + encodeURIComponent(pk) + '&date=' + encodeURIComponent(curDay) + '&scope=' + encodeURIComponent(r.dataset.scope) + '&unit=' + encodeURIComponent(r.dataset.unit || 'recharges');
      a.download = ''; document.body.append(a); a.click(); a.remove();
    });
  }
  wireDownload(meters.card); wireDownload(ships.card);
  async function load() {
    let j; try { j = await api('/api/proj-status-counter?project=' + pk + (pdate(pk) ? '&date=' + encodeURIComponent(pdate(pk)) : '')); } catch (e) { when.textContent = e.message || 'error'; return; }
    const G = j.groups || {}; const n = (g, f) => Number(((G[g] || {})[f]) || 0);
    // One request returns success, failed and no status together, so every slice of a pie is read at the same moment and
    // the three of them are the total on screen. Owner order 2026-12-10: Success, Failed, No status.
    const slices = (f) => [{ label: L('تم الحل', 'Success'), value: n('success', f) }, { label: L('لم يُحل', 'Failed'), value: n('field', f) }, { label: L('بدون حالة', 'No status'), value: n('progress', f) }];
    meters.set(slices('meters'), 'meters');
    ships.set(slices('shipments'), 'shipments');
    // Owner request 2026-12-10: two extra rows in the Recharge list, both read from this same response.
    // Remaining = failed + no status recharges; Total meters = the failed + no-status meters we are still on.
    // Plain rows in the same list, not slices: the donut stays three slices.
    const cs = ships.card.querySelector('.cstats');
    const totS = n('success', 'shipments') + n('field', 'shipments') + n('progress', 'shipments');
    const mkRow = (k, label, val) => {
      let r = cs.querySelector('[data-row="' + k + '"]');
      if (!r) r = h('div', { class: 'cstat', 'data-row': k }, h('span', { class: 'k' }, label), h('span', { class: 'v' }, h('b', {}, ''), h('s', {}, '')));
      r.querySelector('b').textContent = fmt(val); r.querySelector('s').textContent = pct(totS ? val / totS : 0); return r;
    };
    if (cs) {
      const remRow = mkRow('remaining', L('المتبقية', 'Remaining'), n('field', 'shipments') + n('progress', 'shipments'));
      const tmRow = mkRow('total-meters', L('إجمالي العدادات المتبقية', 'Total meters remaining'), n('field', 'meters') + n('progress', 'meters'));
      cs.append(remRow, tmRow); // owner order 2026-12-10: Remaining then Total meters remaining, both at the bottom after No status
      // Owner request 2026-12-10: how many different meters are behind the day's recharges, as its own figure in this card.
      let mline = cs.querySelector('[data-mline]');
      if (!mline) mline = h('div', { class: 'meta', 'data-mline': '1', style: 'margin-top:10px;text-align:center;line-height:1.5' }, '');
      mline.textContent = L('عدادات مميزة ورا شحنات اليوم: ', 'Distinct meters behind the recharges: ') + fmt(n('success', 'meters') + n('field', 'meters') + n('progress', 'meters'));
      cs.append(mline); // stays the last line of the list
    }
    curDay = String(j.date || '');
    // every number row on both cards is clickable and downloads the recharges behind it. The three pie rows keep
    // their own order; the two list rows at the bottom are both "still to do", so they share the remaining set.
    const ps1 = ['total', 'success', 'field', 'progress'];
    tagRows(meters.card, 'meters', (r, i) => ps1[i] || '');
    const ps2 = ['total', 'success', 'field', 'progress'];
    tagRows(ships.card, 'recharges', (r) => (r.dataset.row ? 'remaining' : (ps2.shift() || '')));
    const at = String(j.last_tx || '');
    when.textContent = (j.date || '') + (at ? ' · ' + L('آخر عملية شحن ', 'last recharge ') + at.slice(11, 16) : '');
    if (at) when.title = at;
  }
  load();
  return h('div', { class: 'daycard', 'data-daycard': pk }, when, h('div', { class: 'grid' }, meters.card, ships.card));
}
async function viewScan() {
  const hero = h('div', { class: 'hero' }, h('h1', {}, 'Survey'),
    h('div', { class: 'sub' }, 'Modems by number or by sheet: each modem is read on its own, in order, with three attempts at most'));
  let mode = 'numbers', picked = [], timerOn = false;
  const seen = new Map();

  const numIn = h('textarea', { class: 'inp', dir: 'ltr', rows: '3', placeholder: '1,2,5-9', style: 'width:100%;min-height:70px' });
  const sufIn = h('input', { class: 'inp', dir: 'ltr', value: '4GR4', style: 'max-width:110px' });
  const wrkIn = h('input', { class: 'inp', type: 'number', min: '1', max: '30', value: '10', style: 'max-width:90px' });
  const attIn = h('input', { class: 'inp', type: 'number', min: '1', max: '50', value: '10', style: 'max-width:90px', title: 'How many attempts the Retry button makes for each modem or meter' });
  const fileIn = h('input', { type: 'file', accept: '.xlsx,.xlsm,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,text/csv,text/plain', class: 'inp' });
  const pickInfo = h('div', { class: 'meta', dir: 'auto' }, 'The sheet must carry modem numbers in the form XL00001_4GR4');
  const numBox = h('div', {}, h('div', { class: 'toolbar', style: 'justify-content:flex-start' }, h('span', { class: 'lbl' }, 'Numbers'), numIn),
    h('div', { class: 'toolbar', style: 'justify-content:flex-start' }, h('span', { class: 'lbl' }, 'Suffix'), sufIn));
  const fileBox = h('div', { style: 'display:none' }, fileIn, pickInfo);
  const mNum = h('button', { class: 'btn sm on', onclick: () => setMode('numbers') }, 'Numbers and ranges');
  const mSheet = h('button', { class: 'btn sm', onclick: () => setMode('sheet') }, 'Modem sheet');
  function setMode(k) {
    mode = k;
    mNum.classList.toggle('on', k === 'numbers'); mSheet.classList.toggle('on', k === 'sheet');
    numBox.style.display = k === 'numbers' ? '' : 'none'; fileBox.style.display = k === 'sheet' ? '' : 'none';
  }

  const chips = h('div', { class: 'chips' });
  // one bar for the whole run, next to the meters counters: how far the run has got, the success rate, and the
  // failed count in red (added 2026-12-09)
  const pfill = h('div', { class: 'pfill' });
  const ppct = h('div', { class: 'pct' }, '0%');
  const plbl = h('div', { class: 'lbl' }, '');
  const pok = h('div', { class: 'ok' }, '');
  const pbad = h('div', { class: 'bad' }, '');
  const prog = h('div', { class: 'prog' }, ppct, h('div', { class: 'track' }, pfill), plbl, pok, pbad);
  const flight = h('div', { class: 'meta', dir: 'auto' }, '');
  // the meters that did not answer, one row per meter: modem, meter, answered or not, and the modem's own reason
  // (was a run-on line; a table he can read and scroll, added 2026-12-09)
  const mhead = h('div', { class: 'meta', dir: 'auto' }, '');
  const mtbody = h('tbody', {});
  const mtable = h('div', { class: 'tscroll mscroll' }, h('table', { class: 'tbl hist' },
    h('thead', {}, h('tr', {}, ['Modem', 'Meter', 'Answered', 'Reason'].map((t) => h('th', {}, t)))),
    mtbody));
  const mreasons = h('div', { class: 'mblock', style: 'display:none' }, mhead, mtable);
  let mSig = '';
  const tbody = h('tbody', {});
  const tbl = h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' },
    h('thead', {}, h('tr', {}, ['#', 'Modem', 'Status', 'Attempts', 'Meters answered', 'Seconds', 'Details'].map((t) => h('th', {}, t)))),
    tbody));
  const empty = h('p', { class: 'notice' }, 'No run yet. Type numbers or pick a sheet, then press Start.');
  const dlNA = h('a', { class: 'btn sm', href: '/api/scan/noanswer.xlsx', download: '', title: 'Excel: the meters that did not answer and the modems that are offline' }, 'Excel: not answered + offline');
  const dlX = h('a', { class: 'btn sm', href: '/api/scan/export?format=xlsx', download: '' }, 'Modems sheet (Excel)');
  const dlM = h('a', { class: 'btn sm', href: '/api/scan/export?file=meters&format=xlsx', download: '' }, 'Meters sheet (Excel)');
  const dlC = h('a', { class: 'btn sm', href: '/api/scan/export?format=csv', download: '' }, 'CSV');

  const locInfo = h('div', { class: 'meta', dir: 'auto' }, 'Loading...');
  const locIn = h('input', { type: 'file', accept: '.xlsx,.xlsm,.csv,.txt', class: 'inp', id: 'loc-file' });
  const locBtn = h('button', { class: 'btn sm', onclick: () => locUpload() }, 'Upload');
  const locCard = h('div', { class: 'card', style: 'margin-top:14px;padding:14px' },
    h('h3', { style: 'margin:0 0 6px' }, 'Meter locations'),
    h('div', { class: 'meta', dir: 'auto' }, 'A sheet with the columns Meters No, Building and Customers Name. The Meters sheet export gets a Building column from it.'),
    h('div', { class: 'toolbar', style: 'justify-content:flex-start' }, locIn, locBtn), locInfo);
  const locShow = (r) => {
    if (!r || !r.stored) { locInfo.textContent = 'No sheet stored yet'; return; }
    const m = r.meta, c = r.coverage;
    locInfo.textContent = 'Stored: ' + m.name + ' · ' + fmt(m.meters) + ' meters · uploaded ' + String(m.uploaded_at).replace('T', ' ').slice(0, 16) + ' UTC' + (m.duplicates ? ' · ' + fmt(m.duplicates) + ' duplicate meter rows ignored' : '') +
      (c && c.meters ? ' · in the last run (' + fmt(c.meters) + ' meter rows): Building ' + fmt(c.building) + ', Building #N/A ' + fmt(c.building_na) + ', customer name ' + fmt(c.customer) + ', Not listed ' + fmt(c.not_in_sheet + c.no_value) : '');
  };
  async function locLoad() { try { locShow(await api('/api/scan/locations')); } catch (e) { locInfo.textContent = 'Could not read the stored sheet'; } }
  async function locUpload() {
    const f = locIn.files && locIn.files[0]; if (!f) { alert('Choose the sheet first'); return; }
    locBtn.disabled = true; locInfo.textContent = 'Uploading...';
    try {
      const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(f); });
      const r = await api('/api/scan/locations', { method: 'POST', body: { b64, name: f.name } });
      locShow({ stored: true, meta: r.meta, coverage: r.coverage }); toast('Meter locations stored');
    } catch (e) { alert(e.message); locLoad(); } finally { locBtn.disabled = false; }
  }
  locLoad();
  const startBtn = h('button', { class: 'btn primary', onclick: () => start() }, 'Start');
  const stopBtn = h('button', { class: 'btn ghost', onclick: () => stop() }, 'Stop');
  // Owner request 2026-12-09: the two reply waits belong to the Retry flow only. A normal Start run keeps the standard
  // settings and shows nothing new; pressing Retry opens this box with the modem seconds and the meter seconds, and he
  // sets them before the pass starts.
  const retryMtIn = h('input', { class: 'inp', type: 'number', min: '5', max: '30', step: '1', value: '30', style: 'max-width:90px', title: 'How long one modem gets to answer during the retry: at most 30 seconds' });
  const retryMtrIn = h('input', { class: 'inp', type: 'number', min: '10', max: '60', step: '1', value: '60', style: 'max-width:90px', title: 'How long one meter gets to answer during the retry: at most 60 seconds' });
  const retryBox = h('div', { class: 'toolbar', style: 'justify-content:flex-start;display:none' },
    h('span', { class: 'lbl' }, 'Modem seconds'), retryMtIn,
    h('span', { class: 'lbl' }, 'Meter seconds'), retryMtrIn,
    h('button', { class: 'btn primary', onclick: () => retry() }, 'Start retry'),
    h('button', { class: 'btn ghost', onclick: () => { retryBox.style.display = 'none'; } }, 'Cancel'));
  const retryBtn = h('button', { class: 'btn', onclick: () => {
    const n = Math.floor(Number(attIn.value));
    if (!(n >= 1 && n <= 50)) { alert('Type how many attempts, from 1 to 50'); return; }
    retryBox.style.display = 'flex'; retryMtIn.focus();
  }, title: 'After the run has finished: partial modems, then offline modems, then meters that timed out, then meters that returned an error' }, 'Retry');

  function paint(st, running) {
    chips.replaceChildren(...[
      ['Total', st ? st.total : 0], ['Done', st ? st.done : 0], ['OK', st ? st.ok : 0],
      ['Failed', st ? st.failed : 0], ['Seconds', st ? Math.round(st.elapsed || 0) : 0], ['Workers', st ? st.workers : Number(wrkIn.value) || 10],
      ...(st && st.phase ? [['Phase', st.phase + '/' + (st.phases || 1)]] : []),
      ...(st ? [['Meters', st.meters_total || 0], ['Meters answered', st.meters_ok || 0], ['Meters not answered', st.meters_failed || 0]] : []),
    ].map(([k, v]) => {
      // these tiles download their own rows as an Excel sheet, same columns as the full export
      const dl = { 'Total': '', 'Done': '?subset=done', 'OK': '?subset=ok', 'Failed': '?subset=failed', 'Meters': '?file=meters&subset=total', 'Meters answered': '?file=meters&subset=answered', 'Meters not answered': '?file=meters&subset=not_answered' }[k];
      const href = dl === undefined ? null : (k === 'Total' ? '/api/scan/export?subset=total&format=xlsx' : '/api/scan/export' + dl + '&format=xlsx');
      const kids = [h('b', { class: 'num' + (k === 'Failed' || k === 'Meters not answered' ? ' bad' : '') }, typeof v === 'number' ? fmt(v) : String(v)), h('span', {}, k)];
      return href && st ? h('a', { class: 'chip', href, download: '', title: 'Download these rows as Excel', style: 'cursor:pointer;text-decoration:none;color:inherit' }, ...kids) : h('div', { class: 'chip' }, ...kids);
    }));
    // the whole run in one bar: the four retry steps while the pass is going, the list of modems otherwise
    const pr = (st && st.progress) || null;
    const pctv = pr && pr.total ? Math.min(100, Math.round((100 * pr.done) / pr.total)) : 0;
    pfill.style.width = pctv + '%';
    ppct.textContent = pctv + '%';
    prog.classList.toggle('live', !!running);
    plbl.textContent = pr
      ? ((pr.scope === 'retry' ? 'Retry' : 'Run') + (pr.total ? ' · ' + fmt(pr.done) + ' of ' + fmt(pr.total) + ' · ' + (pr.scope === 'retry' ? 'step ' : 'phase ') + (pr.step_index || 0) + ' of ' + (pr.steps || 1) : ' · nothing to do'))
      : '';
    pok.textContent = st && st.meters_total ? 'Success ' + ((100 * (st.meters_ok || 0)) / st.meters_total).toFixed(1) + '%' : '';
    pbad.textContent = st ? 'Failed ' + fmt(st.failed || 0) + ' · meters not answered ' + fmt(st.meters_failed || 0) : '';
    // the meters that did not answer, grouped by the reason the modem gave, the way the modem failures are listed
    const mrs = (st && st.meter_reasons) ? Object.entries(st.meter_reasons).sort((x, y) => y[1] - x[1]) : [];
    // the meters that did not answer, one row per meter, in the order of the run
    const bad = (st && st.not_answered) || [];
    const sig = bad.length + '|' + (bad.length ? bad[bad.length - 1].join(',') : '');
    mreasons.style.display = bad.length ? '' : 'none';
    mhead.textContent = bad.length ? ('Meters not answered: ' + fmt(bad.length) + (mrs.length ? ' · ' + mrs.map(([k, v]) => k + ' × ' + fmt(v)).join(' · ') : '')) : '';
    if (sig !== mSig) {
      mSig = sig;
      mtbody.replaceChildren(...bad.map(([gw, meter, why]) => h('tr', {},
        h('td', { dir: 'ltr' }, gw), h('td', { dir: 'ltr' }, meter), h('td', { class: 'bad' }, 'no'), h('td', { dir: 'auto' }, why))));
    }
    // the Retry button is only live when a run has finished and nothing is running; it never fires on its own
    retryBtn.disabled = !!running || !(st && st.finished && !st.error && st.total);
    const fl = (st && st.in_flight) || [];
    // which phase he is watching: the first pass over the whole list, then the pass over what failed
    const ph = (st && st.phase) ? ('Phase ' + st.phase + ' of ' + (st.phases || 1) + (st.phase_retry ? ' (retrying the failures)' : ' (first pass)') + ' · ' + fmt(st.phase_done || 0) + '/' + fmt(st.phase_total || 0)) : '';
    const rt = st && st.retry;
    const RSTEP = { partial_modems: 'partial modems', offline_modems: 'offline modems', meters_timeout: 'meters that timed out', meters_error: 'meters that returned an error', done: 'finished', stopped: 'stopped' };
    const rtx = rt ? ('Retry ' + (rt.active ? 'step ' + rt.step_index + '/' + rt.steps + ': ' : '') + (RSTEP[rt.step] || rt.step) + (rt.active ? ' · ' + fmt(rt.step_done || 0) + '/' + fmt(rt.step_total || 0) + ' · up to ' + rt.attempts + ' attempts each' : '')) : '';
    flight.textContent = (rtx ? rtx + ' · ' : (ph ? ph + ' · ' : '')) + (fl.length ? ('Running: ' + fl.map((x) => x.gwid + ' (attempt ' + x.attempt + ' · ' + x.step + ')').join(' · '))
      : (running ? 'Starting...' : (st && st.finished ? 'Run finished' : '')));
    if (st && st.error) flight.textContent = st.error;
  }

  // every row is built once and then patched cell by cell, so a modem that is still working shows its real
  // state and nothing in the table is ever rebuilt under the reader
  function upsert(list) {
    let added = 0;
    for (const r of list || []) {
      let e = seen.get(r.idx);
      if (!e) {
        const tds = [h('td', { class: 'num' }), h('td', { dir: 'ltr' }), h('td', {}), h('td', { class: 'num' }),
          h('td', { class: 'num' }), h('td', { class: 'num' }), h('td', {})];
        tbody.append(h('tr', {}, tds));
        e = { tds }; seen.set(r.idx, e); added++;
      }
      e.tds[0].textContent = String(r.idx + 1);
      e.tds[1].textContent = r.gwid;
      e.tds[2].textContent = scanLabel(r.status);
      e.tds[3].textContent = String(r.attempts || 0);
      e.tds[4].textContent = (r.meters_ok || 0) + '/' + (r.meters_total || 0);
      e.tds[5].textContent = r.seconds == null ? '' : String(r.seconds);
      e.tds[6].textContent = r.detail || '';
      e.tds[0].parentNode.className = r.status === 'online' ? '' : 'st-field';
    }
    if (added && empty.isConnected) empty.remove();
    return added;
  }

  async function poll() {
    let d;
    try { d = await api('/api/scan/state?lean=1'); } catch (e) { return; }
    const st = d.state;
    if (st) { upsert(st.rows); paint(st, d.running); }
    if (d.running) { timerOn = true; xlAuto(poll, 2000); } else { timerOn = false; paint(st, false); }
  }

  async function start() {
    startBtn.disabled = true;
    try {
      const body = { workers: Number(wrkIn.value) || 10, attempts: 3 };
      if (mode === 'sheet') { if (!picked.length) throw new Error('Pick a sheet with modem numbers first'); body.ids = picked; }
      else { if (!numIn.value.trim()) throw new Error('Type numbers or ranges'); body.numbers = numIn.value; body.suffix = sufIn.value || '4GR4'; }
      const r = await api('/api/scan/start', { method: 'POST', body });
      toast('Started: ' + fmt(r.total) + ' modems');
      tbody.replaceChildren(); seen.clear(); if (!empty.isConnected) tbl.before(empty);
      poll();
    } catch (e) { alert(e.message); } finally { startBtn.disabled = false; }
  }
  async function retry() {
    const n = Math.floor(Number(attIn.value));
    if (!(n >= 1 && n <= 50)) { alert('Type how many attempts, from 1 to 50'); return; }
    const mt = Math.floor(Number(retryMtIn.value));
    const mtr = Math.floor(Number(retryMtrIn.value));
    if (!(mt >= 5 && mt <= 30)) { alert('Modem seconds: type from 5 to 30'); return; }
    if (!(mtr >= 10 && mtr <= 60)) { alert('Meter seconds: type from 10 to 60'); return; }
    retryBtn.disabled = true;
    try {
      const r = await api('/api/scan/retry', { method: 'POST', body: { workers: Number(wrkIn.value) || 10, attempts: n, timeout: mt, meterTimeout: mtr } });
      retryBox.style.display = 'none';
      toast('Retry started: up to ' + r.attempts + ' attempts each · modem ' + r.timeout + 's · meter ' + r.meter_timeout + 's');
      poll();
    } catch (e) { alert(e.message); poll(); }
  }
  async function stop() {
    try { await api('/api/scan/stop', { method: 'POST' }); toast('Stopped'); } catch (e) { alert(e.message); }
  }

  fileIn.addEventListener('change', async () => {
    const f = fileIn.files && fileIn.files[0]; if (!f) return;
    pickInfo.textContent = 'Reading the file...';
    const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = rej; fr.readAsDataURL(f); });
    try {
      const r = await api('/api/scan/parse', { method: 'POST', body: { b64, name: f.name } });
      picked = r.ids || [];
      pickInfo.textContent = r.count
        ? ('Read ' + fmt(r.count) + ' modems' + (r.column ? ' from column ' + r.column : '') + (r.skipped ? ' · ' + fmt(r.skipped) + ' cells skipped (not XL00001_4GR4)' : '') + ' · first ' + r.first + ' · last ' + r.last)
        : 'No modem numbers in the form XL00001_4GR4 in this file';
    } catch (e) { picked = []; pickInfo.textContent = e.message; }
  });

  const card = h('div', { class: 'card w-full' },
    h('div', { class: 'cardhead' }, h('h3', {}, 'New run'), h('span', { class: 'meta' }, 'One pass over the whole list, then a second phase over the modems that failed · 3 attempts at most · order kept')),
    h('div', { class: 'cardbody' },
      h('div', { class: 'toolbar', style: 'justify-content:flex-start' }, mNum, mSheet),
      numBox, fileBox,
      h('div', { class: 'toolbar', style: 'justify-content:flex-start' }, h('span', { class: 'lbl' }, 'Workers'), wrkIn, h('span', { class: 'lbl' }, 'Attempts'), attIn, startBtn, stopBtn, retryBtn, dlNA, dlX, dlC, dlM),
      retryBox,
      chips, prog, flight, mreasons, locCard, empty, tbl));

  setTimeout(() => { poll(); }, 60);
  return [hero, card];
}
