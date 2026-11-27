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
function logo() { return [h('img', { src: '/logo.png', alt: 'XLabs Technology', class: 'logo-img lt' }), h('img', { src: '/logo-dark.png', alt: '', 'aria-hidden': 'true', class: 'logo-img dk' })]; }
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
function chartKpi(c) { const el = h('div', { class: 'kpi' }, '0'); countUp(el, c.value ?? 0, c.suffix || ''); return el; }

function chartHBar(c) {
  const max = Math.max(1, ...c.values), total = c.values.reduce((a, b) => a + b, 0) || 1;
  const wrap = h('div', { class: 'hb' });
  c.labels.forEach((l, i) => {
    const fill = h('div', { class: 'fill' });
    wrap.append(h('div', { class: 'row' },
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
    dot.append(Object.assign(svg('title'), { textContent: `${c.labels[i]}: ${fmt(v)}` }));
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
    arc.append(Object.assign(svg('title'), { textContent: `${c.labels[i]}: ${fmt(v)}` }));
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
function downloadAll() {
  const a = h('a', { href: `/api/problem-rows?format=csv&date=${encodeURIComponent(state.date)}&problem=*`, download: '' });
  document.body.append(a); a.click(); a.remove(); toast('بيتحمّل الملف');
}
const allClick = () => ({ tabindex: '0', role: 'button', title: 'اضغط لتحميل كل الشحنات CSV', onclick: downloadAll, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); downloadAll(); } } });
function drill(r) {
  if (!r || !r.raw || r.raw === 'N-A') return {};
  const open = () => openDrill(r);
  return { class: 'click', tabindex: '0', role: 'button', title: 'اضغط لعرض التفاصيل', onclick: open, onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } } };
}
function closeDrill() { const m = document.getElementById('drill'); if (m) { m.removeAttribute('id'); m.classList.add('out'); document.body.classList.remove('noscroll'); setTimeout(() => m.remove(), reduced ? 0 : 180); if (m._back) m._back.focus?.(); } }
async function openDrill(r) {
  closeDrill();
  const body = h('div', { class: 'modal-body' }, h('div', { class: 'skel-rows' }, [0, 1, 2, 3, 4, 5].map(() => h('div', { class: 'skel skel-row' }))));
  const sub = h('div', { class: 'sub' }, '');
  const exp = h('a', { class: 'btn primary sm pop', href: '#', style: 'display:none', onclick: () => toast('بيتحمّل الملف') }, 'تصدير CSV');
  const back = document.activeElement;
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': r.label },
    h('div', { class: 'modal-head' }, h('div', {}, h('h2', {}, r.label), sub), h('div', { class: 'modal-actions' }, exp, h('button', { class: 'btn ghost icon', 'aria-label': 'إغلاق', onclick: closeDrill }, '✕'))), body);
  const m = h('div', { id: 'drill', class: 'overlay', onclick: (e) => { if (e.target === m) closeDrill(); } }, box); m._back = back;
  document.addEventListener('keydown', function esc(e) { if (e.key === 'Escape') { closeDrill(); document.removeEventListener('keydown', esc); } });
  document.body.append(m); document.body.classList.add('noscroll');
  try {
    const all = r.raw === '*';
    const q = `date=${encodeURIComponent(state.date)}&problem=${encodeURIComponent(r.raw)}`;
    const d = await api('/api/problem-rows?' + q);
    body.textContent = '';
    if (!d.available) { body.append(h('p', { class: 'muted' }, 'تفاصيل اليوم ده لسه مش متاحة.')); return; }
    sub.textContent = `${fmt(d.count)} شحنة · ${fmt(d.meters)} عداد · تقرير ${state.date}`;
    exp.href = '/api/problem-rows?format=csv&' + q; exp.style.display = '';
    if (all) { if (d.count < Number(r.shipments)) body.append(h('p', { class: 'note' }, `الجدول فيه ${fmt(d.count)} شحنة من ${fmt(r.shipments)}، باقي التفاصيل لسه مش متاحة.`)); }
    else if (Number(r.shipments ?? r.value) !== d.count) body.append(h('p', { class: 'note' }, `ملحوظة: الشارت فيه ${fmt(r.shipments ?? r.value)} شحنة والجدول فيه ${fmt(d.count)}، الفرق شحنات على عدادات اتنقلت لـ "تم الانتهاء".`));
    const th = ['رقم الشحنة', 'المبلغ', 'رقم العداد', 'الوحدة', 'المشكلة', 'تاريخ الشحنة'];
    body.append(h('div', { class: 'tscroll modal-scroll' }, h('table', { class: 'tbl drill' },
      h('thead', {}, h('tr', {}, th.map((x, i) => h('th', { class: i >= 4 ? 'hide-sm' : '' }, x)))),
      h('tbody', {}, d.rows.map((x) => h('tr', {}, h('td', { class: 'raw' }, x.id || '-'), h('td', { class: 'num' }, x.amount == null ? '-' : fmt(x.amount)), h('td', { class: 'raw' }, x.serial || '-'), h('td', { class: 'raw' }, x.unit || '-'), h('td', { class: 'mean hide-sm' }, all ? (PLABEL[x.problem] || 'بدون حالة') : r.label), h('td', { class: 'raw hide-sm' }, x.sdate || '-')))))));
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
function miniTable(t) {
  if (!t || !t.shipments) return null;
  const row = (label, p, sh, me) => h('tr', {}, h('td', {}, label), h('td', { class: 'num' }, p), h('td', { class: 'num' }, fmt(sh)), h('td', { class: 'num' }, fmt(me)));
  return h('table', { class: 'tbl mini' },
    h('thead', {}, h('tr', {}, ['الوصف', 'الشحنات %', 'الشحنات', 'العدادات'].map((x) => h('th', {}, x)))),
    h('tbody', {},
      row('عدادات فيها مشاكل (حالة مسجلة)', pct(t.problemShipments / t.shipments), t.problemShipments, t.problemMeters),
      row('عدادات بدون حالة', pct(t.naShipments / t.shipments), t.naShipments, t.naMeters)));
}
function chartPie(c) {
  const rows = pieRows(c);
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
    const p = svg('path', { d, fill: BLUE[i % BLUE.length], stroke: '#fff', 'stroke-width': '1.5', 'stroke-linejoin': 'round', style: `--k:${i}` });
    p.append(Object.assign(svg('title'), { textContent: `${r.label}: ${fmt(r.value)} (${pct(frac)})` }));
    if (r.raw && r.raw !== 'N-A') { const dr = drill(r); p.setAttribute('class', 'click'); for (const [k, v] of Object.entries(dr)) if (k.startsWith('on')) p.addEventListener(k.slice(2), v); else if (k !== 'class') p.setAttribute(k, v); }
    g.append(p); slices.push(Object.assign({ frac, mid: (a0 + a1) / 2 }, r));
  });
  g.append(svg('circle', { cx: CX, cy: CY, r: R, fill: 'url(#pieSheen)', 'pointer-events': 'none' }));
  s.append(g);
  slices.forEach((x, i) => { x.i = i; }); slices.filter((x) => x.frac >= 0.2).forEach((x) => {
    const rr = R * .62, lx = CX + rr * Math.cos(x.mid), ly = CY + rr * Math.sin(x.mid);
    const lines = twoLines(x.label, 15); const lite = x.i >= 6;
    const t = svg('text', { x: lx, y: ly - lines.length * 7, 'text-anchor': 'middle', 'font-size': '12', 'font-weight': '700', style: `fill:${lite ? '#0a2c5c' : '#fff'}` });
    lines.forEach((ln, i) => t.append(Object.assign(svg('tspan', { x: lx, dy: i ? 15 : 0 }), { textContent: ln })));
    t.append(Object.assign(svg('tspan', { x: lx, dy: 16, style: `fill:${lite ? '#0a2c5c' : '#cfe0f3'}`, 'font-size': '11.5', 'font-weight': '600' }), { textContent: `${pct(x.frac)} (${fmt(x.value)})` }));
    s.append(t);
  });
  const legend = h('div', { class: 'legend' }, slices.map((x, i) => h('span', drill(x), h('i', { style: `background:${BLUE[i % BLUE.length]}` }), `${x.label} `, h('b', {}, `(${fmt(x.value)})`))));
  const t = c.meta;
  const head = t && t.shipments ? h('span', Object.assign({ class: 'click' }, allClick()), `إجمالي الشحنات: ${fmt(t.shipments)}  |  إجمالي العدادات: ${fmt(t.meters)}  ⬇`) : null;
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
  const head = h('div', { class: 'cardhead' }, h('h3', {}, c.title), extra ? h('span', { class: 'meta' }, extra) : null);
  return h('div', { class: `card w-${c.config.width || 'half'} t-${c.config.type}${c.config.type === 'kpi' && !i ? ' hero-kpi' : ''}`, style: `--i:${Math.min(i || 0, 8)}` }, head, h('div', { class: 'cardbody' }, body));
}

/* ---------- views ---------- */
const theme = {
  get: () => document.documentElement.dataset.theme || 'light',
  set(v) { const r = document.documentElement; r.classList.add('theming'); clearTimeout(theme._t); theme._t = setTimeout(() => r.classList.remove('theming'), 350); r.dataset.theme = v; try { localStorage.setItem('xl-theme', v); } catch {} const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = v === 'dark' ? '#0b1d38' : '#092b59'; },
};
const themeBtn = () => h('button', { class: 'btn icon ghost', title: 'Dark / light mode', 'aria-label': 'Toggle theme', onclick: (e) => { if (!reduced) e.currentTarget.animate({ transform: ['rotate(0)', 'rotate(360deg)'] }, { duration: 500, easing: 'cubic-bezier(.2,.8,.2,1)' }); theme.set(theme.get() === 'dark' ? 'light' : 'dark'); e.currentTarget.textContent = theme.get() === 'dark' ? '☀' : '☾'; } }, theme.get() === 'dark' ? '☀' : '☾');
const state = { me: null, tab: 'dash', date: null };

async function boot() {
  try { state.me = (await api('/api/me')).user; if (state.me.mustChange) renderForceChange(); else render(); }
  catch { state.me = null; renderLogin(); }
}

function renderLogin() {
  const err = h('div', { class: 'err' });
  const user = h('input', { type: 'text', placeholder: 'الاسم أو الإيميل', autocomplete: 'username', required: true });
  const pw = h('input', { type: 'password', placeholder: 'الباسورد', autocomplete: 'current-password', required: true });
  const submit = async (e) => {
    e.preventDefault(); err.textContent = ''; const f = e.currentTarget;
    try { await api('/api/login', { method: 'POST', body: { email: user.value, password: pw.value } }); if (!reduced) { f.classList.add('leave'); await new Promise((r) => setTimeout(r, 260)); } await boot(); }
    catch (x) { err.textContent = x.message; f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }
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

function shell(content) {
  const tabs = [['dash', 'Dashboard'], ['history', 'History']];
  if (state.me.role === 'admin') tabs.push(['users', 'Users']);
  return [
    h('header', { class: 'topbar' + (state.entered ? '' : ' enter') + (state.tabAnim ? ' tabsw' : '') },
      h('div', { class: 'brand' }, logo()),
      h('nav', { class: 'nav' }, tabs.map(([k, l]) => h('button', { class: 'btn' + (state.tab === k ? ' on' : ''), onclick: () => { state.tabAnim = true; state.tab = k; render(); } }, l))),
      themeBtn(),
      h('div', { class: 'userchip' }, h('bdi', {}, state.me.name || state.me.email)),
      h('button', { class: 'btn ghost', onclick: async () => { await api('/api/logout', { method: 'POST' }); state.me = null; renderLogin(); } }, 'Sign out')),
    h('main', { class: 'page' + (state.tabAnim ? ' tabsw' : '') }, content)];
}

async function render() {
  const view = { dash: viewDash, history: viewHistory, users: viewUsers }[state.tab] || viewDash;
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

async function viewDash() {
  const d = await api('/api/dashboard' + (state.date ? `?date=${state.date}` : ''));
  state.date = d.date;
  const sel = h('select', { onchange: (e) => { state.date = e.target.value; render(); } },
    d.dates.slice().reverse().map((x) => h('option', { value: x, selected: x === d.date }, x)));
  const hero = h('div', { class: 'hero' },
    h('h1', {}, 'تحليل مشاكل العدادات والشحنات'),
    h('div', { class: 'sub' }, `تقرير يوم ${d.date}`));
  const toolbar = h('div', { class: 'toolbar' }, h('span', { class: 'lbl' }, 'تاريخ التقرير'), sel);
  const body = d.charts.length
    ? h('div', { class: 'grid' }, d.charts.map((c, i) => chartCard(c, i)))
    : h('div', { class: 'card w-full' }, h('div', { class: 'cardbody' }, h('p', {}, 'مفيش شارتس لسه.')));
  return [hero, toolbar, body];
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
      h('button', { class: 'btn sm primary', onclick: () => { state.date = x.date; state.tab = 'dash'; render(); } }, 'فتح'),
      h('a', { class: 'btn sm', href: '/api/report.csv?date=' + x.date, download: '' }, 'تنزيل')))));
  return [hero, warn, h('div', { class: 'card w-full' }, h('div', { class: 'cardhead' }, h('h3', {}, 'التقارير المحفوظة'), h('span', { class: 'meta' }, `${d.list.length} يوم`)),
    h('div', { class: 'cardbody', style: 'padding:0' }, d.list.length ? h('div', { class: 'tscroll' }, h('table', { class: 'tbl hist' }, h('thead', {}, h('tr', {}, ['التاريخ', 'الشحنات', 'العدادات', '% مشاكل', 'يتمسح بعد', ''].map((x, i) => h('th', { class: i === 4 ? 'hide-sm' : '' }, x)))), h('tbody', {}, rows))) : h('p', { style: 'padding:16px' }, 'مفيش تقارير لسه.')))];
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
    h('td', { class: 'mean nm' }, u.name || u.email),
    h('td', { class: 'mean hide-sm' }, /@users\.local$/.test(u.email) ? '—' : u.email),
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
          h('thead', {}, h('tr', {}, ['الاسم', 'الإيميل', 'الصلاحية', 'إجراءات'].map((x) => h('th', {}, x)))),
          h('tbody', {}, rows)))));
}

boot();
