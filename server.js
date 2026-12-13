'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 3000);
const zlib = require('node:zlib');
const BUILD = String(Math.max(...['server.js', 'public/app.js', 'public/app.css', 'public/theme.css', 'public/index.html'].map((f) => { try { return Math.floor(fs.statSync(path.join(__dirname, f)).mtimeMs / 1000); } catch { return 0; } })));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
// Legacy modem workbook: built outside the app (daily pipeline), uploaded here and served as-is.
// One folder per build day: <DATA_DIR>/legacy/<YYYY-MM-DD>/{five files, meta.json}. Every day is kept.
const LEGACY_DIR = path.join(DATA_DIR, 'legacy'); fs.mkdirSync(LEGACY_DIR, { recursive: true });
const LEGACY_FILES = { workbook: 'legacy-modems.xlsx', 'day-workbook': 'legacy-day-workbook.xlsx', modified: 'modified-modems.csv', new: 'new-modems.csv', meter: 'meter-details.csv', customer: 'customer-publish.csv', meter_all: 'meter-details-all.csv', customer_all: 'customer-publish-all.csv', workbook_all: 'legacy-modems-all.xlsx', api_pending: 'api-pending.csv' };
const LEGACY_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const legacyDay = (v) => { const s = String(v || '').trim().slice(0, 10); return LEGACY_DAY_RE.test(s) && !isNaN(new Date(s + 'T12:00:00Z').getTime()) ? s : ''; };
const legacyDays = () => { try { return fs.readdirSync(LEGACY_DIR).filter((n) => {
  if (!LEGACY_DAY_RE.test(n)) return false;
  const d = path.join(LEGACY_DIR, n); try { if (!fs.statSync(d).isDirectory()) return false; } catch { return false; }
  return fs.existsSync(path.join(d, 'meta.json')) || fs.existsSync(path.join(d, LEGACY_FILES.workbook));
}).sort().reverse(); } catch { return []; } };
const legacyLatest = () => legacyDays()[0] || '';
const legacyDir = (day) => path.join(LEGACY_DIR, day || legacyLatest() || '_none');
const legacyMeta = (day) => { try { return JSON.parse(fs.readFileSync(path.join(legacyDir(day), 'meta.json'), 'utf8')); } catch { return null; } };
const saveLegacyMeta = (m, day) => { const d = legacyDir(day); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'meta.json'), JSON.stringify(m, null, 2)); };
const { PassThrough } = require('node:stream');
const LEGACY_DATE_COLS = ['meterlastupdate', 'lastupdate'];
const parseCsv = (text) => {
  const s = String(text || '').replace(/^\ufeff/, ''); const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < s.length; i++) { const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim() !== ''));
};
// one CSV line into cells; only lines that actually contain a quote pay for the scanner
const splitLine = (line) => {
  if (line.indexOf('"') === -1) return line.split(',');
  const out = []; let cell = ''; let q = false;
  for (let i = 0; i < line.length; i++) { const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out.push(cell); cell = ''; }
    else cell += c;
  }
  out.push(cell); return out;
};
// the n-th field of a line without building the whole row
const nthField = (line, n) => {
  if (n <= 0) { const e = line.indexOf(','); return e < 0 ? line : line.slice(0, e); }
  let at = 0;
  for (let k = 0; k <= n; k++) { const e = line.indexOf(',', at); if (e < 0) return k === n ? line.slice(at) : ''; if (k === n) return line.slice(at, e); at = e + 1; }
  return '';
};
// accepts 2026-11-15, 15/11/2026, 15-11-2026, with or without a time; returns YYYY-MM-DD or ''
const legacyDate = (v) => {
  const s = String(v == null ? '' : v).trim(); if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0');
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
  if (m) return m[3] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[1]).padStart(2, '0');
  const d = new Date(s); return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
};
const legacyDateIdx = (head) => {
  const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const want of LEGACY_DATE_COLS) { const i = head.findIndex((h) => norm(h) === want); if (i >= 0) return i; }
  return head.findIndex((h) => norm(h).includes('lastupdate'));
};
const legacyReadCsv = (base, key) => { try { return fs.readFileSync(path.join(legacyDir(base), LEGACY_FILES[key]), 'utf8'); } catch { return ''; } };
const legacyRangeBase = (day) => legacyDay(day) || legacyLatest();
const legacyDaysInRange = (from, to) => legacyDays().filter((d) => d >= from && d <= to).sort();
// the days a period covers; a period with no uploaded day falls back to the chosen day
const legacyPeriodDays = (from, to, day) => { const ds = legacyDaysInRange(from, to); if (ds.length) return ds; const b = legacyRangeBase(day); return b ? [b] : []; };
const legacySheetHead = (days, key) => {
  for (const d of days) {
    const t = legacyReadCsv(d, key); if (!t) continue;
    const nl = t.indexOf('\n'); const line = (nl < 0 ? t : t.slice(0, nl)).replace(/\r$/, '').replace(/^\ufeff/, '');
    if (!line) continue;
    return { day: d, cols: splitLine(line).map((h) => String(h).trim()) };
  }
  return { day: '', cols: [] };
};
// rows of one sheet across the period's day folders: header once, the same row never twice,
// and rows of a sheet that carries "Meter Last Update" kept only inside [from,to].
// Nothing is materialised as objects: lines are filtered one at a time so a 60k-row sheet stays cheap.
function* legacySheetRows(days, key, from, to) {
  let idx = null; const seen = new Set();
  for (const d of days) {
    const text = legacyReadCsv(d, key); if (!text) continue;
    const lines = text.split('\n');
    if (!lines.length) continue;
    if (idx === null) { const head = splitLine(lines[0].replace(/\r$/, '').replace(/^\ufeff/, '')).map((h) => String(h).trim()); idx = legacyDateIdx(head); }
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].replace(/\r$/, '');
      if (!line) continue;
      if (idx >= 0) { const dt = legacyDate(nthField(line, idx)); if (!dt || dt < from || dt > to) continue; }
      if (seen.has(line)) continue; seen.add(line);
      yield splitLine(line);
    }
  }
}
const legacyCountRows = (days, key, from, to) => { let n = 0; for (const _ of legacySheetRows(days, key, from, to)) n++; return n; };
const legacySheetCsv = (days, key, from, to) => {
  const head = legacySheetHead(days, key); if (!head.cols.length) return null;
  const out = ['\ufeff' + head.cols.map(csvCell).join(',')];
  for (const r of legacySheetRows(days, key, from, to)) out.push(r.map(csvCell).join(','));
  return out.join('\r\n');
};

// ---------- xlsx as a stream: rows go into deflate in batches, never one giant string ----------
const XLSX_ESC = (v) => String(v == null ? '' : v).replace(/[&<>\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] || ''));
const xlCol = (i) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
const rowXml = (cells, n) => '<row r="' + n + '">' + cells.map((v, ci) => {
  if (v == null || v === '') return '';
  const ref = xlCol(ci) + n;
  return typeof v === 'number' && Number.isFinite(v) ? '<c r="' + ref + '"><v>' + v + '</v></c>' : '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + XLSX_ESC(v) + '</t></is></c>';
}).join('') + '</row>';
function* sheetChunks(sheet) {
  yield '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView' + (sheet.rtl === true ? ' rightToLeft="1"' : '') + ' workbookViewId="0"/></sheetViews><sheetData>';
  let n = 0; let buf = [];
  if (sheet.cols && sheet.cols.length) { n = 1; buf.push(rowXml(sheet.cols, 1)); }
  for (const r of sheet.rows) { n++; buf.push(rowXml(r, n)); if (buf.length >= 500) { yield buf.join(''); buf = []; } }
  if (buf.length) { yield buf.join(''); buf = []; }
  yield '</sheetData></worksheet>';
}
const CRC_T = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (buf, crc = 0) => { let c = ~crc; for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (~c) >>> 0; };
// zip with data descriptors: each sheet starts flowing to the client while the next one is still being read
async function zipWrite(out, files) {
  const cen = []; let off = 0;
  for (const f of files) {
    const nm = Buffer.from(f.name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0808, 6); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(0x00210000, 10); lh.writeUInt16LE(nm.length, 26);
    out.write(lh); out.write(nm);
    const def = zlib.createDeflateRaw({ level: 1 });
    let crc = 0; let usize = 0; let csize = 0;
    def.on('data', (c) => { csize += c.length; });
    def.pipe(out, { end: false });
    const done = new Promise((res2, rej) => { def.on('end', res2); def.on('error', rej); });
    for (const ch of f.chunks) {
      const b = Buffer.isBuffer(ch) ? ch : Buffer.from(ch, 'utf8');
      crc = crc32(b, crc); usize += b.length; // crc is over the uncompressed bytes, not the deflated ones
      if (!def.write(b)) await new Promise((r) => def.once('drain', r));
    }
    def.end(); await done;
    const dd = Buffer.alloc(16); dd.writeUInt32LE(0x08074b50, 0); dd.writeUInt32LE(crc >>> 0, 4); dd.writeUInt32LE(csize, 8); dd.writeUInt32LE(usize, 12);
    out.write(dd);
    const ch2 = Buffer.alloc(46);
    ch2.writeUInt32LE(0x02014b50, 0); ch2.writeUInt16LE(20, 4); ch2.writeUInt16LE(20, 6); ch2.writeUInt16LE(0x0808, 8); ch2.writeUInt16LE(8, 10); ch2.writeUInt32LE(0x00210000, 12); ch2.writeUInt32LE(crc >>> 0, 16); ch2.writeUInt32LE(csize, 20); ch2.writeUInt32LE(usize, 24); ch2.writeUInt16LE(nm.length, 28); ch2.writeUInt32LE(off, 42);
    cen.push(ch2, nm);
    off += 30 + nm.length + csize + 16;
  }
  const cd = Buffer.concat(cen); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  out.write(cd); out.write(end);
}
const LEGACY_SHEETS_META = [['modified', 'Modified Modems'], ['new', 'New Modems'], ['meter', 'Meter Details'], ['customer', 'Customer Publish'], ['api_pending', 'Create Meter Request']];
const LEGACY_CACHE = path.join(LEGACY_DIR, '.cache');
const SURVEY_MEM = new Map();
const legacyReadSurvey = (name) => {
  const p = path.join(LEGACY_DIR, name);
  try { const st = fs.statSync(p); const key = name + ':' + st.size + ':' + st.mtimeMs; if (SURVEY_MEM.has(key)) return SURVEY_MEM.get(key);
    const v = JSON.parse(fs.readFileSync(p, 'utf8')); SURVEY_MEM.clear(); SURVEY_MEM.set(key, v); return v; } catch { return null; }
};

// ---- the packaged night job: a read-only survey script run as a subprocess, never imported ----
const NIGHT_SRC = path.join(__dirname, 'nightjob');
const NIGHT_DIR = path.join(DATA_DIR, 'nightjob');
const surveyState = { child: null, log: '', startedAt: '', exit: null };
const NIGHT_FILES = ['xlabs_night_job.py', 'xlabs_night_job_config.json', 'xlabs_night_job_requirements.txt', 'gateways.txt', 'fleet-ids.txt', 'xlabs_night_job_seed.json', 'meter_map.csv', 'broker_read.py', 'fleet_sync.py', 'gateway_survey.py'];
const nightReady = () => {
  try {
    fs.mkdirSync(path.join(NIGHT_DIR, 'logs'), { recursive: true });
    // the volume keeps the state and the fleet list; the script itself is refreshed whenever the image carries a new one,
    // otherwise a fixed script would never reach a volume that already has the old copy
    for (const f of NIGHT_FILES) {
      const d = path.join(NIGHT_DIR, f); const src = path.join(NIGHT_SRC, f);
      const refresh = f === 'xlabs_night_job.py' || f === 'broker_read.py' || f === 'meter_map.csv' || f === 'xlabs_night_job_config.json' || f === 'gateway_survey.py';
      if (f === 'xlabs_night_job_config.json') {
        // the image owns every key of the config except the broker credentials: a username or password written on
        // the volume by hand is never overwritten by a deploy, so a deploy can never take the job's connection away
        try {
          let vol = {};
          try { vol = JSON.parse(fs.readFileSync(d, 'utf8')) || {}; } catch {}
          const img = JSON.parse(fs.readFileSync(src, 'utf8')) || {};
          const merged = Object.assign({}, img);
          for (const k of ['username', 'password']) if (String(vol[k] == null ? '' : vol[k]).trim()) merged[k] = vol[k];
          const txt = JSON.stringify(merged, null, 1);
          if (!fs.existsSync(d) || fs.readFileSync(d, 'utf8') !== txt) fs.writeFileSync(d, txt);
        } catch (e) { console.error('nightjob config merge failed:', e.message); }
        continue;
      }
      if (!fs.existsSync(d)) fs.copyFileSync(src, d);
      else if (refresh) {
        try { const a = fs.readFileSync(src); const b = fs.readFileSync(d); if (!a.equals(b)) fs.copyFileSync(src, d); } catch {}
      }
    }
    return true;
  } catch (e) { console.error('nightjob setup failed:', e.message); return false; }
};
let nightTableReady = false;
const nightTable = () => { if (nightTableReady) return; db.exec("CREATE TABLE IF NOT EXISTS night_runs(id INTEGER PRIMARY KEY, mode TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT DEFAULT CURRENT_TIMESTAMP, finished_at TEXT, exit_code INTEGER, readout TEXT, log TEXT, by_user TEXT, note TEXT, heartbeat TEXT)"); nightTableReady = true; try { db.exec('ALTER TABLE night_runs ADD COLUMN heartbeat TEXT'); } catch {} };
const nightState = { running: false, mode: '', startedAt: '', startedMs: 0, child: null, log: '', runId: null };
let nightPy = false;
try { nightPy = require('child_process').spawnSync('python3', ['--version']).status === 0; } catch { nightPy = false; }
const nightLastRun = (mode) => { try { nightTable(); return db.prepare('SELECT * FROM night_runs WHERE mode=? ORDER BY id DESC LIMIT 1').get(mode) || null; } catch { return null; } };
// A run is 'live' while its heartbeat is fresh: the server refreshes it every 45s for as long as the job runs.
// A row whose heartbeat stopped belongs to a process that died with an old container, so it is not live.
const NIGHT_LIVE_SECONDS = 180;
const nightLiveRun = () => {
  try {
    nightTable();
    return db.prepare("SELECT * FROM night_runs WHERE status='running' AND heartbeat IS NOT NULL "
      + "AND heartbeat >= datetime('now', '-" + NIGHT_LIVE_SECONDS + " seconds') ORDER BY id DESC LIMIT 1").get() || null;
  } catch { return null; }
};
// Mark rows that stopped heartbeating as interrupted, so no screen can claim a run is going when none is.
// Runs at startup and on every minute tick: a row can only stay 'running' while a live process keeps it warm.
const nightMarkStale = () => {
  try {
    nightTable();
    const r = db.prepare("UPDATE night_runs SET status='interrupted', finished_at=COALESCE(finished_at, CURRENT_TIMESTAMP), exit_code=COALESCE(exit_code, -1), heartbeat=NULL, note=COALESCE(note, 'interrupted: the job stopped without recording a result (the server restarted or the process died)') WHERE status='running' AND (heartbeat IS NULL OR heartbeat < datetime('now', '-" + NIGHT_LIVE_SECONDS + " seconds'))").run();
    if (r.changes) console.log('night: marked ' + r.changes + ' stale running run(s) as interrupted');
  } catch (e) { console.error('night stale mark:', e.message); }
};
const nightCairoDayOf = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const nightCairoDay = () => nightCairoDayOf(Date.now());
const nightCairoHM = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
// the readout json is the same shape the final-survey part uses, so the dashboard numbers come from one place
const nightIngest = (jsonText) => {
  const j = JSON.parse(jsonText);
  if (!j || typeof j !== 'object' || j.modems_total == null || !Array.isArray(j.meter_fault_list)) throw new Error('readout shape is not the final survey shape');
  const dest = path.join(LEGACY_DIR, 'night-survey-final-readout.json');
  fs.writeFileSync(dest + '.part', jsonText); fs.renameSync(dest + '.part', dest);
  SURVEY_MEM.clear(); MODEM_BLD.clear(); MODEM_CNT.clear();
  return j;
};
const NIGHT_PULL_BATCH = 200;
try { fs.mkdirSync(path.join(NIGHT_DIR, 'fleet'), { recursive: true }); } catch {}
const NIGHT_LISTEN_SECONDS = 600;
const NIGHT_SCAN_FROM = 1;
const NIGHT_SCAN_TO = 2000;
const NIGHT_SCAN_BATCH = 2500;
const nightStatus = () => ({ running: nightState.running, mode: nightState.running ? nightState.mode : '',
  started_at: nightState.running ? nightState.startedAt : '', started_ms: nightState.running ? nightState.startedMs : 0,
  python: nightPy, daily: nightLastRun('daily'), full: nightLastRun('full'), field: nightLastRun('field'), pull: nightLastRun('pull'), survey: nightLastRun('survey'), nightly: nightLastRun('nightly'), schedule: NIGHT_FIELD_SLOTS.concat(NIGHT_SLOTS).join(',') });
const nightStart = (mode, byUser) => {
  if (nightState.running) return { error: 'busy', running: nightState.mode, started_at: nightState.startedAt };
  // lock across restarts: a run whose heartbeat is still fresh is live somewhere, so a second run must not start
  const live = nightLiveRun();
  if (live) return { error: 'busy', running: live.mode, started_at: live.started_at, run_id: live.id, lock: 'heartbeat' };
  if (!nightPy) return { error: 'no_python', note: 'python3 is not in the image' };
  if (!nightReady()) return { error: 'setup_failed' };
  const m = mode === 'full' ? 'full' : mode === 'field' ? 'field' : mode === 'pull' ? 'pull' : mode === 'discover' ? 'discover' : mode === 'scan' ? 'scan' : mode === 'survey' ? 'survey' : mode === 'nightly' ? 'nightly' : 'daily';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const logPath = path.join(NIGHT_DIR, 'logs', m + '-' + stamp + '.log');
  const out = fs.openSync(logPath, 'a');
  const report = path.join(NIGHT_DIR, 'readout-' + m + '-' + stamp);
  nightTable();
  // the row goes in before the job starts so the job can name itself in its readout: the id the API shows and the id in the readout are the same one
  const id = db.prepare("INSERT INTO night_runs(mode, status, by_user, log, heartbeat) VALUES(?,?,?,?,CURRENT_TIMESTAMP)").run(m, 'running', String(byUser || ''), logPath).lastInsertRowid;
  let child;
  try {
    const jobArgs = ['xlabs_night_job.py', m, '--report', report];
    // a device pull runs in batches inside the day: a gateway read today is skipped, and nothing new starts at the window edge
    if (m === 'discover') jobArgs.push('--listen-seconds', String(NIGHT_LISTEN_SECONDS));
    if (m === 'scan') jobArgs.push('--scan-from', String(NIGHT_SCAN_FROM), '--scan-to', String(NIGHT_SCAN_TO), '--batch', String(NIGHT_SCAN_BATCH), '--day-start-ms', String(cairoWallMs(nightCairoDay(), '00:00')), '--deadline-ms', String(nightFieldDeadlineMs()));
    // the survey is the whole chain in one run: scan for new modems, every modem online/offline, each online modem's own meter list, every meter read with its own model
    if (m === 'nightly') jobArgs.push('--scan-first', '--scan-from', String(NIGHT_SCAN_FROM), '--scan-to', String(NIGHT_SCAN_TO), '--batch', String(NIGHT_SCAN_BATCH), '--day-start-ms', String(cairoWallMs(nightCairoDay(), '00:00')), '--deadline-ms', String(nightRunDeadlineMs('nightly')));
    if (m === 'survey') jobArgs.push('--scan-first', '--scan-from', String(NIGHT_SCAN_FROM), '--scan-to', String(NIGHT_SCAN_TO), '--batch', String(NIGHT_SCAN_BATCH), '--day-start-ms', String(cairoWallMs(nightCairoDay(), '00:00')), '--deadline-ms', String(nightRunDeadlineMs('survey')));
    if (m === 'pull') jobArgs.push('--batch', String(NIGHT_PULL_BATCH), '--day-start-ms', String(cairoWallMs(nightCairoDay(), '00:00')), '--deadline-ms', String(nightFieldDeadlineMs()));
    child = require('child_process').spawn('python3', jobArgs, { cwd: NIGHT_DIR, env: Object.assign({}, process.env, { NIGHT_RUN_ID: String(id) }) });
  } catch (e) {
    try { fs.closeSync(out); } catch {}
    try { db.prepare("UPDATE night_runs SET status='failed', finished_at=CURRENT_TIMESTAMP, exit_code=-1, note=? WHERE id=?").run('could not start the job: ' + e.message, id); } catch {}
    return { error: 'spawn_failed', note: e.message };
  }
  nightState.running = true; nightState.mode = m; nightState.startedAt = new Date().toISOString(); nightState.startedMs = Date.now(); nightState.child = child; nightState.log = logPath; nightState.runId = id;
  child.stdout.on('data', (b) => { try { fs.writeSync(out, b); } catch {} });
  child.stderr.on('data', (b) => { try { fs.writeSync(out, b); } catch {} });
  child.on('close', (code) => {
    let readout = null; let note = ''; let ingestedOk = false;
    if (code === 0 && m === 'scan') {
      try { const r = JSON.parse(fs.readFileSync(report + '.json', 'utf8'));
        note = 'gateway scan: ' + r.asked + ' ids asked, ' + r.answered + ' answered, ' + r.answered_total + ' answered ids known'; } catch { note = 'gateway scan finished'; }
    } else if (code === 0 && m === 'pull') {
      try { const r = JSON.parse(fs.readFileSync(report + '.json', 'utf8'));
        note = 'device pull: ' + r.gateways_read + '/' + r.batch + ' gateways read, ' + r.gateways_answered + ' answered, ' + r.meters_found + ' meters, ' + r.meters_with_model + ' with a model'; } catch { note = 'device pull finished'; }
    } else if (code === 0 && (m === 'survey' || m === 'nightly')) {
      // only a whole survey reaches the dashboard: the job writes fleet-state.json for a whole run and
      // fleet-state.partial.json for a stopped one, so half a survey can never replace the last whole one
      try {
        const r = JSON.parse(fs.readFileSync(report + '.json', 'utf8'));
        if (!r.complete) note = m + ' stopped early (' + r.stopped + '): the dashboard keeps the last whole survey';
        else {
          const ing = fleetIngest(JSON.parse(fs.readFileSync(path.join(NIGHT_DIR, 'fleet-state.json'), 'utf8')));
          SURVEY_MEM.clear(); MODEM_BLD.clear(); MODEM_CNT.clear();
          ingestedOk = true;
          note = m + ': ' + ing.modems + ' modems (' + ing.modems_online + ' online, ' + ing.modems_offline + ' offline), ' + ing.meters + ' meters (' + r.meters_online + ' online, ' + r.meters_problem + ' problem, ' + r.meters_never_read + ' not asked, ' + r.meters_modem_offline + ' of them on offline modems)';
        }
      } catch (e) { note = 'survey finished but was not ingested: ' + e.message; }
    } else if (code === 0 && m === 'field') {
      // a field sweep reports what it touched; it is not the daily readout and never moves the daily numbers
      try { note = 'field run: ' + (JSON.parse(fs.readFileSync(report + '.json', 'utf8')).stopped || 'finished'); } catch { note = 'field run finished'; }
    } else if (code === 0) {
      try { readout = nightIngest(fs.readFileSync(report + '.json', 'utf8')); } catch (e) { note = 'readout not ingested: ' + e.message; }
    } else note = code === 2 ? 'configuration problem (broker or paho-mqtt)' : 'exit ' + code;
    try { fs.closeSync(out); } catch {}
    // a field run has no daily readout to ingest, so its success is its exit code, not the presence of a readout
    try { db.prepare('UPDATE night_runs SET status=?, finished_at=CURRENT_TIMESTAMP, exit_code=?, readout=?, note=?, heartbeat=NULL WHERE id=?')
      .run(code === 0 && (((m === 'survey' || m === 'nightly') && ingestedOk) || m === 'field' || m === 'pull' || m === 'scan' || readout) ? 'done' : 'failed', code == null ? -1 : code, readout ? JSON.stringify(readout) : null, note, id); } catch {}
    nightState.running = false; nightState.mode = ''; nightState.child = null; nightState.runId = null;
  });
  return { ok: true, id, mode: m, log: logPath };
};
// a broker check: one gateway, no report file, so nothing is ingested and no numbers move
const nightCheck = (gwid) => new Promise((resolve) => {
  if (!nightPy) return resolve({ error: 'no_python' });
  if (!nightReady()) return resolve({ error: 'setup_failed' });
  const gw = String(gwid || 'XL00191_4GR4').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 40) || 'XL00191_4GR4';
  const child = require('child_process').spawn('python3', ['xlabs_night_job.py', 'daily', '--only-gateways', gw], { cwd: NIGHT_DIR, env: Object.assign({}, process.env) });
  let out = '';
  const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 110_000);
  child.stdout.on('data', (b) => { out += b.toString(); });
  child.stderr.on('data', (b) => { out += b.toString(); });
  child.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, gateway: gw, tail: out.split('\n').filter(Boolean).slice(-30).join('\n') }); });
});
// Rebuild the night job's fleet list and seed from the survey the app holds: every gateway with the meter list
// the modem itself reported, plus the meter sheet for the offline modems whose list was never read.
const nightRebuildSeed = () => {
  fs.mkdirSync(NIGHT_DIR, { recursive: true });
  const gws = legacyReadSurvey('night-survey-gateways.json') || {};
  const fin = legacyReadSurvey('night-survey-final-readout.json') || {};
  const list = Array.isArray(gws.gateways) ? gws.gateways : [];
  const gwids = []; const seenGw = new Set();
  for (const g of list) {
    const gw = String(g.gwid || '').trim();
    if (!gw || seenGw.has(gw)) continue;
    seenGw.add(gw); gwids.push({ gwid: gw, status: String(g.status || 'unknown') });
  }
  const meters = new Map();
  const key = (gw, se) => gw + '|' + se;
  const addM = (gwid, serial, model, result, detail, state, reason) => {
    const g = String(gwid || '').trim(); const s = String(serial == null ? '' : serial).trim();
    if (!g || !s) return;
    meters.set(key(g, s), { gwid: g, serial: s, model: model || null, last_result: result,
      last_detail: detail || '', state: state || null, state_reason: reason || null });
  };
  for (const g of list) {
    const gw = String(g.gwid || '').trim(); const offline = String(g.status || '') === 'offline';
    for (const m of (Array.isArray(g.meters) ? g.meters : [])) {
      if (offline) addM(gw, m.serial, m.model, 'timeout', '', 'No reason', 'modem is offline');
      else addM(gw, m.serial, m.model, 'answered', '');
    }
  }
  // the meter sheet fills the offline modems whose meter list was never read; it is not used to invent a list for
  // an online modem, because those are unknown, not clean
  const offlineGw = new Set(gwids.filter((g) => g.status === 'offline').map((g) => g.gwid));
  try {
    const csv = fs.readFileSync(path.join(NIGHT_SRC, 'meter_map.csv'), 'utf8').split('\n');
    for (const line of csv.slice(1)) {
      const c = line.split(','); if (c.length < 2 || !c[0] || c[0].startsWith('#')) continue;
      if (offlineGw.has(c[0])) addM(c[0], c[1], c[2], 'timeout', '', 'No reason', 'modem is offline');
    }
  } catch {}
  // the survey's own fault lists decide what is a problem; the meter lists above never do
  for (const m of (Array.isArray(fin.meter_fault_list) ? fin.meter_fault_list : [])) addM(m.gwid, m.serial, m.model, 'timeout', m.err || '', 'Meter timeout', null);
  for (const m of (Array.isArray(fin.meters_offline_gateway_side_list) ? fin.meters_offline_gateway_side_list : [])) addM(m.gwid, m.serial, m.model, 'timeout', m.err || '', 'No reason', null);
  for (const m of (Array.isArray(fin.meters_offline_modem_list) ? fin.meters_offline_modem_list : [])) addM(m.gwid, m.serial, m.model, 'timeout', '', 'No reason', 'modem is offline');
  const rows = [...meters.values()];
  const seed = { generated_from: 'rebuilt from the gateway survey meter lists plus the meter sheet for offline modems, ' + new Date().toISOString(), gateways: gwids, meters: rows };
  const put = (file, text) => { const d = path.join(NIGHT_DIR, file); fs.writeFileSync(d + '.part', text); fs.renameSync(d + '.part', d); };
  put('gateways.txt', gwids.map((g) => g.gwid).join('\n') + '\n');
  put('xlabs_night_job_seed.json', JSON.stringify(seed));
  return { gateways: gwids.length, gateways_online: gwids.filter((g) => g.status === 'online').length,
    gateways_offline: gwids.filter((g) => g.status === 'offline').length, meters: rows.length,
    meters_answered: rows.filter((m) => m.last_result === 'answered').length,
    meters_problem: rows.filter((m) => m.last_result !== 'answered').length,
    gateways_with_meter_list: list.filter((g) => Array.isArray(g.meters) && g.meters.length).length };
};
// Load the owner's canonical state file as-is: one row per meter, one bucket each. Nothing is merged into it and
// the total is never recomputed here; the meter sheet is taken out of the job's config so it cannot add rows.
const nightLoadCanonical = (canon) => {
  if (!canon || !Array.isArray(canon.gateways)) return { error: 'canonical shape' };
  fs.mkdirSync(NIGHT_DIR, { recursive: true });
  const B = { online: ['answered', 'Online', null], meter_problem: ['timeout', 'Meter timeout', null],
    modem_no_meter: ['timeout', 'No reason', null], modem_offline: ['timeout', 'No reason', 'modem is offline'],
    never_read: [null, null, null] };
  const gateways = []; const meters = [];
  for (const g of canon.gateways) {
    const gw = String(g.gwid || '').trim(); if (!gw) continue;
    gateways.push({ gwid: gw, status: String(g.status || 'unknown') });
    for (const m of (Array.isArray(g.meters) ? g.meters : [])) {
      const se = String(m.serial == null ? '' : m.serial).trim(); if (!se) continue;
      const b = B[String(m.bucket || '')] || B.never_read;
      meters.push({ gwid: gw, serial: se, model: m.model || null, last_result: b[0], last_detail: '', state: b[1], state_reason: b[2] });
    }
  }
  const seed = { generated_from: 'canonical state ' + String(canon.generated_at || '') + ' loaded as-is at ' + new Date().toISOString(),
    gateways, meters };
  const put = (file, text) => { const d = path.join(NIGHT_DIR, file); fs.writeFileSync(d + '.part', text); fs.renameSync(d + '.part', d); };
  put('gateways.txt', gateways.map((g) => g.gwid).join('\n') + '\n');
  put('xlabs_night_job_seed.json', JSON.stringify(seed));
  let mapOff = false;
  try {
    const cfgPath = path.join(NIGHT_DIR, 'xlabs_night_job_config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (cfg.meter_map_file !== '') { cfg.meter_map_file = ''; put('xlabs_night_job_config.json', JSON.stringify(cfg, null, 2)); mapOff = true; }
  } catch (e) { /* keep the config as it is when it cannot be read */ }
  for (const f of ['xlabs_night_job_state.db', 'xlabs_night_job_state.db-wal', 'xlabs_night_job_state.db-shm']) {
    try { fs.unlinkSync(path.join(NIGHT_DIR, f)); } catch {}
  }
  const run = (args) => { const r = require('child_process').spawnSync('python3', args, { cwd: NIGHT_DIR, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: String((r.stdout || '') + (r.stderr || '')).split('\n').filter(Boolean).slice(-40).join('\n') }; };
  const plan = run(['xlabs_night_job.py', 'daily', '--plan']);
  const ro = run(['xlabs_night_job.py', 'readout']);
  return { gateways: gateways.length, meters: meters.length, buckets_in_file: canon.buckets || null,
    meter_map_off: mapOff, plan: plan.out, readout: ro.out };
};
// Clear the stale state and let the job rebuild it from the rebuilt seed plus the meter map. Admin only.
const nightReset = () => {
  if (nightState.running) return { error: 'busy' };
  nightReady();
  const info = nightRebuildSeed();
  for (const f of ['xlabs_night_job_state.db', 'xlabs_night_job_state.db-wal', 'xlabs_night_job_state.db-shm']) {
    try { fs.unlinkSync(path.join(NIGHT_DIR, f)); } catch {}
  }
  const run = (args) => { const r = require('child_process').spawnSync('python3', args, { cwd: NIGHT_DIR, encoding: 'utf8', timeout: 120_000 });
    return { code: r.status, out: String((r.stdout || '') + (r.stderr || '')).split('\n').filter(Boolean).slice(-40).join('\n') }; };
  const plan = run(['xlabs_night_job.py', 'daily', '--plan']);
  const ro = run(['xlabs_night_job.py', 'readout']);
  return Object.assign({}, info, { plan: plan.out, readout: ro.out });
};
// the daily runs twice a day, Cairo time: 17:30 and 20:30, daily mode only. The full sweep is never scheduled;
// it stays on the Run now button. Each finished run ingests its readout, so the dashboard numbers move with it.
// The 20:00 run is meant to refresh the meter map from the updated sheet first: that step is on hold until the
// owner says how the sheet reaches the volume (a path, or a download link), so nothing fetches it yet.
// the field sweep runs once a day at 08:00 Cairo and has to stop inside its window: 08:00 to 20:00
const NIGHT_FIELD_SLOT = '08:00';
// owner schedule (2026-12-08): the nightly retry every day at 21:00 Cairo, the full survey from scratch every 48 hours (23:00 Cairo)
const NIGHT_RETRY_SLOT = '21:00';
const NIGHT_SURVEY_SLOT = '23:00';
const NIGHT_SURVEY_EVERY_HOURS = 48;
// the field sweep runs every hour on the hour inside the window: 08:00, 09:00 ... 20:00 Cairo
// the field sweep runs every 3 hours, eight times a day, starting 07:00 Cairo
const NIGHT_FIELD_SLOTS = ['07:00', '10:00', '13:00', '16:00', '19:00', '22:00', '01:00', '04:00'];
const NIGHT_FIELD_MAX_MINUTES = 165; // never more than the gap to the next slot
const nightTomorrow = (day) => new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
// priority of every scheduled run, lowest number first: the daily readout outranks everything, then the full
// survey when it is due, then the retry, and a field sweep comes last. A slot never queues behind a run of the
// same or higher priority: it is skipped, so two runs can never fight for the same night.
const NIGHT_PRIORITY = { daily: 1, survey: 2, nightly: 3, field: 4 };
const NIGHT_SLOT_MARGIN_MINUTES = 2; // a run stops this long before the slot it must not delay
const NIGHT_FIELD_MIN_MINUTES = 60; // a field sweep is skipped when the next higher run is this close
const NIGHT_RUN_HARD_MAX_HOURS = 12; // a safety stop for a runaway run, never the plan
// owner order 2026-12-09: nothing runs again until he approves. The 21:00 retry and the 23:00 full survey are
// taken out of the schedule; the slots stay defined above so they can be put back in one line.
const nightScheduledSlots = () => ([
  ...NIGHT_SLOTS.map((hm) => ({ hm, mode: 'daily' })),
  ...NIGHT_FIELD_SLOTS.map((hm) => ({ hm, mode: 'field' })),
]);
const nightPrio = (mode) => NIGHT_PRIORITY[mode] || 9;
// the slots a run must not delay: everything of higher or equal priority. The retry is also capped by the next
// field slot, because a scheduled sweep keeps its own slot; the survey is never cut by a field slot, so it can
// run through the night and take as long as it needs.
const nightCapSlots = (mode) => {
  const mine = nightPrio(mode);
  return nightScheduledSlots().filter((s) => nightPrio(s.mode) <= mine || (mode === 'nightly' && s.mode === 'field'));
};
// the full survey only runs every 48 hours, so its 23:00 slot is not a real deadline on the other nights
const nightSurveyDueTonight = (nowMs = Date.now()) => {
  try {
    const day = nightCairoDayOf(nowMs);
    nightSlotTable(); nightTable();
    if (db.prepare('SELECT 1 FROM night_slots WHERE slot=?').get(day + ' ' + NIGHT_SURVEY_SLOT + ' survey')) return false;
    const last = db.prepare("SELECT started_at FROM night_runs WHERE mode='survey' AND status='done' ORDER BY id DESC LIMIT 1").get();
    const lastMs = last ? Date.parse(String(last.started_at).replace(' ', 'T') + 'Z') : 0;
    return !lastMs || nowMs - lastMs >= (NIGHT_SURVEY_EVERY_HOURS - 1) * 3600000;
  } catch { return true; }
};
const nightNextSlotMs = (mode = 'field', nowMs = Date.now()) => {
  const now = nowMs; const day = nightCairoDayOf(now); let best = Infinity;
  const surveyRuns = nightSurveyDueTonight(now);
  for (const s of nightCapSlots(mode)) {
    if (s.mode === 'survey' && !surveyRuns) continue;
    for (const d of [day, nightTomorrow(day)]) {
      const ms = cairoWallMs(d, s.hm);
      if (ms > now + 60000 && ms < best) best = ms;
    }
  }
  return Number.isFinite(best) ? best : now + NIGHT_FIELD_MAX_MINUTES * 60000;
};
// the next long run that outranks a field sweep (the survey or the retry): a sweep that cannot fit before one
// of those is skipped, not squeezed in. A short daily readout is handled by the sweep's own cap instead, so the
// 19:00 sweep still runs and simply stops at 19:58, two minutes before the 20:00 readout.
const nightNextLongSlotMs = (nowMs = Date.now()) => {
  const now = nowMs; const day = nightCairoDayOf(now); let best = Infinity;
  const surveyRuns = nightSurveyDueTonight(now);
  for (const s of nightScheduledSlots()) {
    if (s.mode !== 'survey' && s.mode !== 'nightly') continue;
    if (s.mode === 'survey' && !surveyRuns) continue;
    for (const d of [day, nightTomorrow(day)]) { const ms = cairoWallMs(d, s.hm); if (ms > now + 60000 && ms < best) best = ms; }
  }
  return best;
};
const nightRunDeadlineMs = (mode, nowMs = Date.now()) => {
  const now = nowMs;
  const cap = nightNextSlotMs(mode, now) - NIGHT_SLOT_MARGIN_MINUTES * 60000;
  // the two long runs get a runaway stop; a readout or a sweep never needs one
  const hard = (mode === 'survey' || mode === 'nightly') ? now + NIGHT_RUN_HARD_MAX_HOURS * 3600000 : Infinity;
  return Math.min(Math.max(cap, now + 60000), hard);
};
const nightFieldDeadlineMs = () => Math.min(nightRunDeadlineMs('field'), Date.now() + NIGHT_FIELD_MAX_MINUTES * 60000);
const nightCairoHHMM = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
// the whole plan in one object: the slots, their priority, and the cap each mode would get right now
// the next few sweep slots, so the plan can say which of them has no room left before a higher run
const nightNextFieldSlots = (nowMs, count = 6) => {
  const day = nightCairoDayOf(nowMs); const out = [];
  for (const d of [day, nightTomorrow(day)]) for (const hm of NIGHT_FIELD_SLOTS) {
    const ms = cairoWallMs(d, hm);
    if (ms > nowMs) out.push({ ms, hm });
  }
  return out.sort((a, b) => a.ms - b.ms).slice(0, count);
};
const nightPlan = (nowMs = Date.now()) => {
  const now = nowMs;
  const modes = ['daily', 'survey', 'nightly', 'field'];
  return {
    now: nightCairoHHMM(now),
    day: nightCairoDayOf(now),
    survey_due_tonight: nightSurveyDueTonight(now),
    priority: NIGHT_PRIORITY,
    margin_minutes: NIGHT_SLOT_MARGIN_MINUTES,
    field_min_minutes: NIGHT_FIELD_MIN_MINUTES,
    hard_max_hours: NIGHT_RUN_HARD_MAX_HOURS,
    slots: nightScheduledSlots().map((s) => ({ time: s.hm, mode: s.mode, priority: nightPrio(s.mode) })),
    caps: modes.map((m) => {
      const nextMs = nightNextSlotMs(m, now); const ms = nightRunDeadlineMs(m, now);
      return { mode: m, priority: nightPrio(m), next_slot: nightCairoHHMM(nextMs), cap_at: nightCairoHHMM(ms),
        cap_minutes: Math.round((ms - now) / 60000), margin_minutes: Math.round((nextMs - ms) / 60000) };
    }),
    // a sweep slot with no room before the next long run is skipped, not squeezed in
    field_slots: nightNextFieldSlots(now).map(({ ms, hm }) => {
      const higher = nightNextLongSlotMs(ms);
      const room = Number.isFinite(higher) ? higher - ms : Infinity;
      const noRoom = room <= NIGHT_FIELD_MIN_MINUTES * 60000;
      return { time: hm, minutes_from_now: Math.round((ms - now) / 60000), no_room: noRoom,
        room_minutes: Number.isFinite(room) ? Math.round(room / 60000) : null };
    }),
  };
};
const NIGHT_FIELD_END = '20:00';
// Cairo wall clock -> absolute ms, so the job needs no timezone of its own
const cairoWallMs = (day, hm) => {
  const [y, mo, d] = String(day).split('-').map(Number);
  const [h, mi] = String(hm).split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi, 0);
  const off = (t) => {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(new Date(t));
    const o = {}; for (const x of parts) o[x.type] = x.value;
    return Date.UTC(+o.year, +o.month - 1, +o.day, (+o.hour) % 24, +o.minute, +o.second) - t;
  };
  let t = guess - off(guess);
  return guess - off(t);
};
// the day's targets: every offline modem, and every meter with a problem of any kind, once each
const nightFieldTargets = () => {
  fs.mkdirSync(NIGHT_DIR, { recursive: true });
  const gws = new Set(); const mtrs = []; const seenM = new Set();
  // what each target is here for: the order below is the priority the sweep follows
  const cats = { new_modems: 0, new_meter_rows: 0, offline_modems: 0, offline_meters: 0, problem_meters: 0 };
  const addM = (arr, cat) => { for (const x of (Array.isArray(arr) ? arr : [])) {
    const g = String((x && x.gwid) || '').trim(); const se = String((x && x.serial) || '').trim();
    if (!g || !se) continue; const k = g + '|' + se; if (seenM.has(k)) continue;
    seenM.add(k); mtrs.push({ gwid: g, serial: se, model: String((x && x.model) || ''), cat: cat || 'problem_meters' });
    if (cat && cats[cat] != null) cats[cat]++;
  } };
  try {
    const gw = legacyReadSurvey('night-survey-gateways.json') || {};
    for (const g of (Array.isArray(gw.gateways) ? gw.gateways : [])) if (String(g.status || '') === 'offline' && g.gwid) gws.add(String(g.gwid));
    cats.offline_modems = gws.size;
  } catch {}
  try {
    const fin = legacyReadSurvey('night-survey-final-readout.json') || {};
    addM(fin.meter_fault_list, 'problem_meters'); addM(fin.meters_offline_gateway_side_list, 'offline_meters'); addM(fin.meters_offline_modem_list, 'offline_meters');
  } catch {}
  if (!mtrs.length) { // no readout: the survey's own problem rows are the list
    const fl = fleetState();
    if (fl) for (const r of db.prepare("SELECT gwid, serial, model FROM fleet_meters WHERE run_id=? AND state='problem' ORDER BY gwid, serial").all(fl.id)) addM([{ gwid: r.gwid, serial: r.serial, model: r.model }]);
  }
  const day = nightCairoDay();
  // (1) the modems added today come first: a modem that appears today is checked today, not next month
  const newGws = []; const newMeters = [];
  try {
    const fp = path.join(LEGACY_DIR, day, 'new-modems.csv');
    if (fs.existsSync(fp)) {
      const rows = parseCsv(fs.readFileSync(fp, 'utf8'));
      const head = (rows[0] || []).map((h) => String(h).trim().toLowerCase());
      const gi = Math.max(0, head.indexOf('gateway name')); const si = head.indexOf('meter id');
      const seenG = new Set();
      for (const r of rows.slice(1)) {
        const g = String(r[gi] || '').trim().toUpperCase(); if (!g) continue;
        if (!seenG.has(g)) { seenG.add(g); newGws.push(g); }
        const se = si >= 0 ? String(r[si] || '').trim() : '';
        if (se) newMeters.push({ gwid: g, serial: se, model: '' });
      }
    }
  } catch (e) { console.error('new modems:', e.message); }
  cats.new_modems = newGws.length; cats.new_meter_rows = newMeters.length;
  // only a meter the modem itself lists with a model is swept: one it does not list can never be read, so asking
  // it is a wasted attempt every hour. The rest is kept as three lists for whoever can act on them.
  const sweep = mtrs.filter((m) => String(m.model || '').trim());
  const noModel = mtrs.filter((m) => !String(m.model || '').trim());
  // the sweep order: new modems and their meters, then the offline modems' meters, then the problem meters
  const rank = (m) => (m.cat === 'offline_meters' ? 1 : m.cat === 'problem_meters' ? 2 : 0);
  const ordered = newMeters.concat(sweep).sort((a, b) => rank(a) - rank(b));
  const orderedGws = Array.from(new Set(newGws.concat([...gws])));
  let excluded = [];
  try {
    const scope = legacyScope(new URLSearchParams('from=' + day + '&to=' + day), day) || { all: false, days: [day], from: day, to: day };
    excluded = nightFieldExcluded(noModel, legacySheetPlan('meter', scope, day));
  } catch { excluded = noModel.map((m) => ({ category: FIELD_EXCLUDED.none, gwid: String(m.gwid), serial: String(m.serial), building: '', unit: '', port: '', sheet_gateways: '' })); }
  const counts = { add_to_modem_config: 0, sheet_mapping: 0, not_in_sheet: 0, total: excluded.length };
  for (const x of excluded) {
    if (x.category === FIELD_EXCLUDED.add) counts.add_to_modem_config++;
    else if (x.category === FIELD_EXCLUDED.map) counts.sheet_mapping++;
    else counts.not_in_sheet++;
  }
  const payload = { generated_at: new Date().toISOString(), day,
    window_start_ms: Date.now(), deadline_ms: nightFieldDeadlineMs(),
    gateways: orderedGws, meters: ordered,
    priority: Object.assign({ order: ['new modems', 'offline modems', 'offline meters', 'online meters with problems'] }, cats),
    excluded: Object.assign({ generated_at: new Date().toISOString(), day }, counts) };
  const dest = path.join(NIGHT_DIR, 'field-targets.json');
  fs.writeFileSync(dest + '.part', JSON.stringify(payload)); fs.renameSync(dest + '.part', dest);
  // the excluded list, refreshed with every build so it can never describe an older day
  try {
    const ex = { generated_at: payload.generated_at, day, counts, rows: excluded };
    const ej = path.join(NIGHT_DIR, 'field-excluded.json');
    fs.writeFileSync(ej + '.part', JSON.stringify(ex)); fs.renameSync(ej + '.part', ej);
    const head = ['Category', 'Gateway', 'Building (name - number)', 'Meter serial', 'Meter unit', 'Sheet port', 'What the sheet says its gateway is'];
    const rows = [head].concat(excluded.map((x) => [x.category, x.gwid, x.building || 'not listed', x.serial, x.unit || 'not listed', x.port || 'not listed', x.sheet_gateways || 'not in the sheet']));
    const sums = [['Category', 'Meters'], [FIELD_EXCLUDED.add, counts.add_to_modem_config], [FIELD_EXCLUDED.map, counts.sheet_mapping], [FIELD_EXCLUDED.none, counts.not_in_sheet], ['Total', counts.total]];
    const buf = xlsxBuffer([{ name: 'Excluded meters', rtl: false, rows }, { name: 'Counts', rtl: false, rows: sums }]);
    const ef = path.join(NIGHT_DIR, 'field-excluded.xlsx');
    fs.writeFileSync(ef + '.part', buf); fs.renameSync(ef + '.part', ef);
  } catch (e) { console.error('excluded list:', e.message); }
  return { gateways: payload.gateways.length, meters: ordered.length, excluded: counts, priority: cats, day, file: dest };
};
const NIGHT_SLOTS = ['17:30', '20:30'];   // owner schedule 2026-12-08: twice a day, 17:30 and 20:30 Cairo
const nightSlotTable = () => { db.exec("CREATE TABLE IF NOT EXISTS night_slots(slot TEXT PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP)"); };
// A daily readout that has not run yet stays due for half an hour, so a field sweep that is still
// finishing can never swallow it: the sweep is stopped and the readout takes the slot.
const NIGHT_DAILY_GRACE_MINUTES = 30;
const nightDailyDue = () => {
  const day = nightCairoDay(); const now = Date.now();
  nightSlotTable();
  for (const hm of NIGHT_SLOTS) {
    const ms = cairoWallMs(day, hm);
    if (now < ms || now > ms + NIGHT_DAILY_GRACE_MINUTES * 60000) continue;
    if (!db.prepare('SELECT 1 FROM night_slots WHERE slot=?').get(day + ' ' + hm)) return hm;
  }
  return '';
};
// the retry (every day 21:00) and the full survey (every 48 hours, 23:00): each is due for 30 minutes from its slot, once
const nightExtraDue = () => {
  const day = nightCairoDay(); const now = Date.now(); nightSlotTable(); nightTable();
  const inWin = (hm) => { const ms = cairoWallMs(day, hm); return now >= ms && now <= ms + NIGHT_DAILY_GRACE_MINUTES * 60000; };
  if (inWin(NIGHT_SURVEY_SLOT) && !db.prepare('SELECT 1 FROM night_slots WHERE slot=?').get(day + ' ' + NIGHT_SURVEY_SLOT + ' survey')) {
    const last = db.prepare("SELECT started_at FROM night_runs WHERE mode='survey' AND status='done' ORDER BY id DESC LIMIT 1").get();
    const lastMs = last ? Date.parse(String(last.started_at).replace(' ', 'T') + 'Z') : 0;
    // 47h, not 48: a slot that starts a few minutes late must not push the next survey a whole day out
    if (!lastMs || now - lastMs >= (NIGHT_SURVEY_EVERY_HOURS - 1) * 3600000) return { mode: 'survey', slot: day + ' ' + NIGHT_SURVEY_SLOT + ' survey', hm: NIGHT_SURVEY_SLOT };
  }
  if (inWin(NIGHT_RETRY_SLOT) && !db.prepare('SELECT 1 FROM night_slots WHERE slot=?').get(day + ' ' + NIGHT_RETRY_SLOT + ' nightly'))
    return { mode: 'nightly', slot: day + ' ' + NIGHT_RETRY_SLOT + ' nightly', hm: NIGHT_RETRY_SLOT };
  return null;
};
// the slot that owns this minute: the daily readout first, then the survey or the retry when due, then a field slot
const nightDueSlot = () => {
  const day = nightCairoDay();
  const dailySlot = nightDailyDue();
  if (dailySlot) return { mode: 'daily', hm: dailySlot, prio: NIGHT_PRIORITY.daily, slot: day + ' ' + dailySlot };
  const extra = nightExtraDue();
  if (extra) return { mode: extra.mode, hm: extra.hm, prio: nightPrio(extra.mode), slot: extra.slot };
  const hm = nightCairoHM();
  if (NIGHT_FIELD_SLOTS.includes(hm)) return { mode: 'field', hm, prio: NIGHT_PRIORITY.field, slot: day + ' ' + hm + ' field' };
  return null;
};
const nightSkipSlot = (due, why) => {
  nightSlotTable();
  // the slot is consumed: a skipped slot does not come back inside its window
  try { db.prepare('INSERT OR IGNORE INTO night_slots(slot) VALUES(?)').run(due.slot); } catch {}
  console.log('skipped the ' + due.hm + ' ' + due.mode + ' slot: ' + why);
};
const nightTick = () => {
  try {
    nightMarkStale();
    const due = nightDueSlot();
    if (!due) return;
    // a field sweep that cannot fit before the next run that outranks it is skipped, not squeezed in
    if (due.mode === 'field') {
      const nextHigher = nightNextLongSlotMs();
      if (Number.isFinite(nextHigher) && nextHigher - Date.now() <= NIGHT_FIELD_MIN_MINUTES * 60000) {
        nightSkipSlot(due, 'the next long run is less than ' + NIGHT_FIELD_MIN_MINUTES + ' minutes away');
        return;
      }
    }
    const live = nightState.running ? nightState.mode : ((nightLiveRun() || {}).mode || '');
    if (live) {
      if (nightPrio(live) > due.prio) {
        // the due slot outranks the live run: the run is stopped so the slot can start on time
        if (nightState.running && nightState.child) {
          try { nightState.child.kill('SIGTERM'); console.log('stopped the ' + live + ' run so the ' + due.mode + ' slot can start'); } catch {}
          setTimeout(() => { try { nightTick(); } catch {} }, 20000);
        }
        // a run held by another process cannot be stopped from here: the slot waits for its window instead
        return;
      }
      // never two runs at once: a slot of the same or lower priority than the live run is skipped
      nightSkipSlot(due, 'a ' + live + ' run is live');
      return;
    }
    if (due.mode === 'field') {
      try { const t = nightFieldTargets(); console.log('field targets: ' + t.gateways + ' offline modems, ' + t.meters + ' problem meters'); }
      catch (e) { console.error('nightTick targets:', e.message); }
    }
    nightSlotTable();
    if (db.prepare('SELECT 1 FROM night_slots WHERE slot=?').get(due.slot)) return;
    db.prepare('INSERT INTO night_slots(slot) VALUES(?)').run(due.slot);
    const r = nightStart(due.mode, 'schedule ' + due.hm);
    if (r.error) console.error('scheduled ' + due.mode + ' did not start:', r.error, r.note || '');
  } catch (e) { console.error('nightTick:', e.message); }
};

const MODEM_BLD = new Map();
const legacySheetStamp = (days, key) => days.map((d) => { try { const st = fs.statSync(path.join(legacyDir(d), LEGACY_FILES[key])); return st.size + ':' + st.mtimeMs; } catch { return '-'; } }).join(',');
const legacyModemBuildings = (plan) => {
  const ck = plan.days.join(',') + '|' + plan.key + '|' + legacySheetStamp(plan.days, plan.key);
  if (MODEM_BLD.has(ck)) return MODEM_BLD.get(ck);
  const head = legacySheetHead(plan.days, plan.key);
  const ix = (n) => head.cols.findIndex((x) => String(x).toLowerCase() === n.toLowerCase());
  const iModem = ix('Gateway Name (Modem)'); const iBuild = ix('Building Number');
  const map = new Map();
  if (iModem >= 0 && iBuild >= 0) for (const r of legacySheetRows(plan.days, plan.key, plan.from, plan.to)) {
    const m = String(r[iModem] || '').trim(); const b = String(r[iBuild] || '').trim();
    if (!m || !b) continue; const set = map.get(m) || new Set(); set.add(b); map.set(m, set);
  }
  if (MODEM_BLD.size > 4) MODEM_BLD.clear();
  MODEM_BLD.set(ck, map); return map;
};
const legacyMeterRows = (plan) => {
  const rep = legacyReadSurvey('night-survey.json');
  const gw = legacyReadSurvey('night-survey-gateways.json');
  const p1 = legacyReadSurvey('night-survey-meter-pass1.json');
  const dl = legacyReadSurvey('night-survey-meter-pass2-delta.json');
  const bmap = plan.days.length ? legacyModemBuildings(plan) : new Map();
  const models = new Map();
  for (const w of (p1 && p1.worst_meters) || []) if (w && w.serial) models.set(String(w.serial), w);
  // the final readout is the owner's last word on which meters are really bad: one row per meter that failed on a modem that did answer
  const fin = legacyReadSurvey('night-survey-final-readout.json');
  const finalList = fin && Array.isArray(fin.meter_fault_list) ? fin.meter_fault_list : null;
  const deadGw = new Set(fin && Array.isArray(fin.offline_modem_list) ? fin.offline_modem_list.map(String)
    : (fin && Array.isArray(fin.gateway_fault_list) ? fin.gateway_fault_list.map(String) : []));
  const bad = new Map(); const badRows = [];
  // the survey keeps the meter's own wording (result + detail) next to the final fault list
  const det = new Map();
  if (dl && Array.isArray(dl.still_bad)) for (const x of dl.still_bad) det.set(String(x.gwid) + '|' + String(x.serial), { result: String(x.result || ''), detail: String(x.detail || '') });
  if (finalList) for (const x of finalList) {
    const bs = [...(bmap.get(String(x.gwid)) || [])];
    const d2 = det.get(String(x.gwid) + '|' + String(x.serial)) || { result: 'timeout', detail: '' };
    bad.set(String(x.gwid) + '|' + String(x.serial), d2.detail || 'meter_no_reply_3');
    badRows.push({ gwid: String(x.gwid || ''), building: bs[0] || '', more_buildings: Math.max(0, bs.length - 1),
      serial: String(x.serial || ''), model: String(x.model || ''), problem: 'meter_no_reply_3', result: d2.result, detail: d2.detail, kind: 'meter', at: '' });
  } else if (dl && Array.isArray(dl.still_bad)) for (const x of dl.still_bad) {
    const w = models.get(String(x.serial)) || {};
    const prob = String(x.detail || w.detail || x.result || '');
    bad.set(String(x.gwid) + '|' + String(x.serial), prob);
    const bs = [...(bmap.get(String(x.gwid)) || [])];
    badRows.push({ gwid: String(x.gwid || ''), building: bs[0] || '', more_buildings: Math.max(0, bs.length - 1),
      serial: String(x.serial || ''), model: String(w.model || ''), problem: prob, at: '' });
  }
  const rows = [];
  if (gw && Array.isArray(gw.gateways)) for (const g of gw.gateways) {
    const bs = [...(bmap.get(String(g.gwid)) || [])];
    const gwOffline = String(g.status || '') === 'offline';
    for (const m of (g.meters || [])) {
      const serial = String(m.serial || m.meter || '');
      const bk = String(g.gwid) + '|' + serial;
      const dead = gwOffline || deadGw.has(String(g.gwid));
      const prob = bad.has(bk) ? bad.get(bk) : (dead ? 'gateway_no_reply' : '');
      const st = (bad.has(bk) || dead) ? 'offline' : 'online';
      const dd = det.get(bk) || null;
      rows.push({ gwid: String(g.gwid || ''), building: bs[0] || '', more_buildings: Math.max(0, bs.length - 1), serial,
        model: String(m.model || (models.get(serial) || {}).model || ''), status: st, problem: prob,
        result: dd ? dd.result : (dead ? String(g.note || '') : ''), detail: dd ? dd.detail : '',
        kind: bad.has(bk) ? 'meter' : (dead ? 'gateway' : ''), at: String(m.device_at || m.ts || '') });
    }
  }
  const badByGw = new Map();
  if (finalList) { for (const x of finalList) badByGw.set(String(x.gwid), (badByGw.get(String(x.gwid)) || 0) + 1);
    for (const g2 of deadGw) if (!badByGw.has(g2)) badByGw.set(g2, 0); }
  else for (const x of (dl && Array.isArray(dl.still_bad)) ? dl.still_bad : []) badByGw.set(String(x.gwid), (badByGw.get(String(x.gwid)) || 0) + 1);
  const totals = finalList ? { total: Number(fin.meters_total) || rows.length, online: fin.meters_online == null ? null : Number(fin.meters_online),
    offline: fin.meters_offline == null ? null : Number(fin.meters_offline), problem: finalList.length,
    gw_problem: new Set([...finalList.map((x) => String(x.gwid)), ...deadGw]).size,
    offline_dead: Number(fin.meters_offline_gateway_side) || 0, dead_gateways: Number(fin.meters_offline_gateway_side_gateways) || 0 }
    : dl ? { total: Number(dl.total) || rows.length, online: dl.final_answered == null ? null : Number(dl.final_answered),
    offline: (Number(dl.total) || 0) - (Number(dl.final_answered) || 0), problem: Array.isArray(dl.still_bad) ? dl.still_bad.length : null,
    gw_problem: dl.gateways_still_bad == null ? null : Number(dl.gateways_still_bad) } : null;
  return { rows, badRows, totals, badByGw, at: rep ? String(rep.generated_at || '') : '' };
};
const MODEM_CNT = new Map();
const legacyModemMeterCounts = (plan) => {
  const ck = plan.days.join(',') + '|' + plan.key + '|' + legacySheetStamp(plan.days, plan.key);
  if (MODEM_CNT.has(ck)) return MODEM_CNT.get(ck);
  const head = legacySheetHead(plan.days, plan.key);
  const iModem = head.cols.findIndex((x) => String(x).toLowerCase() === 'gateway name (modem)');
  const map = new Map();
  if (iModem >= 0) for (const r of legacySheetRows(plan.days, plan.key, plan.from, plan.to)) {
    const m = String(r[iModem] || '').trim(); if (!m) continue; map.set(m, (map.get(m) || 0) + 1);
  }
  if (MODEM_CNT.size > 4) MODEM_CNT.clear();
  MODEM_CNT.set(ck, map); return map;
};

const legacyCacheId = (days, from, to) => {
  const h = crypto.createHash('sha1'); h.update(from + '|' + to);
  for (const d of days) for (const f of Object.values(LEGACY_FILES)) { try { const st = fs.statSync(path.join(legacyDir(d), f)); h.update(d + '|' + f + '|' + st.size + '|' + Math.floor(st.mtimeMs)); } catch { h.update(d + '|' + f + '|-'); } }
  return h.digest('hex').slice(0, 16);
};
const legacyCachePath = (id, ext) => { fs.mkdirSync(LEGACY_CACHE, { recursive: true }); return path.join(LEGACY_CACHE, id + '.' + ext); };
// "الكل" (no date chosen) reads the full reference files when the pipeline uploaded them; a day or a period reads the day files
const LEGACY_ALL_FROM = '0000-01-01'; const LEGACY_ALL_TO = '9999-12-31';
const legacyScope = (q, day) => {
  if (String(q.get('all') || '') === '1') return { all: true, days: legacyDays(), from: LEGACY_ALL_FROM, to: LEGACY_ALL_TO };
  const from = legacyDay(q.get('from')); const to = legacyDay(q.get('to')) || from;
  if (!from || !to || from > to) return null;
  return { all: false, days: legacyPeriodDays(from, to, day), from, to };
};
// where one sheet's rows come from for this scope
const legacySheetPlan = (key, scope, day) => {
  if (!scope.all) return { days: scope.days, key, from: scope.from, to: scope.to };
  const b = legacyRangeBase(day); const alt = key + '_all';
  if (b && LEGACY_FILES[alt] && fs.existsSync(path.join(legacyDir(b), LEGACY_FILES[alt]))) return { days: [b], key: alt, from: LEGACY_ALL_FROM, to: LEGACY_ALL_TO };
  return { days: scope.days, key, from: LEGACY_ALL_FROM, to: LEGACY_ALL_TO };
};
// the sheet list is part of the cache key, so adding a sheet never serves an older workbook or count
const LEGACY_SHEETS_SIG = LEGACY_SHEETS_META.map((x) => x[0]).join('+');
const legacyScopeId = (scope, day) => {
  // the files' own size and mtime are part of the key: a day re-uploaded by the pipeline never serves the old counts or workbook
  const h = crypto.createHash('sha1');
  h.update(LEGACY_SHEETS_SIG + '|' + (scope.all ? 'all' : scope.days.join(',') + '|' + scope.from + '|' + scope.to));
  for (const d of scope.days) for (const f of Object.values(LEGACY_FILES)) {
    try { const st = fs.statSync(path.join(legacyDir(d), f)); h.update(d + f + st.size + '|' + Math.floor(st.mtimeMs) + '|'); } catch { h.update(d + f + '-|'); }
  }
  h.update('|' + (day || ''));
  return h.digest('hex').slice(0, 16);
};
// counts per sheet for a period; kept next to the workbook so a repeat view does not re-read the files
const legacyScopeCounts = (scope, day) => {
  const id = legacyScopeId(scope, day); const cp = legacyCachePath(id, 'json');
  try { const c = JSON.parse(fs.readFileSync(cp, 'utf8')); if (c && c.sheets && Object.keys(c.sheets).length === LEGACY_SHEETS_META.length) return c; } catch {}
  const out = { id, all: !!scope.all, from: scope.from, to: scope.to, days: scope.days, sheets: {} };
  for (const [k] of LEGACY_SHEETS_META) {
    const p = legacySheetPlan(k, scope, day); const head = legacySheetHead(p.days, p.key);
    const dated = head.cols.length ? legacyDateIdx(head.cols) : -1;
    out.sheets[k] = { rows: legacyCountRows(p.days, p.key, p.from, p.to), dateCol: dated >= 0 ? head.cols[dated] : '', day: head.day, full: p.key !== k };
  }
  try { fs.writeFileSync(cp, JSON.stringify(out)); } catch {}
  return out;
};
const legacyWorkbookFiles = (scope, day) => LEGACY_SHEETS_META.map(([k, name]) => { const p = legacySheetPlan(k, scope, day); return { name, cols: legacySheetHead(p.days, p.key).cols, rows: legacySheetRows(p.days, p.key, p.from, p.to), rtl: false }; });
const legacyWorkbookParts = (sheets) => [
  { name: '[Content_Types].xml', chunks: (function* () { yield '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + sheets.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') + '</Types>'; })() },
  { name: '_rels/.rels', chunks: (function* () { yield '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'; })() },
  { name: 'xl/workbook.xml', chunks: (function* () { yield '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets.map((s, i) => '<sheet name="' + XLSX_ESC(s.name).slice(0, 31) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>'; })() },
  { name: 'xl/_rels/workbook.xml.rels', chunks: (function* () { yield '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') + '</Relationships>'; })() },
  ...sheets.map((s, i) => ({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', chunks: sheetChunks(s) })),
];
// one workbook per period, cached on disk; the first build streams straight to the client
const LEGACY_BUILDING = new Set();
async function legacyWriteWorkbook(out, sheets) { await zipWrite(out, legacyWorkbookParts(sheets)); }
const legacyPeriodFile = async (scope, day) => {
  const id = legacyScopeId(scope, day); const cp = legacyCachePath(id, 'xlsx');
  if (fs.existsSync(cp)) return cp;
  const sheets = legacyWorkbookFiles(scope, day);
  if (!sheets.some((s) => s.cols.length)) return '';
  const tmp = cp + '.' + process.pid + '.part';
  const ws = fs.createWriteStream(tmp);
  try {
    const out = { write: (b) => ws.write(b) };
    await legacyWriteWorkbook(out, sheets);
    ws.end(); await new Promise((r) => ws.once('close', r));
    fs.renameSync(tmp, cp);
  } catch (e) { try { ws.destroy(); } catch {} try { fs.unlinkSync(tmp); } catch {} throw e; }
  return cp;
};
const legacyWarmWorkbook = (scope, day) => {
  const id = legacyScopeId(scope, day); if (LEGACY_BUILDING.has(id)) return;
  const cp = legacyCachePath(id, 'xlsx'); if (fs.existsSync(cp)) return;
  LEGACY_BUILDING.add(id);
  legacyPeriodFile(scope, day).catch((e) => console.error('legacy warm failed:', e.message)).finally(() => LEGACY_BUILDING.delete(id));
};
const LEGACY_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const legacyRangeName = (scope, day) => scope.all ? 'legacy-modems-all-' + (day || legacyLatest()).replace(/-/g, '') + '.xlsx' : 'legacy-modems-' + scope.from.replace(/-/g, '') + '-' + scope.to.replace(/-/g, '') + '.xlsx';
// answers immediately, then streams the workbook: a slow build never looks like a dead request to the proxy
const legacySendWorkbook = async (res, scope, day) => {
  const id = legacyScopeId(scope, day); const cp = legacyCachePath(id, 'xlsx');
  const head = { 'Content-Type': LEGACY_XLSX, 'Content-Disposition': 'attachment; filename="' + legacyRangeName(scope, day) + '"', 'Cache-Control': 'no-store' };
  if (fs.existsSync(cp)) { res.writeHead(200, Object.assign({ 'Content-Length': fs.statSync(cp).size }, head)); return fs.createReadStream(cp).pipe(res); }
  const sheets = legacyWorkbookFiles(scope, day);
  if (!sheets.some((s) => s.cols.length)) return json(res, 404, { error: 'مفيش ملفات في الفترة دي' });
  res.writeHead(200, head);
  const tmp = cp + '.' + process.pid + '.' + Date.now() + '.part';
  const ws = fs.createWriteStream(tmp); const pt = new PassThrough();
  let aborted = false; res.on('close', () => { if (!res.writableFinished) aborted = true; });
  pt.pipe(res); pt.pipe(ws);
  try {
    await legacyWriteWorkbook(pt, sheets);
    pt.end();
    await new Promise((r) => ws.once('close', r));
    if (aborted) { try { fs.unlinkSync(tmp); } catch {} } else fs.renameSync(tmp, cp);
  } catch (e) {
    console.error('legacy range build failed:', e.message);
    try { pt.destroy(); ws.destroy(); } catch {}
    try { fs.unlinkSync(tmp); } catch {}
    try { res.destroy(); } catch {}
  }
};
// an older build kept one flat set of files in the legacy folder: move it into its dated folder once
const migrateLegacyFlat = () => { try {
  if (legacyDays().length) return;
  if (!Object.values(LEGACY_FILES).some((f) => fs.existsSync(path.join(LEGACY_DIR, f)))) return;
  let old = null; try { old = JSON.parse(fs.readFileSync(path.join(LEGACY_DIR, 'meta.json'), 'utf8')); } catch {}
  const day = legacyDay(old && old.built_at) || cairoDay(); const d = path.join(LEGACY_DIR, day); fs.mkdirSync(d, { recursive: true });
  for (const f of [...Object.values(LEGACY_FILES), 'meta.json']) { const src = path.join(LEGACY_DIR, f); if (fs.existsSync(src)) fs.renameSync(src, path.join(d, f)); }
  console.log('legacy: moved the flat upload into ' + day);
} catch (e) { console.error('legacy migrate failed:', e.message); } };
const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
// Adds a column; only the harmless "already exists" error is ignored, anything else is logged.
function addCol(sql) { try { db.exec(sql); } catch (e) { if (!/duplicate column/i.test(String(e.message))) console.error('schema change failed:', sql, e.message); } }
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, role TEXT NOT NULL DEFAULT 'viewer', pass TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reports(date TEXT PRIMARY KEY, json TEXT NOT NULL, updated TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS shipments(date TEXT NOT NULL, id TEXT, amount REAL, serial TEXT, unit TEXT, problem TEXT, sdate TEXT);
CREATE INDEX IF NOT EXISTS shipments_dp ON shipments(date, problem);
CREATE TABLE IF NOT EXISTS visits(serial TEXT PRIMARY KEY, resolved INTEGER, visited TEXT, problem TEXT, shipments INTEGER, note TEXT, updated TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS charts(id INTEGER PRIMARY KEY, title TEXT NOT NULL, config TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0);
`);

addCol('ALTER TABLE shipments ADD COLUMN sdate TEXT');
addCol('ALTER TABLE visits ADD COLUMN reason TEXT');
db.exec('CREATE TABLE IF NOT EXISTS shipment_status(date TEXT, id TEXT, status TEXT, done INTEGER NOT NULL DEFAULT 0, by_user TEXT, updated TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(date,id))');
addCol("ALTER TABLE shipment_status ADD COLUMN state TEXT NOT NULL DEFAULT 'progress'");
addCol('ALTER TABLE shipment_status ADD COLUMN note TEXT');
addCol('ALTER TABLE shipment_status ADD COLUMN extra TEXT');
addCol('ALTER TABLE users ADD COLUMN photo TEXT');
addCol('ALTER TABLE shipment_status ADD COLUMN closed INTEGER DEFAULT 0');
addCol('ALTER TABLE shipment_status ADD COLUMN resolved_at TEXT');
addCol('ALTER TABLE visits ADD COLUMN manual INTEGER NOT NULL DEFAULT 0');
addCol('ALTER TABLE visits ADD COLUMN prev TEXT');
addCol('ALTER TABLE visits ADD COLUMN by_user TEXT');
addCol('ALTER TABLE users ADD COLUMN pw_set INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE TABLE IF NOT EXISTS proj_ship_status(project TEXT NOT NULL, id TEXT NOT NULL, serial TEXT NOT NULL, state TEXT NOT NULL, reason TEXT, by_user TEXT, updated TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(project, id))');
db.exec('CREATE TABLE IF NOT EXISTS proj_auto(project TEXT NOT NULL, id TEXT NOT NULL, serial TEXT, prev_state TEXT, prev_reason TEXT, prev_by TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(project, id))');
db.exec("CREATE TABLE IF NOT EXISTS pull_requests(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, by_user TEXT, status TEXT NOT NULL DEFAULT 'pending', done_at TEXT, note TEXT)");
db.exec("CREATE TABLE IF NOT EXISTS legacy_requests(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, by_user TEXT, status TEXT NOT NULL DEFAULT 'pending', done_at TEXT, note TEXT)");
db.exec('CREATE TABLE IF NOT EXISTS pulls(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, date TEXT, rows INTEGER, meters INTEGER, added INTEGER, removed INTEGER, source TEXT, status TEXT, note TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS water_problems(serial TEXT PRIMARY KEY, problem TEXT NOT NULL, status TEXT NOT NULL DEFAULT \'open\', updated TEXT, source TEXT, imported_at TEXT DEFAULT CURRENT_TIMESTAMP)');
db.exec('CREATE TABLE IF NOT EXISTS problem_map(serial TEXT PRIMARY KEY, problem TEXT NOT NULL)');
db.exec(`CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, actor TEXT, action TEXT, entity TEXT, key TEXT, old TEXT, new TEXT);
CREATE INDEX IF NOT EXISTS audit_key ON audit(entity, key);
CREATE TABLE IF NOT EXISTS recharges(id TEXT PRIMARY KEY, serial TEXT, unit TEXT, amount REAL, tx TEXT, recharged TEXT, docstatus INTEGER, first_seen TEXT, last_seen TEXT, gone INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS recharges_serial ON recharges(serial);
CREATE TABLE IF NOT EXISTS recharge_events(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, rid TEXT, serial TEXT, event TEXT, old TEXT, new TEXT);
CREATE INDEX IF NOT EXISTS recharge_events_serial ON recharge_events(serial);`);
// one-time log cleanup (2026-11-30): drop my test rejected row and my earlier duplicate no-op test pull (keeps the latest = puller's) so the log shows real pulls only
if (!db.prepare("SELECT 1 FROM settings WHERE k='pulls_clean_1'").get()) {
  db.exec("DELETE FROM pulls WHERE status='rejected'; DELETE FROM pulls WHERE status='ok' AND source='erp-puller' AND added=0 AND removed=0 AND EXISTS (SELECT 1 FROM pulls p2 WHERE p2.id>pulls.id AND p2.date=pulls.date AND p2.rows=pulls.rows AND p2.meters=pulls.meters AND p2.source='erp-puller' AND p2.status='ok'); INSERT OR REPLACE INTO settings(k,v) VALUES('pulls_clean_1','1');");
}
// one-time log cleanup 2: my two test rows (source 'erp-puller:bogus' and 'zzz') are not real pulls
if (!db.prepare("SELECT 1 FROM settings WHERE k='pulls_clean_2'").get()) { db.exec("DELETE FROM pulls WHERE source IN ('erp-puller:bogus','zzz'); INSERT OR REPLACE INTO settings(k,v) VALUES('pulls_clean_2','1');"); }
db.exec(`CREATE TABLE IF NOT EXISTS proj_rows(project TEXT NOT NULL, day TEXT NOT NULL, id TEXT NOT NULL, serial TEXT, unit TEXT, amount REAL, docstatus INTEGER, recharged TEXT, tx TEXT, problem INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(project, day, id));
CREATE INDEX IF NOT EXISTS proj_rows_serial ON proj_rows(project, day, serial);
CREATE TABLE IF NOT EXISTS proj_problems(project TEXT NOT NULL, serial TEXT NOT NULL, reason TEXT, resolved INTEGER NOT NULL DEFAULT 0, by_user TEXT, updated TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(project, serial));`);
// uploaded meter/problem lists per project: one row per upload batch, one row per meter. Additive only: no other table reads these.
db.exec(`CREATE TABLE IF NOT EXISTS proj_uploads(id INTEGER PRIMARY KEY, project TEXT NOT NULL, at TEXT DEFAULT CURRENT_TIMESTAMP, by_user TEXT, filename TEXT, fmt TEXT, headers TEXT, rows INTEGER NOT NULL DEFAULT 0, problems INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS proj_uploads_p ON proj_uploads(project);
CREATE TABLE IF NOT EXISTS proj_upload_rows(id INTEGER PRIMARY KEY, upload_id INTEGER NOT NULL, project TEXT NOT NULL, serial TEXT, modem TEXT, problem TEXT, problem_label TEXT, note TEXT, row_no INTEGER);
CREATE INDEX IF NOT EXISTS proj_upload_rows_u ON proj_upload_rows(upload_id);
CREATE INDEX IF NOT EXISTS proj_upload_rows_p ON proj_upload_rows(project, problem);`);
addCol('ALTER TABLE proj_upload_rows ADD COLUMN problem_label TEXT');
// one time: put back the wording he actually supplied, for every row an earlier build had translated
try {
  db.exec('CREATE TABLE IF NOT EXISTS label_fix(id INTEGER PRIMARY KEY, at TEXT, upload_rows INTEGER, water INTEGER, proj INTEGER)');
  if (!db.prepare('SELECT id FROM label_fix LIMIT 1').get()) {
    const a = db.prepare("UPDATE proj_upload_rows SET problem_label=problem WHERE COALESCE(problem_label,'')<>COALESCE(problem,'')").run();
    const b = db.prepare("UPDATE water_problems SET problem=problem_raw WHERE COALESCE(problem_raw,'')<>'' AND COALESCE(problem,'')<>COALESCE(problem_raw,'')").run();
    const c = db.prepare("UPDATE proj_problems SET reason=reason_raw WHERE COALESCE(reason_raw,'')<>'' AND COALESCE(reason,'')<>COALESCE(reason_raw,'')").run();
    db.prepare('INSERT INTO label_fix(at,upload_rows,water,proj) VALUES(?,?,?,?)').run(new Date().toISOString().slice(0, 19).replace('T', ' '), a.changes, b.changes, c.changes);
    console.log('label restore:', a.changes, 'upload rows,', b.changes, 'water,', c.changes, 'project problems');
  }
} catch (e) { console.error('label restore failed:', e.message); }
addCol('ALTER TABLE proj_rows ADD COLUMN meter TEXT');
// An upload writes the status onto the meter itself (proj_problems for the electric projects, water_problems for
// Gardenia Water) so the project's meters screen shows it. Every change is recorded so deleting the batch puts the
// meter back exactly as it was.
addCol('ALTER TABLE proj_problems ADD COLUMN reason_raw TEXT');
addCol('ALTER TABLE proj_problems ADD COLUMN src_upload INTEGER');
addCol('ALTER TABLE water_problems ADD COLUMN problem_raw TEXT');
addCol('ALTER TABLE proj_uploads ADD COLUMN matched INTEGER');
addCol('ALTER TABLE proj_uploads ADD COLUMN unmatched INTEGER');
db.exec(`CREATE TABLE IF NOT EXISTS proj_upload_applied(upload_id INTEGER NOT NULL, project TEXT NOT NULL, skey TEXT NOT NULL, serial TEXT, had INTEGER NOT NULL, prev_reason TEXT, prev_raw TEXT, prev_resolved INTEGER, prev_solved TEXT, prev_by TEXT, prev_updated TEXT, prev_status TEXT, applied TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(upload_id, project, skey))`);
// every serial that belongs to a project, keyed so a typed number finds it with or without leading zeros (and SEE... by its digits)
function uploadSerialIndex(pk) {
  const idx = new Map();
  const push = (v) => { const x = serialPlain(v); if (!x) return; const k = serialKey(pk, x); if (!idx.has(k)) idx.set(k, x); const d = x.replace(/[^0-9]/g, ''); if (d && !idx.has('#' + d)) idx.set('#' + d, x); };
  try { for (const r of db.prepare("SELECT DISTINCT serial FROM proj_rows WHERE project=? AND serial IS NOT NULL AND serial<>''").all(pk)) push(r.serial); } catch {}
  try { for (const r of db.prepare('SELECT serial FROM proj_meter_ref WHERE project=?').all(pk)) push(r.serial); } catch {}
  try { for (const r of db.prepare('SELECT serial FROM proj_problems WHERE project=?').all(pk)) push(r.serial); } catch {}
  if (pk === 'water') {
    try { for (const r of db.prepare('SELECT serial FROM water_problems').all()) push(r.serial); } catch {}
    try { for (const r of db.prepare("SELECT DISTINCT serial FROM shipments WHERE serial IS NOT NULL AND serial<>''").all()) push(r.serial); } catch {}
  }
  return idx;
}
function uploadSerialFind(pk, idx, typed) {
  const v = serialPlain(typed); if (!v) return null;
  const k = serialKey(pk, v); if (idx.has(k)) return idx.get(k);
  const d = v.replace(/[^0-9]/g, ''); if (d && idx.has('#' + d)) return idx.get('#' + d);
  return null;
}
function applyUploadStatus(pk, uploadId, records, by) {
  const idx = uploadSerialIndex(pk); const seen = new Map(); let matched = 0, unmatched = 0;
  for (const r of records) {
    const sr = uploadSerialFind(pk, idx, r.serial);
    if (!sr) { unmatched++; continue; }
    matched++; if (!seen.has(sr)) seen.set(sr, { label: statusLabel(r.problem) || '', raw: String(r.problem == null ? '' : r.problem) });
  }
  const insA = db.prepare('INSERT OR REPLACE INTO proj_upload_applied(upload_id,project,skey,serial,had,prev_reason,prev_raw,prev_resolved,prev_solved,prev_by,prev_updated,prev_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  for (const [sr, v] of seen) {
    const skey = serialKey(pk, sr);
    if (pk === 'water') {
      const p = db.prepare('SELECT problem, problem_raw, status, updated, source FROM water_problems WHERE serial=?').get(sr);
      insA.run(uploadId, pk, skey, sr, p ? 1 : 0, p ? p.problem : null, p ? (p.problem_raw || null) : null, null, null, p ? (p.source || null) : null, p ? (p.updated || null) : null, p ? (p.status || null) : null);
      db.prepare("INSERT INTO water_problems(serial,problem,problem_raw,status,updated,source) VALUES(?,?,?,'open',?,?) ON CONFLICT(serial) DO UPDATE SET problem=excluded.problem, problem_raw=excluded.problem_raw, status='open', updated=excluded.updated, source=excluded.source")
        .run(sr, v.label || v.raw, v.raw || null, now, 'upload #' + uploadId);
    } else {
      const p = db.prepare('SELECT reason, reason_raw, resolved, solved_reason, by_user, updated FROM proj_problems WHERE project=? AND serial=?').get(pk, sr);
      insA.run(uploadId, pk, skey, sr, p ? 1 : 0, p ? p.reason : null, p ? (p.reason_raw || null) : null, p ? (p.resolved ? 1 : 0) : null, p ? (p.solved_reason || null) : null, p ? (p.by_user || null) : null, p ? (p.updated || null) : null, null);
      db.prepare('INSERT INTO proj_problems(project,serial,reason,reason_raw,resolved,by_user,updated,src_upload) VALUES(?,?,?,?,0,?,?,?) ON CONFLICT(project,serial) DO UPDATE SET reason=excluded.reason, reason_raw=excluded.reason_raw, resolved=0, by_user=excluded.by_user, updated=excluded.updated, src_upload=excluded.src_upload')
        .run(pk, sr, v.label || v.raw, v.raw || null, by, now, uploadId);
    }
  }
  return { matched, unmatched, meters: seen.size };
}
function undoUploadStatus(uploadId) {
  const rows = db.prepare('SELECT * FROM proj_upload_applied WHERE upload_id=?').all(uploadId);
  for (const a of rows) {
    if (a.project === 'water') {
      if (a.had) db.prepare('UPDATE water_problems SET problem=?, problem_raw=?, status=?, updated=?, source=? WHERE serial=?').run(a.prev_reason, a.prev_raw, a.prev_status, a.prev_updated, a.prev_by, a.serial);
      else db.prepare('DELETE FROM water_problems WHERE serial=?').run(a.serial);
    } else if (a.had) {
      db.prepare('UPDATE proj_problems SET reason=?, reason_raw=?, resolved=?, solved_reason=?, by_user=?, updated=?, src_upload=NULL WHERE project=? AND serial=?').run(a.prev_reason, a.prev_raw, a.prev_resolved, a.prev_solved, a.prev_by, a.prev_updated, a.project, a.serial);
    } else {
      db.prepare('DELETE FROM proj_problems WHERE project=? AND serial=?').run(a.project, a.serial);
    }
  }
  db.prepare('DELETE FROM proj_upload_applied WHERE upload_id=?').run(uploadId);
  return rows.length;
}
db.exec(`CREATE TABLE IF NOT EXISTS solved_shipments(project TEXT NOT NULL, id TEXT NOT NULL, serial TEXT, unit TEXT, amount REAL, tx TEXT, solved_at TEXT, day TEXT, reopened_at TEXT, PRIMARY KEY(project, id));`);
// Rule: a shipment present in the previous pull of the SAME project and gone from the new one = recharged = solved (history kept in audit)
function markSolved(project, prevRows, newIds, day) {
  const now = new Date().toISOString().slice(0, 16).replace('T', ' '); let solved = 0, reopened = 0;
  const up = db.prepare('INSERT INTO solved_shipments(project,id,serial,unit,amount,tx,solved_at,day,reopened_at) VALUES(?,?,?,?,?,?,?,?,NULL) ON CONFLICT(project,id) DO UPDATE SET solved_at=COALESCE(CASE WHEN solved_shipments.reopened_at IS NULL THEN solved_shipments.solved_at END, excluded.solved_at), day=CASE WHEN solved_shipments.reopened_at IS NULL THEN solved_shipments.day ELSE excluded.day END, reopened_at=NULL');
  const alreadySolved = db.prepare('SELECT 1 FROM solved_shipments WHERE project=? AND id=? AND reopened_at IS NULL');
  db.exec('BEGIN');
  try {
    for (const r of prevRows) if (!newIds.has(r.id)) { const wasSolved = !!alreadySolved.get(project, r.id); up.run(project, r.id, r.serial || '', r.unit || '', r.amount == null ? null : Number(r.amount), r.tx || '', now, day); audit('erp-puller', 'pull-removed', 'shipment', project + ':' + r.id, { state: 'in previous pull' }, { state: 'solved', meter: r.serial || '' }); if (!wasSolved) solved++; }
    for (const g of db.prepare('SELECT id, serial FROM solved_shipments WHERE project=? AND reopened_at IS NULL').all(project)) if (newIds.has(g.id)) { db.prepare('UPDATE solved_shipments SET reopened_at=? WHERE project=? AND id=?').run(now, project, g.id); audit('erp-puller', 'pull-reappeared', 'shipment', project + ':' + g.id, { state: 'solved' }, { state: 'back in pull', meter: g.serial || '' }); reopened++; }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); console.error('markSolved failed', e.message); }
  return { solved, reopened };
}
// Electricity: a shipment that disappeared from the pull is SOLVED with reason "Modem offline" (same rule as water). If it was already solved by a person it is left alone.
// What the shipment was before is kept in proj_auto, so when it comes back in a later pull it returns to exactly that state.
function autoSolveElec(proj, day, noReason) {
  const REASON = noReason ? '' : 'Modem offline'; // noReason: the puller says this pull's disappeared shipments were shipped (Success, no reason). Default stays Modem offline.
  const touched = new Set();
  const hasRow = db.prepare('SELECT 1 FROM proj_rows WHERE project=? AND day=? AND id=?'), getSt = db.prepare('SELECT state, reason, by_user FROM proj_ship_status WHERE project=? AND id=?'), getAuto = db.prepare('SELECT 1 FROM proj_auto WHERE project=? AND id=?');
  const putSt = db.prepare("INSERT INTO proj_ship_status(project,id,serial,state,reason,by_user,updated) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(project,id) DO UPDATE SET state=excluded.state, reason=excluded.reason, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP");
  const oldRow = db.prepare('SELECT unit, amount, docstatus, recharged, tx, serial FROM proj_rows WHERE project=? AND id=? ORDER BY day DESC LIMIT 1');
  const insR = db.prepare('INSERT INTO proj_rows(project,day,id,serial,unit,amount,docstatus,recharged,tx,problem) VALUES(?,?,?,?,?,?,?,?,?,0)');
  db.exec('BEGIN');
  try {
    for (const g of db.prepare('SELECT id, serial, unit, amount, tx FROM solved_shipments WHERE project=? AND reopened_at IS NULL AND day=?').all(proj, day)) {
      if (hasRow.get(proj, day, g.id)) continue; const st = getSt.get(proj, g.id); const isAuto = !!getAuto.get(proj, g.id);
      if (st && st.state === 'solved' && !isAuto) continue; // already solved by a person: leave it
      const o = oldRow.get(proj, g.id) || {}; const ser = o.serial || g.serial || '';
      insR.run(proj, day, g.id, ser, o.unit || g.unit || '', o.amount != null ? o.amount : g.amount, o.docstatus != null ? o.docstatus : 1, o.recharged || '', o.tx || g.tx || '');
      if (!isAuto) { db.prepare('INSERT INTO proj_auto(project,id,serial,prev_state,prev_reason,prev_by) VALUES(?,?,?,?,?,?)').run(proj, g.id, ser, st ? st.state : null, st ? st.reason : null, st ? st.by_user : null); putSt.run(proj, g.id, ser, 'solved', REASON, 'erp-puller'); audit('erp-puller', 'pull-auto-solve', 'proj-meter', proj + ':' + ser, st ? { state: st.state, reason: st.reason, ship: g.id } : { state: 'none', ship: g.id }, { state: 'solved', reason: REASON, ship: g.id }); }
      if (ser) touched.add(ser);
    }
    // came back in a later pull: put it back exactly as it was
    for (const a of db.prepare('SELECT a.id, a.serial, a.prev_state, a.prev_reason, a.prev_by FROM proj_auto a JOIN solved_shipments s ON s.project=a.project AND s.id=a.id WHERE a.project=? AND s.reopened_at IS NOT NULL').all(proj)) {
      if (a.prev_state) putSt.run(proj, a.id, a.serial || '', a.prev_state, a.prev_reason, a.prev_by || 'erp-puller'); else db.prepare('DELETE FROM proj_ship_status WHERE project=? AND id=?').run(proj, a.id);
      db.prepare('DELETE FROM proj_auto WHERE project=? AND id=?').run(proj, a.id); audit('erp-puller', 'pull-auto-undo', 'proj-meter', proj + ':' + (a.serial || ''), { state: 'solved', reason: REASON, ship: a.id }, { state: a.prev_state || 'none', ship: a.id }); if (a.serial) touched.add(a.serial);
    }
    // meter level (same derivation as the technician flow): any problem shipment = Field, all solved = Success, otherwise In Progress
    for (const sr of touched) {
      const ships = db.prepare('SELECT id FROM proj_rows WHERE project=? AND day=? AND serial=?').all(proj, day, sr).map((x) => x.id); if (!ships.length) continue;
      const cur = db.prepare('SELECT reason, resolved, solved_reason, by_user FROM proj_problems WHERE project=? AND serial=?').get(proj, sr) || null;
      if (cur && cur.by_user !== 'erp-puller') for (const x of ships) if (!getSt.get(proj, x)) putSt.run(proj, x, sr, cur.resolved ? 'solved' : 'problem', cur.resolved ? cur.solved_reason : cur.reason, 'legacy-meter');
      const st = new Map(db.prepare('SELECT id, state, reason, updated FROM proj_ship_status WHERE project=? AND serial=?').all(proj, sr).map((x) => [x.id, x]));
      const prob = ships.map((x) => st.get(x)).filter((x) => x && x.state === 'problem').sort((a, b) => String(b.updated).localeCompare(String(a.updated)))[0];
      const allSolved = ships.every((x) => st.get(x) && st.get(x).state === 'solved');
      if (prob) { if (!(cur && !cur.resolved)) db.prepare("INSERT INTO proj_problems(project,serial,reason,resolved,by_user,updated,solved_reason,solved_at) VALUES(?,?,?,0,'erp-puller',CURRENT_TIMESTAMP,NULL,NULL) ON CONFLICT(project,serial) DO UPDATE SET reason=excluded.reason, resolved=0, by_user='erp-puller', updated=CURRENT_TIMESTAMP, solved_reason=NULL, solved_at=NULL").run(proj, sr, prob.reason); }
      else if (allSolved) { if (!(cur && cur.resolved)) { const rs = [...new Set(ships.map((x) => st.get(x).reason).filter(Boolean))].join(' + '); db.prepare("INSERT INTO proj_problems(project,serial,reason,resolved,by_user,updated,solved_reason,solved_at) VALUES(?,?,?,1,'erp-puller',CURRENT_TIMESTAMP,?,CURRENT_TIMESTAMP) ON CONFLICT(project,serial) DO UPDATE SET resolved=1, by_user='erp-puller', updated=CURRENT_TIMESTAMP, solved_reason=excluded.solved_reason, solved_at=CURRENT_TIMESTAMP").run(proj, sr, cur ? cur.reason : '', rs); } }
      else if (cur) db.prepare('DELETE FROM proj_problems WHERE project=? AND serial=?').run(proj, sr);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); console.error('autoSolveElec failed', e.message); }
}
// Meter reference sheet for an electricity project (serial -> problem, e.g. "Modem Expired").
// Those meters are Failed with the sheet's problem even when the ERP pull shows their shipments fine.
db.exec("CREATE TABLE IF NOT EXISTS proj_meter_ref(project TEXT NOT NULL, serial TEXT NOT NULL, unit TEXT, problem TEXT NOT NULL, source TEXT, added TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(project, serial))");
// Applies the reference sheet to the project's latest pull. Only meters that are in that pull get a problem row.
// A record a person made (any by_user other than erp-puller / ref-sheet) always wins and is never overwritten.
function applyMeterRef(proj) {
  const d = (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=?').get(proj) || {}).d;
  const total = db.prepare('SELECT COUNT(*) c FROM proj_meter_ref WHERE project=?').get(proj).c;
  if (!d) return { day: null, added: 0, kept: 0, not_in_pull: total };
  // a sheet serial matches the pull's Meter Serial Number first; if none, the optional Meter field (the problem is stored under the row's serial)
  const bySerial = new Set(), byMeter = new Map();
  for (const x of db.prepare("SELECT DISTINCT serial, meter FROM proj_rows WHERE project=? AND day=? AND serial<>''").all(proj, d)) { bySerial.add(x.serial); if (x.meter && !byMeter.has(x.meter)) byMeter.set(x.meter, x.serial); }
  const getP = db.prepare('SELECT reason, resolved, by_user FROM proj_problems WHERE project=? AND serial=?');
  const insP = db.prepare("INSERT INTO proj_problems(project,serial,reason,resolved,by_user,updated,solved_reason,solved_at) VALUES(?,?,?,0,'ref-sheet',CURRENT_TIMESTAMP,NULL,NULL) ON CONFLICT(project,serial) DO UPDATE SET reason=excluded.reason, resolved=0, by_user='ref-sheet', updated=CURRENT_TIMESTAMP, solved_reason=NULL, solved_at=NULL");
  let added = 0, kept = 0, notInPull = 0;
  for (const r of db.prepare('SELECT serial, problem FROM proj_meter_ref WHERE project=?').all(proj)) {
    const key = bySerial.has(r.serial) ? r.serial : byMeter.get(r.serial); if (!key) { notInPull++; continue; }
    const cur = getP.get(proj, key) || null;
    if (cur && cur.by_user && cur.by_user !== 'erp-puller' && cur.by_user !== 'ref-sheet') { kept++; continue; }
    if (cur && cur.resolved === 0 && cur.reason === r.problem) continue;
    insP.run(proj, key, r.problem);
    audit('ref-sheet', 'meter-ref-problem', 'proj-meter', proj + ':' + key, cur ? { reason: cur.reason, resolved: cur.resolved, by: cur.by_user } : { state: 'none' }, { reason: r.problem, resolved: 0, by: 'ref-sheet' });
    added++;
  }
  return { day: d, added, kept, not_in_pull: notInPull };
}
// Technician reasons for the electricity projects. EDIT HERE: per project, `problem` = not solved, `solved` = solved (تم الحل).
const ELEC_REASONS = {
  station: { problem: ['مشكلة مودم', 'الشريحة مش مطابقة للسيستم'], solved: ['تم حل مشكلة الشريحة', 'عمل ريست/إعادة تشغيل للمودم', 'تركيب مودم آخر لتسجيل الشحنة'] },
  sherouk: { problem: ['الباقة خلصت (الشريحة)', 'المودم أوفلاين'], solved: ['إعادة تشغيل المودم فقط'] },
  taj: { problem: ['المودم أوفلاين', 'السيرفر مود (شحنة أولية)', 'الشريحة مش مطابقة للسيستم'], solved: ['تعديل السيرفر مود', 'مطابقة الشريحة مع السيستم', 'إعادة تشغيل المودم'] },
  narges: { problem: ['محتاج إعادة تشغيل للمودم'], solved: ['إعادة تشغيل المودم فقط', 'توصيل مشترك (Extension) فالمودم ظهر أونلاين'] },
};
db.exec('CREATE TABLE IF NOT EXISTS proj_reasons(id INTEGER PRIMARY KEY, project TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, UNIQUE(project, kind, label))');
if (!db.prepare('SELECT 1 FROM proj_reasons LIMIT 1').get()) { const ri = db.prepare('INSERT INTO proj_reasons(project,kind,label,sort) VALUES(?,?,?,?)'); for (const [pk, o] of Object.entries(ELEC_REASONS)) for (const kind of ['problem', 'solved']) o[kind].forEach((l, i) => ri.run(pk, kind, l, i)); }
const reasonsFor = (pk) => { const o = { problem: [], solved: [] }; for (const r of db.prepare('SELECT id, kind, label FROM proj_reasons WHERE project=? AND active=1 ORDER BY sort, id').all(pk)) o[r.kind].push({ id: r.id, label: r.label }); return o; };
addCol('ALTER TABLE proj_reasons ADD COLUMN label_en TEXT');
const REASON_EN = { 'مشكلة مودم': 'Modem problem', 'الشريحة مش مطابقة للسيستم': 'SIM does not match the system', 'تم حل مشكلة الشريحة': 'SIM issue fixed', 'عمل ريست/إعادة تشغيل للمودم': 'Modem reset / restart', 'تركيب مودم آخر لتسجيل الشحنة': 'Installed another modem to register the charge', 'الباقة خلصت (الشريحة)': 'Data plan ran out (SIM)', 'المودم أوفلاين': 'Modem offline', 'إعادة تشغيل المودم فقط': 'Modem restart only', 'السيرفر مود (شحنة أولية)': 'Server mode (initial charge)', 'تعديل السيرفر مود': 'Server mode adjusted', 'مطابقة الشريحة مع السيستم': 'SIM matched with the system', 'إعادة تشغيل المودم': 'Modem restart', 'محتاج إعادة تشغيل للمودم': 'Modem needs a restart', 'توصيل مشترك (Extension) فالمودم ظهر أونلاين': 'Shared connection (extension), modem came online' };
addCol('ALTER TABLE proj_problems ADD COLUMN solved_reason TEXT');
addCol('ALTER TABLE proj_problems ADD COLUMN solved_at TEXT');
for (const [ar, en] of Object.entries(REASON_EN)) { db.prepare("UPDATE proj_reasons SET label=? WHERE label=? AND project<>'water'").run(en, ar); db.prepare('UPDATE proj_problems SET reason=? WHERE reason=?').run(en, ar); db.prepare('UPDATE proj_problems SET solved_reason=? WHERE solved_reason=?').run(en, ar); }
// one-time (2026-11-30): electricity reason lists as set by the user. Old reasons are switched off (active=0), never deleted, so recorded statuses keep their text.
const ELEC_REASONS_V2 = {
  station: { solved: ['SIM does not match the system', 'Modem offline'], problem: ['Faulty modem', 'Faulty SIM'] },
  sherouk: { solved: ['Modem offline'], problem: ['Data quota expired'] },
  narges: { solved: ['Modem offline'], problem: ['Meter under maintenance'] },
  taj: { solved: ['Modem offline', 'Server mode', 'SIM does not match the system'], problem: ['Network coverage problem', 'Meter token problem', 'Faulty SIM'] },
};
if (!db.prepare("SELECT 1 FROM settings WHERE k='elec_reasons_v2'").get()) {
  for (const [pk, o] of Object.entries(ELEC_REASONS_V2)) for (const kind of ['problem', 'solved']) {
    db.prepare('UPDATE proj_reasons SET active=0 WHERE project=? AND kind=?').run(pk, kind);
    o[kind].forEach((l, i) => { const ex = db.prepare('SELECT id FROM proj_reasons WHERE project=? AND kind=? AND label=?').get(pk, kind, l); if (ex) db.prepare('UPDATE proj_reasons SET active=1, sort=? WHERE id=?').run(i, ex.id); else db.prepare('INSERT INTO proj_reasons(project,kind,label,sort) VALUES(?,?,?,?)').run(pk, kind, l, i); });
  }
  db.exec("INSERT OR REPLACE INTO settings(k,v) VALUES('elec_reasons_v2','1')");
}
addCol("ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT 'ar'");
addCol("ALTER TABLE users ADD COLUMN perms TEXT NOT NULL DEFAULT ''");
addCol('ALTER TABLE users ADD COLUMN projects INTEGER NOT NULL DEFAULT 1');
const hasPerm = (u, k) => !!u && (u.role === 'admin' || String(u.perms || '').split(',').includes(k));
// per-section visibility: Dashboard, Daily Report, Modems, Meters, Pull log, Users, Database. Admin always has all.
const SECTIONS = ['dash', 'daily', 'modems', 'meters', 'pulls', 'users', 'db', 'modem']; // 'modem' = the meter report page, granted per person like the rest
const permsOf = (u) => { const p = String((u && u.perms) || '').split(',').map((x) => x.trim()).filter(Boolean); return p.length ? p : ['dash']; };
const hasSection = (u, k) => !!u && (u.role === 'admin' || permsOf(u).includes(k));
// per-user project visibility: ONE toggle for projects as a whole. 1 = every project, 0 = no project at all.
// Sections stay separate from this. Admin always sees every project.
const hasProjects = (u) => !!u && (u.role === 'admin' || (u.projects == null ? 1 : Number(u.projects)) !== 0);
// the water-side data endpoints (project = water) plus the proj-* ones: a user with no projects is refused on all of them,
// so a project is not reachable by URL, not just hidden from the menu
const PROJ_PATHS = ['/api/projects', '/api/dashboard', '/api/meters', '/api/history', '/api/visits', '/api/pending', '/api/status-counter', '/api/problem-rows', '/api/problem-sheet', '/api/report.csv', '/api/report.xlsx', '/api/export', '/api/edits', '/api/reasons', '/api/meter-lookup', '/api/meter-card', '/api/building-lookup', '/api/meter-history', '/api/shipment-status', '/api/meter-set', '/api/meter-apply', '/api/visit-set', '/api/visit-undo'];
const isProjPath = (p) => p.startsWith('/api/proj-') || PROJ_PATHS.some((x) => p === x || p.startsWith(x + '/'));

// ---------- an uploaded meter/problem list per project: .xlsx or .csv in, a list with a status out ----------
// The ONE place the column names live. When the owner's real file arrives with a header written differently, add the
// spelling here (exact, or a fragment under `has`) and every project picks it up. Nothing else knows a header name.
const PROJ_UPLOAD_COLS = {
  serial: { label: 'رقم العداد', exact: ['رقم العداد', 'العداد', 'عداد', 'رقم عداد', 'serial', 'serial no', 'serial number', 'serialno', 'serialnumber', 'meter', 'meter no', 'meter number', 'meterno', 'meternumber', 'meter id', 'meterid', 'msr'], has: ['عداد', 'serial', 'meter'] },
  modem: { label: 'المودم', exact: ['المودم', 'مودم', 'رقم المودم', 'modem', 'modem no', 'modem number', 'modemno', 'modemnumber', 'gateway', 'gwid', 'gw'], has: ['مودم', 'modem', 'gateway'] },
  problem: { label: 'المشكلة', exact: ['المشكلة', 'مشكلة', 'العطل', 'عطل', 'الحالة', 'حالة', 'السبب', 'problem', 'problems', 'issue', 'fault', 'status', 'error', 'problem type', 'problemtype'], has: ['مشكل', 'عطل', 'حال', 'سبب', 'problem', 'issue', 'fault', 'status', 'error'] },
  note: { label: 'ملاحظة', exact: ['ملاحظة', 'ملاحظه', 'ملاحظات', 'الملاحظات', 'ملحوظة', 'note', 'notes', 'comment', 'comments', 'remark', 'remarks', 'detail', 'details'], has: ['ملاحظ', 'note', 'comment', 'remark', 'تفاصيل'] },
};
const UPLOAD_PROJECTS = ['water', ...Object.keys(ELEC_REASONS)];
// A short label for a long technical status. THE one place to change it. Order matters: the specific reasons come
// before the generic "deadline exceeded", because most of these strings carry that phrase too. An unfamiliar status
// keeps its own text as its label, and the exact original is always stored and shown beside the label.
const STATUS_LABELS = [
  [/^[\u2014\u2013-]$/, 'بدون حالة'],
  [/not found/i, 'مش موجود'],
  [/need initiate charge|invalid token/i, 'محتاج بدء شحن'],
  [/connection refused/i, 'اتصال مرفوض'],
  [/waiting for .*retry|retry/i, 'انتهت المدة (انتظار الشحن)'],
  [/timed out|deadline exceeded/i, 'انتهت المدة'],
];
// His sheet text is his own: a problem string that came in an upload is stored and shown exactly as he supplied it,
// English included. STATUS_LABELS stays only as a reading aid for anything we print ourselves, never for his words.
const statusLabel = (v) => String(v == null ? '' : v).trim();
const upNorm = (s) => normDigits(String(s == null ? '' : s)).replace(/[\u064B-\u065F\u0670\u0640\u200e\u200f]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/[\s_\-.()\/\\:،,;|#]+/g, '').toLowerCase();
function detectUploadCols(header) {
  const H = (header || []).map(upNorm);
  const map = { serial: -1, modem: -1, problem: -1, note: -1 }; const exactMap = { serial: -1, modem: -1, problem: -1, note: -1 }; const used = {};
  let exact = 0;
  for (const [k, spec] of Object.entries(PROJ_UPLOAD_COLS)) {
    const ex = spec.exact.map(upNorm);
    let i = H.findIndex((h) => h && ex.includes(h));
    const isExact = i >= 0;
    if (i < 0) i = H.findIndex((h) => h && spec.has.some((w) => h.includes(upNorm(w))));
    if (i >= 0 && !Object.values(map).includes(i)) { map[k] = i; used[k] = String((header || [])[i] || '').trim(); if (isExact) { exact++; exactMap[k] = i; } }
  }
  return { map, exactMap, used, exact };
}
// A file with no recognisable header row is read as pure data, and a file with no serial column falls back to the
// first column that is mostly digits. A missing problem/modem/note column is left empty, never invented.
function uploadRecords(rows) {
  const body0 = Array.isArray(rows) ? rows.filter((r) => Array.isArray(r) && r.some((c) => String(c == null ? '' : c).trim() !== '')) : [];
  if (!body0.length) return { records: [], header: [], used: {}, missing: [] };
  const det = detectUploadCols(body0[0]);
  const digitsOf = (c) => normDigits(String(c == null ? '' : c)).replace(/[^0-9]/g, '');
  const looksSerial = (c) => { const v = String(c == null ? '' : c).trim(); const d = digitsOf(v); if (d.length < 5 || d.length > 14) return false; return v === d || /^[A-Za-z]{2,4}[\s-]?\d{5,14}$/.test(v); };
  const serialCell = (row) => (row || []).some(looksSerial);
  const matched = Object.values(det.map).filter((i) => i >= 0).length;
  // a header row needs a name we know exactly, or two loose matches on a row that holds no bare serial number
  const hasHeader = det.exact >= 1 || (matched >= 2 && !serialCell(body0[0]));
  const map = hasHeader ? det.map : det.exactMap;
  const body = hasHeader ? body0.slice(1) : body0;
  if (map.serial < 0) {
    const cols = Math.max(...body.map((r) => r.length), 1); let pick = -1;
    for (let c = 0; c < cols && pick < 0; c++) {
      const vals = body.map((r) => r[c]).filter((v) => String(v == null ? '' : v).trim());
      if (vals.length && vals.filter(looksSerial).length >= Math.ceil(vals.length * 0.6)) pick = c;
    }
    map.serial = pick >= 0 ? pick : 0;
  }
  const cell = (r, i) => (i >= 0 && r[i] != null ? String(r[i]).trim() : '');
  const records = [];
  body.forEach((r, n) => {
    const serial = normDigits(cell(r, map.serial)).replace(/[^0-9A-Za-z_-]/g, '');
    const modem = cell(r, map.modem); const problem = cell(r, map.problem); let note = cell(r, map.note);
    // a file with no header at all: nothing is dropped, the rest of the row is kept as one note line
    if (!hasHeader) { const rest = r.map((v, i) => (i === map.serial ? '' : String(v == null ? '' : v).trim())).filter(Boolean); if (!note && rest.length) note = rest.join(' | '); }
    if (!serial && !problem && !note) return;
    records.push({ serial, modem, problem, note, row_no: n + (hasHeader ? 2 : 1) });
  });
  return { records, header: hasHeader ? body0[0] : [], used: hasHeader ? det.used : {}, missing: Object.keys(map).filter((k) => map[k] < 0) };
}
// xlsx is a zip: read the central directory, inflate sheet1 + sharedStrings, take the cell values. No dependency.
function zipIndex(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('not an xlsx (no zip index)');
  const count = buf.readUInt16LE(e + 10); const cd = buf.readUInt32LE(e + 16); const out = new Map(); let p = cd;
  for (let k = 0; k < count; k++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10); const csize = buf.readUInt32LE(p + 20); const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28); const elen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42); const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    out.set(name, { method, csize, usize, lho }); p += 46 + nlen + elen + clen;
  }
  return out;
}
function zipEntry(buf, ent) {
  const p = ent.lho; const nlen = buf.readUInt16LE(p + 26); const elen = buf.readUInt16LE(p + 28);
  const start = p + 30 + nlen + elen; const data = buf.subarray(start, start + (ent.csize || ent.usize));
  return ent.method === 0 ? data : zlib.inflateRawSync(data);
}
const xmlUn = (s) => String(s).replace(/&#(\d+);/g, (m, d) => String.fromCharCode(Number(d))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function xlsxRows(buf) {
  const idx = zipIndex(buf);
  const find = (re) => { for (const n of idx.keys()) if (re.test(n)) return n; return null; };
  const sst = find(/^xl\/sharedStrings\.xml$/i);
  const sheet = find(/^xl\/worksheets\/sheet1\.xml$/i) || find(/^xl\/worksheets\/[^/]+\.xml$/i);
  if (!sheet) throw new Error('the workbook has no worksheet');
  const shared = [];
  if (sst) {
    const x = zipEntry(buf, idx.get(sst)).toString('utf8');
    for (const si of x.split(/<si[\s>]/).slice(1)) shared.push([...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => xmlUn(m[1])).join(''));
  }
  const sx = zipEntry(buf, idx.get(sheet)).toString('utf8'); const rows = [];
  for (const rm of sx.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cm of rm[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cm[1]; const inner = cm[2];
      const ref = (attrs.match(/r="([A-Z]+)\d+"/) || [])[1] || '';
      let ci = 0; for (const ch of ref) ci = ci * 26 + (ch.charCodeAt(0) - 64); ci = ci ? ci - 1 : cells.length;
      const t = (attrs.match(/t="([^"]+)"/) || [])[1] || '';
      const vm = inner.match(/<v>([\s\S]*?)<\/v>/); let v = '';
      if (t === 's' && vm) v = shared[Number(vm[1])] || '';
      else if (t === 'inlineStr') { const im = inner.match(/<t[^>]*>([\s\S]*?)<\/t>/); v = im ? xmlUn(im[1]) : ''; }
      else if (vm) v = xmlUn(vm[1]);
      cells[ci] = v;
    }
    rows.push(Array.from(cells, (x) => (x == null ? '' : String(x).trim())));
  }
  return rows;
}
// the endpoints behind each section: a section a user does not have returns 403 for him
const SECTION_ROUTES = [
  ['/api/legacy/dash', 'dash'], ['/api/legacy/modems', 'modems'], ['/api/legacy/meters', 'meters'],
  ['/api/legacy/meta', 'daily'], ['/api/legacy/range-info', 'daily'], ['/api/legacy/range', 'daily'],
  ['/api/legacy/download', 'daily'], ['/api/pulls', 'pulls'], ['/api/pull-requests', 'pulls'],
  ['/api/users', 'users'], ['/api/ingest-key', 'users'], ['/api/db/', 'db'], ['/api/modem', 'modem']];
const sectionOfPath = (p) => { for (const [pre, sec] of SECTION_ROUTES) if (p === pre || p.startsWith(pre)) return sec; return ''; };
const PROJ_KEYS = ['station', 'sherouk', 'narges', 'taj']; // electricity projects; 'water' (default) is the original flow
function projTotals(project) {
  const d = (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=?').get(project) || {}).d; if (!d) return { day: null, totals: [0, 0, 0, 0] };
  const sh = db.prepare('SELECT COUNT(*) c FROM proj_rows WHERE project=? AND day=?').get(project, d).c;
  const mt = db.prepare("SELECT COUNT(DISTINCT CASE WHEN serial<>'' THEN serial ELSE 'u:'||COALESCE(unit,'') END) c FROM proj_rows WHERE project=? AND day=?").get(project, d).c; // same rule as the project page (buildReport): a charge without a serial counts as its unit
  // problems are set only in the app (technician flow, table proj_problems), never derived from the ERP rows
  const pm = db.prepare("SELECT COUNT(DISTINCT r.serial) c FROM proj_rows r JOIN proj_problems q ON q.project=r.project AND q.serial=r.serial AND q.resolved=0 WHERE r.project=? AND r.day=? AND r.serial<>''").get(project, d).c;
  const ps = db.prepare("SELECT COUNT(*) c FROM proj_rows r JOIN proj_problems q ON q.project=r.project AND q.serial=r.serial AND q.resolved=0 WHERE r.project=? AND r.day=? AND r.serial<>''").get(project, d).c;
  return { day: d, totals: [sh, mt, pm, ps] };
}
// Electricity dashboard: same numbers/shape as water, problems come only from the technician records (proj_problems)
function projProbMap(pr) { return new Map(db.prepare('SELECT serial, reason, reason_raw, resolved, solved_reason, by_user, updated, src_upload FROM proj_problems WHERE project=?').all(pr).map((x) => [x.serial, x])); }
function projReports(pr) {
  const days = db.prepare('SELECT DISTINCT day FROM proj_rows WHERE project=? ORDER BY day').all(pr).map((x) => x.day); const pm = projProbMap(pr); const q = db.prepare('SELECT serial, unit, amount, tx FROM proj_rows WHERE project=? AND day=?');
  return days.map((d) => buildReport(q.all(pr, d).map((r) => { const e = r.serial && pm.get(r.serial); return { serial: r.serial, unit: r.unit, amount: r.amount, date: r.tx, problem: e ? (e.resolved ? SOLVED_KEY : e.reason) : 'N-A' }; }), d));
}
function projMeterLists(pr, dayWant) {
  // one project, one day: the day the screen shows. No day asked = that project's latest pull.
  const want = dayWant == null ? '' : String(dayWant).trim();
  const okDay = want && !!db.prepare('SELECT 1 FROM proj_rows WHERE project=? AND day=? LIMIT 1').get(pr, want);
  const day = okDay ? want : (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=?').get(pr) || {}).d; if (!day) return { day: null, meters: [] };
  const pm = projProbMap(pr); const by = new Map();
  for (const r of db.prepare('SELECT serial, unit, amount FROM proj_rows WHERE project=? AND day=?').all(pr, day)) { const k = r.serial || ('u:' + (r.unit || '')); const e = by.get(k) || { serial: r.serial || '', unit: r.unit || '', shipments: 0, amount: 0 }; e.shipments++; e.amount += Number(r.amount) || 0; by.set(k, e); }
  return { day, meters: [...by.values()].map((m) => { const e = pm.get(m.serial); return Object.assign(m, e ? { group: e.resolved ? 'success' : 'field', reason: e.reason, reason_raw: e.reason_raw || '', solved_reason: e.solved_reason, by_user: e.by_user || '', updated: e.updated || '', from_upload: !!e.src_upload } : { group: 'progress' }); }) };
}
// ---------- helpers ----------
const hashPass = (pw) => { const salt = crypto.randomBytes(16); const h = crypto.scryptSync(pw, salt, 64); return salt.toString('hex') + ':' + h.toString('hex'); };
const checkPass = (pw, stored) => { const [s, h] = stored.split(':'); const x = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64); return crypto.timingSafeEqual(x, Buffer.from(h, 'hex')); };
const json = (res, code, body, headers = {}) => { const b = JSON.stringify(body); const ae = String(res.req && res.req.headers['accept-encoding'] || '');
  if (b.length > 1024 && /\bgzip\b/.test(ae)) { const z = zlib.gzipSync(b, { level: 5 }); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', ...headers }); return res.end(z); }
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(b); };
const readBody0 = (req, max = 2_000_000) => new Promise((resolve, reject) => { let n = 0; const chunks = []; req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); }); req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad json')); } }); });
const readBody = (req, max) => (req._bp ||= readBody0(req, max));
// raw (non-JSON) body, for file uploads: resolves a Buffer
const readRawBody = (req, max = 120_000_000) => new Promise((resolve, reject) => { let n = 0; const chunks = []; req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); }); req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject); });
const parseCookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((p) => p.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const isHttps = (req) => (req.headers['x-forwarded-proto'] || '').includes('https');

// ---------- bootstrap admin + seed ----------
// Arabic-tolerant name key: strips diacritics/tatweel, unifies alef/ya/ta-marbuta forms and Arabic-Indic digits.
const normName = (x) => String(x || '').normalize('NFKC').replace(/[\u064B-\u065F\u0670\u0640\u200E\u200F\u202A-\u202E]/g, '')
  .replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627').replace(/\u0649/g, '\u064A').replace(/\u0629/g, '\u0647')
  .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/\s+/g, ' ').trim().toLowerCase();
const normDigits = (x) => String(x).replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x6F0));
// Meter numbers: two projects carry leading zeros (00047448391). The owner wants them shown and searched without the
// zeros, and the stored value must stay exactly as it is. A serial that carries letters (SEE0002253722) is never
// touched by that rule, and it is found by its digits alone. Display + matching only: nothing here writes a serial back.
const SERIAL_NO_ZEROS = new Set(['taj', 'sherouk']); // تاج + "كهرباء وصال" (owner request 2026-12-08)
const serialPlain = (s) => normDigits(String(s == null ? '' : s)).trim();
const serialKey = (pk, s) => { const v = serialPlain(s); return SERIAL_NO_ZEROS.has(pk) && /^\d+$/.test(v) ? v.replace(/^0+(?=\d)/, '') : v; };
const serialShow = (pk, s) => serialKey(pk, s);
function serialMatch(pk, stored, typed) {
  const a = serialPlain(stored), b = serialPlain(typed);
  if (!a || !b) return false;
  if (a === b) return true;
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) return SERIAL_NO_ZEROS.has(pk) && a.replace(/^0+(?=\d)/, '') === b.replace(/^0+(?=\d)/, '');
  const da = a.replace(/[^0-9]/g, ''), db2 = b.replace(/[^0-9]/g, '');
  if (/[A-Za-z]/.test(a) && da && db2 && (da === db2 || (db2.length >= 6 && da.endsWith(db2)))) return true; // SEE0002253722 found by 2253722
  return false;
}
function serialResolve(pk, typed) {
  const v = serialPlain(typed); if (!v) return [];
  const out = new Set();
  try { if (db.prepare('SELECT 1 FROM proj_rows WHERE project=? AND serial=? LIMIT 1').get(pk, v)) out.add(v); } catch {}
  const digits = v.replace(/[^0-9]/g, '');
  if (digits.length >= 4) {
    try {
      for (const r of db.prepare('SELECT DISTINCT serial FROM proj_rows WHERE project=? AND serial LIKE ? LIMIT 200').all(pk, '%' + digits)) if (serialMatch(pk, r.serial, v)) out.add(String(r.serial));
    } catch {}
  }
  return [...out];
}
// One-time bootstrap password (hash only). Works only while the admin has never set their own password; first login forces a change.
const BOOT_HASH = 'ea24c14dd4e0f56038b78411304cf3c9:6dfc00ce6cac0cdfb30238337ed80098d2770b7ee55c2ce4af998910e9ade5e07b6c527c14329a6636bf2642d73763d0253aaaff14b84b11b5704a435faa97e5';
const pwMatches = (typed, stored) => { const c = [...new Set([typed, normDigits(typed), typed.trim(), normDigits(typed).trim()])]; return c.some((p) => { try { return checkPass(p, stored); } catch { return false; } }); };
const envVal = (k) => String(process.env[k] || '').trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
// Default dashboard layout (v2, per the client engineer): 4 headline numbers in his order, then the problem breakdown.
function addDefaultCharts(add) {
  add('إجمالي الشحنات', { type: 'kpi', source: 'totals', metric: 'shipments', width: 'quarter' });
  add('إجمالي العدادات لهذه الشحنات', { type: 'kpi', source: 'totals', metric: 'meters', width: 'quarter' });
  add('إجمالي العدادات التي بها مشاكل', { type: 'kpi', source: 'totals', metric: 'problemMeters', width: 'quarter' });
  add('إجمالي الشحنات لهذه العدادات', { type: 'kpi', source: 'totals', metric: 'problemShipments', width: 'quarter' });
  add('تحليل مشاكل العدادات والشحنات', { type: 'pie', source: 'types', metric: 'shipments', width: 'full' });
  add('أكتر العمارات', { type: 'hbar', source: 'buildings', metric: 'shipments', width: 'half' });
  add('الشحنات على مدار اليوم', { type: 'line', source: 'hours', metric: 'shipments', width: 'half' });
  add('نسبة المشاكل يوم بيوم', { type: 'line', source: 'history', metric: 'problemPct', width: 'full' });
}
const OLD_DEFAULT_TITLES = ['شحنة النهاردة', 'عداد', '% شحنات عليها مشكلة', 'عداد عليه مشكلة', 'تحليل مشاكل العدادات والشحنات', 'أكتر العمارات', 'الشحنات على مدار اليوم', 'نسبة المشاكل يوم بيوم'];
function migrateLayoutV2() {
  // Replace the old untouched default layout once. A customised layout (different titles) is left alone.
  if (db.prepare("SELECT 1 FROM settings WHERE k='layout_v2'").get()) return;
  const titles = db.prepare('SELECT title FROM charts ORDER BY position,id').all().map((x) => x.title);
  if (titles.length === OLD_DEFAULT_TITLES.length && titles.every((t, i) => t === OLD_DEFAULT_TITLES[i])) {
    db.prepare('DELETE FROM charts').run();
    addDefaultCharts((title, cfg) => db.prepare('INSERT INTO charts(title,config,position) VALUES(?,?,?)').run(title, JSON.stringify(cfg), db.prepare('SELECT COALESCE(MAX(position),0)+1 p FROM charts').get().p));
    console.log('Dashboard layout migrated to v2');
  } else if (titles.length && titles[0] !== 'إجمالي الشحنات') console.log('Custom dashboard layout kept; v2 headline numbers not applied');
  db.prepare("INSERT OR REPLACE INTO settings(k,v) VALUES('layout_v2','1')").run();
}
function bootstrap() {
  // The admin is synced from env on EVERY boot: create if missing, otherwise fix name/role/password so the env always wins.
  const email = envVal('ADMIN_EMAIL').toLowerCase(); const pw = normDigits(envVal('ADMIN_PASSWORD')); const aname = (envVal('ADMIN_NAME') || 'مصطفى').slice(0, 80);
  if (email && pw.length >= 8) {
    const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
    if (!u) { db.prepare('INSERT INTO users(email,name,role,pass,pw_set,lang) VALUES(?,?,?,?,0,\'en\')').run(email, aname, 'admin', hashPass(pw)); console.log('Created admin', email); }
    else {
      let ok = false; try { ok = checkPass(pw, u.pass); } catch {}
      if (!ok && !u.pw_set) { db.prepare('UPDATE users SET pass=? WHERE id=?').run(hashPass(pw), u.id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); console.log('Admin password re-synced from env', email); }
      if ((!u.pw_set && u.name !== aname) || u.role !== 'admin') { db.prepare('UPDATE users SET name=?, role=? WHERE id=?').run(u.pw_set ? u.name : aname, 'admin', u.id); console.log('Admin name/role re-synced', email); }
    }
  } else if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 0) console.warn('No users yet. Set ADMIN_EMAIL and ADMIN_PASSWORD (8+ chars) and restart to create the first admin.');
  const seedDir = path.join(__dirname, 'seed');
  // Import any seed report whose date is not in the DB yet (new files arrive with each daily git push).
  if (fs.existsSync(seedDir)) {
    const have = new Set(db.prepare('SELECT date FROM reports').all().map((r) => r.date)); let imported = 0;
    for (const f of fs.readdirSync(seedDir).filter((x) => x.endsWith('.json')).sort()) {
      try { const r = JSON.parse(fs.readFileSync(path.join(seedDir, f), 'utf8')); if (!have.has(r.date) && r.date >= cutoff()) { saveReport(r); imported++; console.log('Imported report', r.date); } } catch (e) { console.error('Bad seed file', f, e.message); }
    }
    // Sessions live in the database and survive new reports and redeploys (14-day expiry).
  }
  if (db.prepare('SELECT COUNT(*) c FROM charts').get().c === 0) {
    const add = (title, cfg) => db.prepare('INSERT INTO charts(title,config,position) VALUES(?,?,?)').run(title, JSON.stringify(cfg), db.prepare('SELECT COALESCE(MAX(position),0)+1 p FROM charts').get().p);
    addDefaultCharts(add);
  }
  migrateLayoutV2();
}
// ---------- retention (30 days) ----------
const KEEP_DAYS = 30, WARN_DAYS = 4;
const cairoToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
const addDays = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);
const cutoff = () => addDays(cairoToday(), -KEEP_DAYS); // reports dated before this are purged
function purgeOld() { db.prepare('DELETE FROM shipments WHERE date < ?').run(cutoff()); const r = db.prepare('DELETE FROM reports WHERE date < ?').run(cutoff()); if (r.changes) console.log('Purged', r.changes, 'old report(s) before', cutoff()); return r.changes; }
function historyInfo() {
  const today = cairoToday();
  const list = db.prepare('SELECT date,json FROM reports ORDER BY date DESC').all().map((x) => { const r = JSON.parse(x.json); const t = r.totals || {}; const expiresOn = addDays(r.date, KEEP_DAYS + 1); const left = daysBetween(today, expiresOn);
    return { date: r.date, shipments: t.shipments || 0, meters: t.meters || 0, problemPct: t.shipments ? Math.round(t.problemShipments / t.shipments * 1000) / 10 : 0, expiresOn, daysLeft: left, expiring: left <= WARN_DAYS }; });
  const exp = list.filter((x) => x.expiring);
  const warning = exp.length ? { count: exp.length, from: exp[exp.length - 1].date, to: exp[0].date, purgeOn: exp[exp.length - 1].expiresOn, daysLeft: Math.min(...exp.map((x) => x.daysLeft)) } : null;
  return { keepDays: KEEP_DAYS, list, warning };
}
const csvCell = (v) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
// Exported CSVs: English headers, Arabic problem names (unified). No-status rows show as بدون حالة.
const enProblem = (p) => { const k = String(p ?? '').trim(); return k === '' || k === 'N-A' ? 'بدون حالة' : k; };
// turn one of the legacy CSVs into a workbook with the same header row, so the Daily Report can offer Excel too
function csvRows(txt) {
  const t = String(txt || '').replace(/^\ufeff/, '');
  const out = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r') { /* skip */ }
    else if (ch === '\n') { row.push(cell); out.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); out.push(row); }
  return out.filter((r) => r.length && !(r.length === 1 && r[0] === ''));
}
function csvSheet(txt, sheetName) {
  const rows = csvRows(txt);
  if (!rows.length) return { name: sheetName, cols: ['A'], rows: [] };
  const head = rows[0].map((h, i) => { const t = String(h || '').trim(); return t || 'col' + (i + 1); });
  const cols = head.map((h, i) => (head.indexOf(h) === i ? h : h + '_' + (i + 1)));
  return { name: sheetName, cols, rows: rows.slice(1).map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] == null ? '' : r[i]]))) };
}
function csvXlsxBuffer(txt, sheetName) { return xlsxBuffer([csvSheet(txt, sheetName)]); }
// Owner order 2026-12-13: one forced download with the meters that did not answer and the modems that are offline.
// Both lists come from the same run sheets the Survey page already exports, with the same Building column.
function scanNoAnswerSheets() {
  const dir = path.join(DATA_DIR, 'scan');
  const read = (fp) => (fs.existsSync(fp) ? csvRows(fs.readFileSync(fp, 'utf8').replace(/^\ufeff/, '')) : []);
  const pick = (rows, test) => {
    if (!rows.length) return [];
    const si = rows[0].indexOf('Status');
    if (si < 0) return [];
    return [rows[0]].concat(rows.slice(1).filter((r) => test(String(r[si] || '').trim())));
  };
  const toCsv = (rows) => '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  const loc = locLoad();
  const metRows = pick(read(path.join(dir, 'meters.csv')), (s) => s === 'no answer');
  let metCsv = toCsv(metRows);
  if (loc && metRows.length > 1) metCsv = locApplyCsv(metCsv, loc);
  // The modem statuses that mean it did not come back: the same set the Failed tile counts. A live run can end with
  // no modem in the plain 'No reply' class at all (they land in Failed / Bad reply), and an empty sheet is no use to him.
  const OFFLINE = new Set(['Failed', 'No reply', 'Bad reply', 'Unknown modem']);
  const resRows = pick(read(path.join(dir, 'results.csv')), (s) => OFFLINE.has(s));
  let resCsv = toCsv(resRows);
  const mp = path.join(dir, 'meters.csv');
  if (loc && resRows.length > 1 && fs.existsSync(mp)) resCsv = locApplyModemsCsv(resCsv, fs.readFileSync(mp, 'utf8'), loc);
  return [csvSheet(metCsv, 'Meters not answered'), csvSheet(resCsv, 'Modems offline')];
}
function reportCsv(r) {
  const rows = [['Report', r.date], [], ['Totals'], ...Object.entries(r.totals || {}), [], ['Problem', 'Meters', 'Charges'], ...(r.types || []).map((t) => [enProblem(t.raw || t.key), t.meters, t.shipments]), [], ['Building', 'Charges', 'Meters', 'Charges with problems'], ...(r.buildings || []).map((b) => [b.code, b.shipments, b.meters, b.problem]), [], ['Hour', 'Charges', 'Charges with problems'], ...(r.hours || []).map((x) => [x.h, x.shipments, x.problem])];
  return '\ufeff' + rows.map((r2) => r2.map(csvCell).join(',')).join('\r\n');
}
function saveReport(r) {
  if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(r.date || '') || !r.totals || !Array.isArray(r.types)) throw new Error('invalid report: need date (YYYY-MM-DD), totals, types');
  db.prepare('INSERT INTO reports(date,json,updated) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(date) DO UPDATE SET json=excluded.json, updated=CURRENT_TIMESTAMP').run(r.date, JSON.stringify(mergeTypes(r)));
}

// ---------- per-shipment details (seed/details/YYYY-MM-DD.json: {date, rows:[{id,amount,serial,unit,problem}]}) ----------
const canonProblem = (p) => { const k = String(p ?? '').trim(); return (TYPE_MERGE[k] && TYPE_MERGE[k].key) || k; };

// Report numbers from the shipment rows (same shape the daily report file had). Used when a pull sends report:true.
const NA_KEY = 'N-A'; const SOLVED_KEY = '__solved';
const REPORT_LABELS = { 'شاشه العداد لاتعمل': 'شاشة العداد لا تعمل', 'timed out': 'انتهت مهلة الاتصال بالعداد', 'N-A': 'بدون حالة (غير موجود في شيت المشاكل)', 'لا يوجد عداد': 'لا يوجد عداد في الوحدة', 'مشاكل سلك': 'مشاكل في الكابل / السلك', 'كابل': 'مشكلة في الكابل', '[Errno 104] Connection reset by peer': 'العداد قطع الاتصال', 'DLMS Add Charge operation failed': 'فشلت عملية الشحن (DLMS)', 'modem off': 'الموديم مطفأ', 'battery off': 'البطارية مطفأة', 'مشكله في السلك': 'مشكلة في السلك', 'مفكوك': 'العداد مفكوك' };
function buildReport(rows, date) {
  const ship = new Map(), met = new Map(), bld = new Map(), hours = new Array(24).fill(0), hprob = new Array(24).fill(0), allm = new Set(), pmset = new Set(); let amt = 0, amtp = 0;
  for (const r of rows) {
    let p = canonProblem(r.problem); if (!p || p === 'بدون حالة') p = NA_KEY; const key = r.serial ? String(r.serial) : 'u:' + (r.unit || '');
    ship.set(p, (ship.get(p) || 0) + 1); if (!met.has(p)) met.set(p, new Set()); met.get(p).add(key); allm.add(key);
    const u = String(r.unit || ''); const parts = u.split('-'); const b = parts.length >= 3 ? parts[1] : 'غير معروف'; const e = bld.get(b) || [0, new Set(), 0]; e[0]++; e[1].add(key);
    const h = r.date && /^\d{4}-\d{2}-\d{2}[ T]\d{2}/.test(String(r.date)) ? Number(String(r.date).slice(11, 13)) : 0; hours[h]++;
    const isp = p !== NA_KEY && p !== SOLVED_KEY; if (isp) { e[2]++; hprob[h]++; pmset.add(key); } bld.set(b, e); const a = Number(r.amount || 0) || 0; amt += a; if (isp) amtp += a; }
  const tot = rows.length, na = ship.get(NA_KEY) || 0, sol = ship.get(SOLVED_KEY) || 0, solM = met.get(SOLVED_KEY) ? met.get(SOLVED_KEY).size : 0;
  const order = [...ship.keys()].filter((k) => k !== NA_KEY && k !== SOLVED_KEY).sort((a, b) => ship.get(b) - ship.get(a));
  const types = order.map((k) => ({ key: k, raw: k, label: REPORT_LABELS[k] || k, meters: met.get(k).size, shipments: ship.get(k) }));
  if (na) types.push({ key: NA_KEY, raw: NA_KEY, label: REPORT_LABELS['N-A'], meters: met.get(NA_KEY).size, shipments: na });
  const top = [...bld.entries()].sort((a, b) => b[1][2] - a[1][2]).slice(0, 10);
  return { date, totals: { shipments: tot, meters: allm.size, problemShipments: tot - na - sol, problemMeters: pmset.size, naShipments: na, naMeters: met.get(NA_KEY) ? met.get(NA_KEY).size : 0, amount: Math.round(amt), problemAmount: Math.round(amtp) }, types, buildings: top.map(([code, v]) => ({ code, shipments: v[0], meters: v[1].size, problem: v[2] })), hours: hours.map((n, h) => ({ h, shipments: n, problem: hprob[h] })) };
}
function importDetails(date, rows) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Array.isArray(rows)) throw new Error('invalid details');
  const del = db.prepare('DELETE FROM shipments WHERE date=?'), ins = db.prepare('INSERT INTO shipments(date,id,amount,serial,unit,problem,sdate) VALUES(?,?,?,?,?,?,?)');
  // Solved shipments stay solved and locked. A shipment is NEW only if its id was never seen on any day before.
  const known = new Set(db.prepare('SELECT DISTINCT id FROM shipments WHERE id IS NOT NULL').all().map((x) => String(x.id)));
  db.exec('BEGIN');
  try { del.run(date); for (const r of rows) ins.run(date, r.id == null ? null : String(r.id), r.amount == null || r.amount === '' ? null : Number(r.amount), r.serial == null || r.serial === '' ? null : String(r.serial), r.unit == null || r.unit === '' ? null : String(r.unit), canonProblem(r.problem), r.date == null ? null : String(r.date).slice(0, 16)); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  try { lockSolvedAndReopen(date, rows, known); } catch (e) { console.error('lockSolvedAndReopen failed:', e.message); }
}
function lockSolvedAndReopen(date, rows, known) {
  // 1) carry every earlier "solved" charge status (with its type and solve day) onto today's rows, so old solved charges never reset
  const prior = db.prepare("SELECT state, note, extra, resolved_at, by_user, closed FROM shipment_status WHERE id=? AND (state IN ('success','field') OR closed=1) AND date<>? ORDER BY date DESC LIMIT 1");
  const has = db.prepare('SELECT 1 FROM shipment_status WHERE date=? AND id=?'); const put = db.prepare('INSERT INTO shipment_status(date,id,state,note,extra,by_user,updated,resolved_at,closed) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP,?,?)');
  const newBySerial = new Map();
  for (const r of rows) { if (r.id != null && r.serial && !known.has(String(r.id))) newBySerial.set(String(r.serial), (newBySerial.get(String(r.serial)) || 0) + 1); }
  // retry meters: already solved, or already known as a problem meter, and a NEW shipment arrived. Their old shipments are closed (locked); only the new one is open.
  const hadField = db.prepare("SELECT 1 FROM shipment_status ss JOIN shipments s ON s.date=ss.date AND s.id=ss.id WHERE s.serial=? AND ss.state='field' LIMIT 1");
  const retry = new Set([...newBySerial.keys()].filter((sr) => db.prepare('SELECT 1 FROM visits WHERE serial=? AND manual=1').get(sr) || hadField.get(sr)));
  for (const r of rows) { if (r.id == null) continue; const id = String(r.id); if (!known.has(id)) continue; const isRetry = !!(r.serial && retry.has(String(r.serial)));
    if (has.get(date, id)) { if (isRetry) db.prepare("UPDATE shipment_status SET closed=1 WHERE date=? AND id=? AND state<>'success'").run(date, id); continue; }
    const p = prior.get(id, date);
    if (p) put.run(date, id, p.state, p.note, p.extra, p.by_user, p.state === 'success' ? p.resolved_at : null, p.closed || (isRetry && p.state === 'field') ? 1 : 0);
    else if (isRetry) put.run(date, id, 'progress', '', null, 'auto', null, 1); }
  // 2) a solved meter reopens ONLY when a brand-new shipment arrives for it; the old ones stay closed
  for (const [serial] of newBySerial) { const v = db.prepare('SELECT manual, resolved FROM visits WHERE serial=?').get(serial); if (v && v.manual === 1 && v.resolved === 1) { try { undoManual(serial); console.log('Meter reopened by a new charge:', serial); } catch (e) { console.error('undoManual failed', serial, e.message); } }
    // a meter already known as a problem meter (some shipment of it was marked "not solved" with a meter problem type) goes straight to Field Water
    const cur = db.prepare('SELECT manual, resolved FROM visits WHERE serial=?').get(serial);
    if (!(cur && cur.manual === 1)) { const fr = db.prepare("SELECT DISTINCT ss.note FROM shipment_status ss JOIN shipments s ON s.date=ss.date AND s.id=ss.id WHERE s.serial=? AND ss.state='field' AND ss.note<>''").all(serial).map((x) => x.note);
      if (fr.length) { try { setManual(serial, false, fr.join(' + '), 'auto', null); console.log('Known problem meter sent to Field Water:', serial); } catch (e) { console.error('auto field failed', serial, e.message); } } } }
}
function loadDetailSeeds() {
  const dir = path.join(__dirname, 'seed', 'details'); if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); const date = j.date || f.replace('.json', ''); const rows = Array.isArray(j) ? j : j.rows;
      if (date < cutoff()) continue;
      const have = db.prepare('SELECT COUNT(*) c FROM shipments WHERE date=?').get(date).c;
      if (have !== rows.length) { importDetails(date, rows); console.log('Imported details', date, rows.length); }
    } catch (e) { console.error('Bad details file', f, e.message); }
  }
}
// ---------- data resolution ----------
const METRICS = { shipments: 'عدد الشحنات', meters: 'عدد العدادات', problem: 'شحنات فيها مشاكل' };
// Unify problem categories (applied on read, so old and new reports both show the merged names).
const TYPE_MERGE = {
  'لا يوجد عداد': { key: 'لا يوجد عداد', label: 'لا يوجد عداد' }, 'مفكوك': { key: 'لا يوجد عداد', label: 'لا يوجد عداد' }, 'مش موجود': { key: 'لا يوجد عداد', label: 'لا يوجد عداد' },
  'كابل': { key: 'مشاكل سلك', label: 'مشاكل سلك' }, 'مشكله في سلك العداد': { key: 'مشاكل سلك', label: 'مشاكل سلك' }, 'مشكلة في سلك العداد': { key: 'مشاكل سلك', label: 'مشاكل سلك' }, 'مشكله في السلك': { key: 'مشاكل سلك', label: 'مشاكل سلك' }, 'مشكلة في السلك': { key: 'مشاكل سلك', label: 'مشاكل سلك' },
};
function mergeTypes(rep) {
  if (!rep || !Array.isArray(rep.types)) return rep;
  const out = []; const idx = new Map();
  for (const t of rep.types) {
    const k = String(t.raw || t.key || '').trim(); const mp = TYPE_MERGE[k] || TYPE_MERGE[String(t.key || '').trim()];
    if (!mp) { out.push(t); continue; }
    if (idx.has(mp.key)) { const e = out[idx.get(mp.key)]; e.meters += t.meters || 0; e.shipments += t.shipments || 0; }
    else { idx.set(mp.key, out.length); out.push(Object.assign({}, t, { key: mp.key, raw: mp.key, label: mp.label, meters: t.meters || 0, shipments: t.shipments || 0 })); }
  }
  out.sort((a, b) => (b.shipments - a.shipments) || 0);
  return Object.assign({}, rep, { types: out });
}
function allReports() { return db.prepare('SELECT date,json FROM reports ORDER BY date').all().map((r) => mergeTypes(JSON.parse(r.json))); }
function resolveChart(row, reports, date) {
  const cfg = JSON.parse(row.config);
  const rep = reports.find((r) => r.date === date) || reports[reports.length - 1];
  const out = { id: row.id, title: row.title, position: row.position, config: cfg, labels: [], values: [], value: null };
  if (!rep) return out;
  const m = cfg.metric || 'shipments';
  if (cfg.source === 'custom') { out.labels = (cfg.custom || []).map((x) => String(x.label)); out.values = (cfg.custom || []).map((x) => Number(x.value) || 0); }
  else if (cfg.source === 'types') { out.raws = []; out.pairs = []; for (const t of rep.types) { out.labels.push(t.label); out.raws.push(t.raw || t.label); out.values.push(t[m === 'meters' ? 'meters' : 'shipments']); out.pairs.push({ meters: t.meters, shipments: t.shipments }); } }
  else if (cfg.source === 'buildings') { for (const b of rep.buildings) { out.labels.push(b.code); out.values.push(m === 'meters' ? b.meters : m === 'problem' ? b.problem : b.shipments); } }
  else if (cfg.source === 'hours') { for (const h of rep.hours.filter((x) => x.shipments > 0)) { out.labels.push(String(h.h).padStart(2, '0') + ':00'); out.values.push(m === 'problem' ? h.problem : h.shipments); } }
  else if (cfg.source === 'history') {
    for (const r of reports) { out.labels.push(r.date); const t = r.totals; out.values.push(m === 'meters' ? t.meters : m === 'shipments' ? t.shipments : Math.round((t.problemShipments / t.shipments) * 1000) / 10); }
  } else if (cfg.source === 'totals') {
    const t = rep.totals; const map = { shipments: t.shipments, meters: t.meters, problemShipments: t.problemShipments, problemMeters: t.problemMeters, naShipments: t.naShipments, naMeters: t.naMeters, amount: t.amount, problemAmount: t.problemAmount, problemPct: Math.round((t.problemShipments / t.shipments) * 1000) / 10 };
    out.value = map[m] ?? 0; out.suffix = m === 'problemPct' ? '%' : '';
  }
  if (cfg.limit && out.labels.length > cfg.limit) { out.labels = out.labels.slice(0, cfg.limit); out.values = out.values.slice(0, cfg.limit); if (out.raws) out.raws = out.raws.slice(0, cfg.limit); if (out.pairs) out.pairs = out.pairs.slice(0, cfg.limit); }
  // rows: what the pie+table composition needs (original key, arabic meaning, value, and both counts when known)
  out.rows = out.labels.map((l, i) => Object.assign({ label: l, raw: (out.raws && out.raws[i]) || l, value: out.values[i] }, out.pairs ? out.pairs[i] : {}));
  if (rep.totals) out.meta = rep.totals;
  return out;
}
const CHART_TYPES = ['kpi', 'hbar', 'bar', 'line', 'donut', 'pie'];
const SOURCES = ['totals', 'types', 'buildings', 'hours', 'history', 'custom'];
function cleanChart(b) {
  const title = String(b.title || '').trim().slice(0, 120); if (!title) throw new Error('title required');
  const c = b.config || {};
  if (!CHART_TYPES.includes(c.type)) throw new Error('bad chart type'); if (!SOURCES.includes(c.source)) throw new Error('bad source');
  const cfg = { type: c.type, source: c.source, metric: String(c.metric || 'shipments').slice(0, 40), width: ['quarter', 'half', 'full'].includes(c.width) ? c.width : 'half' };
  if (c.limit) cfg.limit = Math.max(1, Math.min(50, Number(c.limit) | 0));
  if (c.source === 'custom') cfg.custom = (Array.isArray(c.custom) ? c.custom : []).slice(0, 200).map((x) => ({ label: String(x.label).slice(0, 80), value: Number(x.value) || 0 }));
  return { title, cfg };
}

// ---------- auth ----------
const attempts = new Map();      // failed keyed writes and logins: 10 per IP per 15 minutes
const readAttempts = new Map();  // failed keyed reads: its own bucket, so a read loop can never block an upload
const PRIVATE_IP = /^(10\.|127\.|0\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|f[cd][0-9a-f]{2}:|fe80:)/i;
const isPrivateIp = (a) => !a || PRIVATE_IP.test(String(a).replace(/^::ffff:/i, ''));
// The proxy (Railway) appends the real client address at the END of x-forwarded-for; the first entries can be forged by the caller.
// Walk back from the end and skip private/loopback hops, so a proxy that hands us its own private address cannot put every
// caller in one bucket. If every entry is private, the socket address is used.
function clientIp(req) {
  const x = String(req.headers['x-forwarded-for'] || '').split(',').map((v) => v.trim()).filter(Boolean);
  for (let i = x.length - 1; i >= 0; i--) if (!isPrivateIp(x[i])) return x[i].replace(/^::ffff:/i, '');
  const s = String((req.socket && req.socket.remoteAddress) || '');
  if (!isPrivateIp(s)) return s.replace(/^::ffff:/i, '');
  return x[x.length - 1] || s || 'unknown';
}
function limited(map, ip, limit) { const now = Date.now(); if (map.size > 5000) for (const [k, v] of map) if (!v.some((t) => now - t < 15 * 60_000)) map.delete(k); const a = (map.get(ip) || []).filter((t) => now - t < 15 * 60_000); map.set(ip, a); return a.length >= limit; }
function rateLimited(ip) { return limited(attempts, ip, 10); }
function readRateLimited(ip) { return limited(readAttempts, ip, 30); }
function noteFail(ip, read) { const m = read ? readAttempts : attempts; m.get(ip)?.push(Date.now()) ?? m.set(ip, [Date.now()]); }
function currentUser(req) {
  const tok = parseCookies(req).sid; if (!tok) return null;
  const row = db.prepare('SELECT u.id,u.email,u.name,u.role,u.pw_set,u.photo,u.lang,u.perms,u.projects,u.pass AS pass0,s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get(tok);
  if (!row || row.expires < Date.now()) { if (row) db.prepare('DELETE FROM sessions WHERE token=?').run(tok); return null; }
  return row;
}
function sameOrigin(req) { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch { return false; } }


// ---------- problem meters (unique per meter) and technician visits ----------
const NOSTATUS = "(problem IS NULL OR problem='' OR problem='N-A' OR problem='بدون حالة')";
function latestShipDate() { const r = db.prepare('SELECT MAX(date) d FROM shipments').get(); return r && r.d; }
const manualSet = (resolvedOnly) => new Set(db.prepare('SELECT serial FROM visits WHERE manual=1' + (resolvedOnly ? ' AND resolved=1' : '')).all().map((x) => x.serial));
const FIXED_REASONS0 = ['مشكلة توصيلات', 'مشكلة مودم', 'الشريحة مش مطابقة للسيستم']; // when the shipment is SOLVED
const FIELD_REASONS0 = ['شاشة العداد لا تعمل', 'سلك العداد', 'لا يوجد عداد', 'مشكلة مودم']; // when it is NOT solved
if (!db.prepare("SELECT 1 FROM proj_reasons WHERE project='water' LIMIT 1").get()) { const ri = db.prepare('INSERT INTO proj_reasons(project,kind,label,sort) VALUES(?,?,?,?)'); FIXED_REASONS0.forEach((l, i) => ri.run('water', 'solved', l, i)); FIELD_REASONS0.forEach((l, i) => ri.run('water', 'problem', l, i)); }
const waterReasons = () => { const r = reasonsFor('water'); return { solved: r.solved.map((x) => x.label), field: r.problem.map((x) => x.label) }; };
const DEFAULT_REASONS = ['فني ميداني', 'حل عن بعد', 'إعادة تشغيل العداد', 'استبدال العداد', 'تغيير الشريحة', 'تم الحل من العميل'];
function pendingMeters(date) {
  // "In progress" group: meters whose shipments have no status yet, one row per meter, minus the ones already given a manual result.
  const man = manualSet(); const by = new Map();
  for (const x of db.prepare(`SELECT serial, unit, COUNT(*) n FROM shipments WHERE date=? AND serial<>'' AND ${NOSTATUS} GROUP BY serial, unit`).all(date)) { if (man.has(x.serial)) continue; const e = by.get(x.serial) || { serial: x.serial, unit: x.unit || '', shipments: 0, problem: 'N-A' }; e.shipments += x.n; by.set(x.serial, e); }
  const dd = new Map(); for (const x of db.prepare(`SELECT serial, MIN(sdate) a, MAX(sdate) b FROM shipments WHERE date=? AND serial<>'' AND ${NOSTATUS} GROUP BY serial`).all(date)) dd.set(x.serial, x); for (const e of by.values()) { const x = dd.get(e.serial); e.sdate = x ? (x.a && x.b && x.a !== x.b ? x.a + ' ، ' + x.b : x.a || x.b || '') : ''; }
  return [...by.values()].sort((a, b) => b.shipments - a.shipments || String(a.serial).localeCompare(String(b.serial)));
}
function problemMeters(date) {
  // One row per meter (no duplicates). A meter with several problem types shows its most frequent one.
  const rows = db.prepare(`SELECT serial, unit, problem, COUNT(*) n FROM shipments WHERE date=? AND serial<>'' AND NOT ${NOSTATUS} GROUP BY serial, problem`).all(date);
  const by = new Map(); const man = manualSet(true);
  for (const x of db.prepare(`SELECT serial, unit, COUNT(*) n FROM shipments WHERE date=? AND serial IN (SELECT serial FROM visits WHERE manual=1 AND resolved=0) AND ${NOSTATUS} GROUP BY serial, unit`).all(date)) by.set(x.serial, { serial: x.serial, unit: x.unit, shipments: x.n, problem: 'manual-unresolved', top: 99999 });
  for (const x of rows) { if (man.has(x.serial)) continue; const e = by.get(x.serial) || { serial: x.serial, unit: x.unit, shipments: 0, problem: x.problem, top: 0 }; e.shipments += x.n; if (x.n > e.top) { e.top = x.n; e.problem = canonProblem(x.problem); e.unit = x.unit || e.unit; } by.set(x.serial, e); }
  try { for (const x of db.prepare("SELECT serial, problem, problem_raw FROM water_problems WHERE status='open' AND source LIKE 'upload #%'").all()) { const e = by.get(x.serial); if (e) { e.problem = x.problem; e.problem_raw = x.problem_raw || ''; } else by.set(x.serial, { serial: x.serial, unit: '', shipments: 0, problem: x.problem, problem_raw: x.problem_raw || '', top: -1 }); } } catch {}
  return [...by.values()].map(({ top, ...e }) => e).sort((a, b) => b.shipments - a.shipments || String(a.serial).localeCompare(String(b.serial)));
}
function visitsList() {
  const d = latestShipDate(); const live = new Map();
  if (d) for (const m of db.prepare(`SELECT serial, COUNT(*) n, MAX(problem) pr, MAX(unit) unit FROM shipments WHERE date=? AND serial<>'' GROUP BY serial`).all(d)) live.set(m.serial, m);
  return db.prepare('SELECT * FROM visits ORDER BY visited DESC, serial').all().map((v) => { const l = live.get(v.serial); const pr = canonProblem(v.problem || (l && !/^(N-A|بدون حالة)?$/.test(l.pr || '') ? l.pr : '')) || '';
    return { serial: v.serial, unit: (l && l.unit) || '', problem: pr, shipments: l ? l.n : (v.shipments || 0), resolved: v.resolved === null ? null : !!v.resolved, visited: v.visited || '', note: v.note || '', reason: v.reason || v.note || '', manual: !!v.manual }; });
}
function ingestVisits(rows) {
  const d = latestShipDate(); const up = db.prepare("INSERT INTO visits(serial,resolved,visited,problem,shipments,note,reason,updated) VALUES(?,?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(serial) DO UPDATE SET reason=COALESCE(NULLIF(excluded.reason,''),reason),  resolved=excluded.resolved, visited=COALESCE(excluded.visited,visited), problem=COALESCE(NULLIF(excluded.problem,''),problem), shipments=COALESCE(excluded.shipments,shipments), note=COALESCE(excluded.note,note), updated=CURRENT_TIMESTAMP");
  let n = 0; db.exec('BEGIN');
  try { for (const x of rows) { const serial = normDigits(String(x.serial ?? '')).trim(); if (!serial) continue;
      const cnt = d ? db.prepare('SELECT COUNT(*) c FROM shipments WHERE date=? AND serial=?').get(d, serial).c : 0;
      up.run(serial, x.resolved === true || x.resolved === 1 || x.resolved === '1' || x.resolved === 'resolved' ? 1 : x.resolved === false || x.resolved === 0 || x.resolved === '0' || x.resolved === 'unresolved' ? 0 : null, /^\d{4}-\d{2}-\d{2}/.test(String(x.visited || '')) ? String(x.visited).slice(0, 10) : null, String(x.status || x.problem || ''), Number.isFinite(+x.shipments) && x.shipments !== '' && x.shipments != null ? +x.shipments : (cnt || null), x.note ? String(x.note).slice(0, 300) : null, x.reason ? String(x.reason).slice(0, 200) : null); n++; }
    db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  return n;
}
function adjustRep(rep) {
  // Manual results (set in the dashboard) move meters between groups. Only for the day that has shipment details.
  const d = latestShipDate(); if (!rep || rep.date !== d || !rep.totals) return rep;
  // Same source as the status cards: the CURRENT shipments of the latest day (not the snapshot taken at pull time, which can be older than the shipments and made the manual subtraction remove meters it never contained). The stored report is not touched.
  { const cur = db.prepare('SELECT id, amount, serial, unit, problem, sdate date FROM shipments WHERE date=?').all(d); if (cur.length) { rep = { ...rep, ...buildReport(cur, d) }; const tt = rep.totals; tt.problemPct = tt.shipments ? Math.round((tt.problemShipments / tt.shipments) * 1000) / 10 : 0; } }
  const man = db.prepare('SELECT serial, resolved FROM visits WHERE manual=1').all(); if (!man.length) return rep;
  const r = JSON.parse(JSON.stringify(rep)); const t = r.totals; const q = db.prepare('SELECT amount, unit, problem FROM shipments WHERE date=? AND serial=?');
  const typeOf = (k) => r.types.find((x) => x.raw === k || x.key === k);
  const bump = (k, label, dm, ds) => { let e = typeOf(k); if (!e) { if (dm < 0 || ds < 0) return; e = { key: k, raw: k, label, meters: 0, shipments: 0 }; r.types.push(e); } e.meters += dm; e.shipments += ds; };
  for (const m of man) {
    const rows = q.all(d, m.serial); if (!rows.length) continue;
    const isNA = (x) => !x.problem || x.problem === 'N-A' || x.problem === 'بدون حالة'; const na = rows.filter(isNA), pr = rows.filter((x) => !isNA(x));
    const amt = (a) => a.reduce((s2, x) => s2 + (Number(x.amount) || 0), 0);
    if (m.resolved === 1) {
      t.shipments -= rows.length; t.meters -= 1; t.amount -= amt(rows);
      if (pr.length) { t.problemShipments -= pr.length; t.problemMeters -= 1; t.problemAmount -= amt(pr); }
      if (na.length) { t.naShipments -= na.length; t.naMeters -= 1; }
      const seen = new Set(); for (const x of rows) { const k = isNA(x) ? 'N-A' : canonProblem(x.problem); const e = typeOf(k); if (e) { e.shipments -= 1; if (!seen.has(k)) { e.meters -= 1; seen.add(k); } } }
      const bc = new Map(); for (const x of rows) { const c = (String(x.unit || '').match(/(GC[A-Z]\d+)/) || [])[1]; if (c) { const e = bc.get(c) || { n: 0, p: 0 }; e.n++; if (!isNA(x)) e.p++; bc.set(c, e); } }
      for (const [c, v] of bc) { const b = r.buildings.find((x) => x.code === c); if (b) { b.shipments -= v.n; b.problem -= v.p; b.meters -= 1; } }
    } else if (na.length && !pr.length) {
      // result "not resolved": the meter leaves "in progress" and becomes a field problem
      t.naShipments -= na.length; t.naMeters -= 1; t.problemShipments += na.length; t.problemMeters += 1; t.problemAmount += amt(na);
      bump('N-A', '', -1, -na.length); bump('manual-unresolved', 'لم يتم الحل (محدد يدويًا)', 1, na.length);
      const bc = new Map(); for (const x of na) { const c = (String(x.unit || '').match(/(GC[A-Z]\d+)/) || [])[1]; if (c) bc.set(c, (bc.get(c) || 0) + 1); }
      for (const [c, n] of bc) { const b = r.buildings.find((x) => x.code === c); if (b) b.problem += n; }
    }
  }
  // display only: subtracting manual results from a stored report that never contained those meters must not go below zero
  for (const k of ['shipments', 'meters', 'problemShipments', 'problemMeters', 'naShipments', 'naMeters', 'amount', 'problemAmount']) if (typeof t[k] === 'number' && t[k] < 0) t[k] = 0;
  for (const b of r.buildings || []) for (const k of ['shipments', 'problem', 'meters']) if (b[k] < 0) b[k] = 0;
  r.types = r.types.filter((x) => x.shipments > 0 || x.meters > 0).sort((a, b) => b.shipments - a.shipments);
  t.problemPct = t.shipments ? Math.round((t.problemShipments / t.shipments) * 1000) / 10 : 0;
  return r;
}
const cairoDay = (t) => { const x = t ? new Date(String(t).replace(' ', 'T') + (/Z|[+-]\d\d:?\d\d$/.test(String(t)) ? '' : 'Z')) : new Date(); return isNaN(x) ? '' : x.toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }); };
migrateLegacyFlat();
// old rows solved before the date was stored: best available date is the last time the row was saved
try { for (const r of db.prepare("SELECT date, id, updated FROM shipment_status WHERE state='success' AND resolved_at IS NULL").all()) db.prepare('UPDATE shipment_status SET resolved_at=? WHERE date=? AND id=?').run(cairoDay(r.updated), r.date, r.id); } catch (e) { console.error('resolved_at backfill failed', e.message); }
function setManual(serial, resolved, reason, who, note) {
  const d = latestShipDate(); const rows = d ? db.prepare('SELECT problem, COUNT(*) n FROM shipments WHERE date=? AND serial=? GROUP BY problem').all(d, serial) : [];
  if (!rows.length) throw Object.assign(new Error('العداد ده مش في تقرير النهارده'), { code: 404 });
  const cur = db.prepare('SELECT * FROM visits WHERE serial=?').get(serial); const n = rows.reduce((a, x) => a + x.n, 0);
  const prev = cur && !cur.manual ? JSON.stringify({ resolved: cur.resolved, reason: cur.reason, visited: cur.visited }) : (cur ? cur.prev : null);
  let today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }); if (resolved && cur && cur.manual && cur.resolved && cur.visited) today = cur.visited; // re-saving does not move the solve date
  db.prepare("INSERT INTO visits(serial,resolved,visited,problem,shipments,reason,manual,prev,by_user,note,updated) VALUES(?,?,?,?,?,?,1,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(serial) DO UPDATE SET note=excluded.note, resolved=excluded.resolved, visited=excluded.visited, problem=excluded.problem, shipments=excluded.shipments, reason=excluded.reason, manual=1, prev=excluded.prev, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP")
    .run(serial, resolved ? 1 : 0, today, canonProblem(rows.find((x) => x.problem && x.problem !== 'N-A')?.problem || '') || '', n, resolved ? String(reason || 'غير محدد').slice(0, 120) : null, prev, who || null, note ? String(note).slice(0, 300) : null);
}
function undoManual(serial) {
  const cur = db.prepare('SELECT * FROM visits WHERE serial=? AND manual=1').get(serial); if (!cur) throw Object.assign(new Error('مفيش تعديل يدوي للعداد ده'), { code: 404 });
  if (cur.prev) { const p = JSON.parse(cur.prev); db.prepare('UPDATE visits SET resolved=?, reason=?, visited=?, manual=0, prev=NULL, updated=CURRENT_TIMESTAMP WHERE serial=?').run(p.resolved, p.reason, p.visited, serial); }
  else db.prepare('DELETE FROM visits WHERE serial=?').run(serial);
}
const ingestAuthorized = (req) => { const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); const row = db.prepare("SELECT v FROM settings WHERE k='ingest_key_hash'").get(); const hv = crypto.createHash('sha256').update(tok).digest('hex'); return !!(tok && row && row.v.length === hv.length && crypto.timingSafeEqual(Buffer.from(hv), Buffer.from(row.v))); };

// Read-only key for the daily shipments job (owner decision 2026-12-13): a GET feed, nothing here writes.
const jobAuthorized = (req) => { const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); const row = db.prepare("SELECT v FROM settings WHERE k='job_key_hash'").get(); const hv = crypto.createHash('sha256').update(tok).digest('hex'); return !!(tok && row && row.v.length === hv.length && crypto.timingSafeEqual(Buffer.from(hv), Buffer.from(row.v))); };
// ---------- history (who / when / old / new) ----------
const meterState = (serial) => { const v = db.prepare('SELECT resolved, reason, note, visited FROM visits WHERE serial=? AND manual=1').get(serial); if (!v) return null; return { state: v.resolved ? 'solved' : 'not_solved', problem_type: v.resolved ? (v.reason || '') : (v.note || ''), solve_date: v.resolved ? (v.visited || '') : '' }; };
const shipState = (id) => { const d = latestShipDate(); const t = d ? db.prepare('SELECT state, note, closed, resolved_at FROM shipment_status WHERE date=? AND id=?').get(d, id) : null; return t ? { state: t.state, closed: !!t.closed, resolved_at: t.resolved_at || '' } : null; };
function audit(actor, action, entity, key, oldv, newv) { const o = oldv == null ? null : JSON.stringify(oldv), n = newv == null ? null : JSON.stringify(newv); if (o === n) return; db.prepare('INSERT INTO audit(actor,action,entity,key,old,new) VALUES(?,?,?,?,?,?)').run(actor || 'system', action, entity, String(key), o, n); }
function recordRecharges(rows, day, stamp) {
  // rows: raw puller rows (already validated). Keeps every response per recharge ID; logs changes (status, docstatus, disappeared, back).
  const first = db.prepare('SELECT COUNT(*) c FROM recharges').get().c === 0; const get = db.prepare('SELECT * FROM recharges WHERE id=?'); const seen = new Set();
  const ins = db.prepare('INSERT INTO recharges(id,serial,unit,amount,tx,recharged,docstatus,first_seen,last_seen,gone) VALUES(?,?,?,?,?,?,?,?,?,0)');
  const upd = db.prepare('UPDATE recharges SET serial=?, unit=?, amount=?, tx=?, recharged=?, docstatus=?, last_seen=?, gone=0 WHERE id=?');
  const ev = db.prepare('INSERT INTO recharge_events(rid,serial,event,old,new) VALUES(?,?,?,?,?)'); let changes = 0;
  db.exec('BEGIN');
  try {
    for (const r of rows) { seen.add(r.id); const cur = get.get(r.id);
      if (!cur) { ins.run(r.id, r.serial, r.unit, r.amount == null ? null : Number(r.amount), r.date, r.recharged, r.docstatus, stamp, stamp); if (!first) { ev.run(r.id, r.serial, 'new', null, r.recharged || 'ok'); changes++; } continue; }
      if ((cur.recharged || '') !== (r.recharged || '')) { ev.run(r.id, r.serial, 'recharge_status', cur.recharged || 'ok', r.recharged || 'ok'); changes++; }
      if (Number(cur.docstatus) !== Number(r.docstatus)) { ev.run(r.id, r.serial, 'docstatus', String(cur.docstatus), String(r.docstatus)); changes++; }
      if (cur.gone) { ev.run(r.id, r.serial, 'reappeared', 'gone', 'back'); changes++; }
      upd.run(r.serial || cur.serial, r.unit, r.amount == null ? null : Number(r.amount), r.date, r.recharged, r.docstatus, stamp, r.id); }
    for (const g of db.prepare('SELECT id, serial FROM recharges WHERE gone=0').all()) if (!seen.has(g.id)) { db.prepare('UPDATE recharges SET gone=1 WHERE id=?').run(g.id); ev.run(g.id, g.serial, 'disappeared', 'present', 'gone'); changes++; }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); console.error('recordRecharges failed', e.message); }
  return changes;
}
// ---------- export: CSV, minimal XLSX (no dependency), clean SQLite copy ----------
const EXPORTS = {
  meters: "SELECT serial AS 'رقم العداد', CASE WHEN resolved=1 THEN 'تم الحل' ELSE 'لم يُحل' END AS 'الحالة', CASE WHEN resolved=1 THEN reason ELSE note END AS 'نوع المشكلة/الحل', visited AS 'تاريخ الحل', by_user AS 'بواسطة', updated AS 'آخر تحديث (UTC)' FROM visits WHERE manual=1 ORDER BY updated DESC",
  history: "SELECT id, at AS 'الوقت (UTC)', actor AS 'مين', action AS 'العملية', entity AS 'النوع', key AS 'المفتاح', old AS 'قبل', new AS 'بعد' FROM audit ORDER BY id DESC",
  recharges: "SELECT id, serial, unit, amount, tx AS 'وقت العملية', COALESCE(NULLIF(recharged,''),'ok') AS 'رد الشحن', docstatus, first_seen AS 'أول ظهور', last_seen AS 'آخر ظهور', gone AS 'اختفى' FROM recharges ORDER BY tx DESC",
  recharge_events: "SELECT id, at AS 'الوقت (UTC)', rid, serial, event, old, new FROM recharge_events ORDER BY id DESC",
  pulls: "SELECT id, at AS 'الوقت (UTC)', date, rows, meters, added, removed, source, status, note FROM pulls ORDER BY id DESC",
  shipments_latest: "SELECT date, id, amount, serial, unit, problem, sdate FROM shipments WHERE date=(SELECT MAX(date) FROM shipments)",
  water_problems: "SELECT serial AS 'رقم العداد', problem AS 'المشكلة', CASE WHEN status='solved' THEN 'محلول' ELSE 'مفتوح' END AS 'الحالة', updated AS 'آخر تحديث', source AS 'المصدر' FROM water_problems ORDER BY serial",
  proj_problems: "SELECT project AS 'المشروع', serial AS 'رقم العداد', reason AS 'سبب المشكلة', CASE WHEN resolved=1 THEN 'تم الحل' ELSE 'لم يُحل' END AS 'الحالة', solved_reason AS 'سبب الحل', by_user AS 'بواسطة', updated AS 'آخر تحديث (UTC)' FROM proj_problems ORDER BY updated DESC",
  solved_shipments: "SELECT project AS 'المشروع', id, serial, unit, amount, tx AS 'وقت العملية', solved_at AS 'اتحلت (UTC)', reopened_at AS 'رجعت (UTC)' FROM solved_shipments ORDER BY solved_at DESC",
  shipment_status: "SELECT date, id, state, note, closed, resolved_at, by_user, updated FROM shipment_status ORDER BY updated DESC",
};
// ---- fleet state: the modem and meter records ingested from a survey file. One current run; a newer one replaces it.
const fleetReady = () => {
  // an older layout keyed meters by serial alone; the survey lists a serial under two modems, so key on modem+serial
  try {
    const t = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='fleet_meters'").get();
    if (t && t.sql && t.sql.indexOf('PRIMARY KEY(run_id,gwid,serial)') < 0) {
      db.exec('DROP TABLE IF EXISTS fleet_meters'); db.exec('DROP TABLE IF EXISTS fleet_modems'); db.exec('DROP TABLE IF EXISTS fleet_runs');
    }
  } catch {}
  db.exec("CREATE TABLE IF NOT EXISTS fleet_runs(id INTEGER PRIMARY KEY, at TEXT NOT NULL, source TEXT, modems_total INTEGER, modems_online INTEGER, modems_offline INTEGER, meters_total INTEGER, meters_online INTEGER, meters_problem INTEGER, meters_never_read INTEGER, buckets TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP)");
  db.exec("CREATE TABLE IF NOT EXISTS fleet_modems(run_id INTEGER NOT NULL, gwid TEXT NOT NULL, status TEXT, grp TEXT, meters INTEGER, PRIMARY KEY(run_id,gwid))");
  db.exec("CREATE TABLE IF NOT EXISTS fleet_meters(run_id INTEGER NOT NULL, gwid TEXT NOT NULL, serial TEXT NOT NULL, model TEXT, state TEXT, err TEXT, PRIMARY KEY(run_id,gwid,serial))");
};
const fleetState = () => { try { fleetReady(); const r = db.prepare('SELECT * FROM fleet_runs ORDER BY id DESC LIMIT 1').get(); if (!r) return null; let b = {}; try { b = JSON.parse(r.buckets || '{}'); } catch {} return Object.assign({}, r, { buckets: b }); } catch { return null; } };
// ---- what the night job counts as a meter ----
// The job's state table only ever grows (INSERT OR IGNORE from the map every run, no DELETE anywhere), so its own
// meters_total is the size of that table, not a population: it carries rows from earlier days and meters that are no
// longer in the fleet. The number that belongs on the screen is the meters of today's fleet survey plus the sheet
// meters the job's map adds for the modems whose list could not be read, and nothing carried over.
const nightMapPairs = () => {
  const out = [];
  try {
    for (const line of fs.readFileSync(path.join(NIGHT_SRC, 'meter_map.csv'), 'utf8').split('\n')) {
      const c = line.trim().split(',');
      if (c.length < 2 || !c[0] || c[0].startsWith('#')) continue;
      out.push(c[0] + '|' + c[1]);
    }
  } catch {}
  return out;
};
// the (modem, meter) pairs the day's own sheet holds: the only meters the dashboard may count
const SHEET_PAIRS = new Map();
const SHEET_METER_IDX = new Map();
const legacySheetPairs = (plan) => {
  const ck = plan.days.join(',') + '|' + plan.key + '|' + legacySheetStamp(plan.days, plan.key);
  if (SHEET_PAIRS.has(ck)) return SHEET_PAIRS.get(ck);
  const set = new Set();
  try {
    const head = legacySheetHead(plan.days, plan.key);
    const low = head.cols.map((x) => String(x).toLowerCase().trim());
    const iG = low.indexOf('gateway name (modem)'); const iS = low.indexOf('meter id');
    if (iG >= 0 && iS >= 0) for (const r of legacySheetRows(plan.days, plan.key, plan.from, plan.to)) {
      const g = String(r[iG] == null ? '' : r[iG]).trim(); const se = String(r[iS] == null ? '' : r[iS]).trim();
      if (g && se) set.add(g + '|' + se);
    }
  } catch {}
  if (SHEET_PAIRS.size > 4) SHEET_PAIRS.clear();
  SHEET_PAIRS.set(ck, set);
  return set;
};
// every row the day's meter sheet holds for one serial: the gateway it names, the port, the building and the unit.
// This is what the excluded lists are built from, so "the sheet says" always means the sheet, never a guess.
const legacySheetMeterIndex = (plan) => {
  const ck = plan.days.join(',') + '|' + plan.key + '|' + legacySheetStamp(plan.days, plan.key);
  if (SHEET_METER_IDX.has(ck)) return SHEET_METER_IDX.get(ck);
  const map = new Map();
  try {
    const head = legacySheetHead(plan.days, plan.key);
    const low = head.cols.map((x) => String(x).toLowerCase().trim());
    const iG = low.indexOf('gateway name (modem)'); const iS = low.indexOf('meter id');
    const iP = low.indexOf('modem number'); const iB = low.indexOf('building number');
    const iN = low.indexOf('legacy building'); const iU = low.indexOf('legacy unit');
    const at = (r, i) => (i >= 0 && r[i] != null ? String(r[i]).trim() : '');
    if (iG >= 0 && iS >= 0) for (const r of legacySheetRows(plan.days, plan.key, plan.from, plan.to)) {
      const g = at(r, iG); const se = at(r, iS);
      if (!g || !se) continue;
      const list = map.get(se) || [];
      list.push({ gw: g, port: at(r, iP), building: at(r, iB), building_name: at(r, iN), unit: at(r, iU) });
      map.set(se, list);
    }
  } catch {}
  if (SHEET_METER_IDX.size > 4) SHEET_METER_IDX.clear();
  SHEET_METER_IDX.set(ck, map);
  return map;
};
const FIELD_EXCLUDED = {
  add: 'needs adding to the modem config',
  map: 'sheet mapping wrong or duplicated',
  none: 'not in the sheet at all',
};
const nightFieldExcluded = (rows, plan) => {
  const idx = legacySheetMeterIndex(plan);
  return rows.map((m) => {
    const hit = idx.get(String(m.serial)) || [];
    const gws = [...new Set(hit.map((x) => x.gw))];
    const here = hit.find((x) => x.gw === String(m.gwid)) || null;
    const cat = !hit.length ? FIELD_EXCLUDED.none
      : (!here || gws.length > 1) ? FIELD_EXCLUDED.map
      : FIELD_EXCLUDED.add;
    return { category: cat, gwid: String(m.gwid), serial: String(m.serial),
      building: here ? bldJoin(here.building, here.building_name) : '',
      unit: here ? here.unit : '', port: here ? here.port : '',
      sheet_gateways: gws.join(', ') };
  }).sort((a, b) => (a.category === b.category ? (a.gwid === b.gwid ? String(a.serial).localeCompare(String(b.serial)) : a.gwid.localeCompare(b.gwid)) : a.category.localeCompare(b.category)));
};
const nightMeterScope = (fl, sheet) => {
  const keys = new Set();
  for (const r of db.prepare('SELECT gwid, serial FROM fleet_meters WHERE run_id=?').all(fl.id)) keys.add(r.gwid + '|' + r.serial);
  const survey = keys.size;
  let added = 0; let dropped = 0;
  for (const k of nightMapPairs()) {
    if (keys.has(k)) continue;
    // a meter the day's sheet does not hold is not a meter we count, however the map got it
    if (sheet && !sheet.has(k)) { dropped++; continue; }
    keys.add(k); added++;
  }
  return { total: keys.size, survey, added, dropped };
};
// a finished daily run whose readout belongs to today (Cairo): only then does the night job drive the screen
const nightDoneToday = () => {
  try {
    { const fl0 = fleetState(); if (fl0 && /^broker survey/.test(String(fl0.source || ''))) return null; }
    nightTable();
    const r = db.prepare("SELECT * FROM night_runs WHERE mode='daily' AND status='done' AND readout IS NOT NULL ORDER BY id DESC LIMIT 1").get();
    if (!r) return null;
    const stamp = String(r.finished_at || r.started_at || '').replace(' ', 'T');
    const when = new Date(stamp + (/Z|[+-]\d\d:?\d\d$/.test(stamp) ? '' : 'Z'));
    if (isNaN(when.getTime())) return null;
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(when);
    if (day !== nightCairoDay()) return null;
    let ro = null; try { ro = JSON.parse(r.readout); } catch { return null; }
    return { id: r.id, at: r.finished_at || r.started_at, readout: ro };
  } catch { return null; }
};
const fleetIngest = (j) => {
  fleetReady();
  const gws = Array.isArray(j.gateways) ? j.gateways : [];
  const at = String(j.generated_at || new Date().toISOString()).slice(0, 19);
  const b = j.buckets || {};
  const num = (v) => Number(v) || 0;
  let online = 0, offline = 0, meters = 0;
  const gm = []; const mm = [];
  for (const g of gws) {
    const gw = String(g.gwid || '').trim(); if (!gw) continue;
    const st = String(g.status || '').toLowerCase();
    if (st === 'online') online++; else offline++;
    const list = Array.isArray(g.meters) ? g.meters : [];
    gm.push([gw, st || null, String(g.group || ''), list.length]);
    for (const m of list) { const se = String(m.serial == null ? '' : m.serial).trim(); if (!se) continue; mm.push([gw, se, m.model || null, String(m.state || ''), String(m.error || '')]); meters++; }
  }
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM fleet_meters'); db.exec('DELETE FROM fleet_modems'); db.exec('DELETE FROM fleet_runs');
    const id = db.prepare('INSERT INTO fleet_runs(at, source, modems_total, modems_online, modems_offline, meters_total, meters_online, meters_problem, meters_never_read, buckets) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(at, String(j.source || ''), gws.length, online, offline, meters, num(b.online), num(b.meter_problem), num(b.never_read), JSON.stringify(b)).lastInsertRowid;
    const im = db.prepare('INSERT OR REPLACE INTO fleet_modems(run_id, gwid, status, grp, meters) VALUES(?,?,?,?,?)');
    for (const r of gm) im.run(id, r[0], r[1], r[2], r[3]);
    const imm = db.prepare('INSERT OR REPLACE INTO fleet_meters(run_id, gwid, serial, model, state, err) VALUES(?,?,?,?,?,?)');
    for (const r of mm) imm.run(id, r[0], r[1], r[2], r[3], r[4]);
    db.exec('COMMIT');
    return { ok: true, id, at, modems: gws.length, modems_online: online, modems_offline: offline, meters, buckets: b };
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
};
const METER_BLD = new Map();
const legacyMeterBuildings = (plan) => {
  const ck = plan.days.join(',') + '|' + plan.key + '|' + legacySheetStamp(plan.days, plan.key);
  if (METER_BLD.has(ck)) return METER_BLD.get(ck);
  let map = new Map();
  try { const mr = legacyMeterRows(plan); map = new Map(mr.rows.map((r) => [String(r.serial), { building: r.building || '', more_buildings: r.more_buildings || 0 }])); } catch {}
  if (METER_BLD.size > 4) METER_BLD.clear();
  METER_BLD.set(ck, map); return map;
};
// ---- building fallback: building names kept only for records that have none. Never overrides a stored building.
const BFB_JUNK = new Set(['', '0', '#n/a', '#ref!', '#value!', '#div/0!', '#name?', '-', 'n/a', 'na', 'null', 'none', 'nan']);
const bfbClean = (v) => { const t = String(v == null ? '' : v).trim(); return BFB_JUNK.has(t.toLowerCase()) ? '' : t; };
const bfbModem = (v) => { const t = String(v == null ? '' : v).trim(); if (!t) return ''; if (/^XL/i.test(t)) return t.toUpperCase(); return /^\d+$/.test(t) ? 'XL' + t.padStart(5, '0') + '_4GR4' : t; };
const bfbReady = () => {
  db.exec("CREATE TABLE IF NOT EXISTS building_fallback(serial TEXT PRIMARY KEY, building TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS building_fallback_modem(gwid TEXT PRIMARY KEY, building TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS building_runs(id INTEGER PRIMARY KEY, at TEXT, source TEXT, meters INTEGER, modems INTEGER, ambiguous_meters INTEGER, skipped_modems INTEGER, created TEXT DEFAULT CURRENT_TIMESTAMP)");
};
// how a building is shown: the sheet's name first, then the building number. A stored name is left alone.
const bldJoin = (stored, name) => {
  const b = String(stored == null ? '' : stored).trim();
  const n = String(name == null ? '' : name).trim();
  if (!n) return b;
  if (!b) return n;
  if (b.toLowerCase() === n.toLowerCase()) return b;
  if (!/^\d+$/.test(b)) return b;
  return n + ' - ' + b;
};
const bldKind = (v) => { const t = String(v || '').trim(); if (!t) return 'none'; if (t.indexOf(' - ') > 0) return 'joined'; return /^\d+$/.test(t) ? 'number_only' : 'name_only'; };
const bfbRun = () => { try { bfbReady(); return db.prepare('SELECT * FROM building_runs ORDER BY id DESC LIMIT 1').get() || null; } catch { return null; } };
const bfbMaps = () => {
  const empty = { meters: new Map(), modems: new Map() };
  try {
    bfbReady(); if (!bfbRun()) return empty;
    return { meters: new Map(db.prepare('SELECT serial, building FROM building_fallback').all().map((x) => [String(x.serial), x.building])),
      modems: new Map(db.prepare('SELECT gwid, building FROM building_fallback_modem').all().map((x) => [String(x.gwid), x.building])) };
  } catch { return empty; }
};
// rows: [meter, modem, building] straight from the sheet; a meter with two different buildings is left alone
const bfbIngest = (j) => {
  bfbReady();
  const rows = Array.isArray(j.rows) ? j.rows : [];
  const mb = new Map(); const amb = new Set(); const gb = new Map();
  for (const r of rows) {
    const serial = String((r && r[0]) == null ? '' : r[0]).trim();
    const gw = bfbModem(r && r[1]);
    const b = bfbClean(r && r[2]);
    if (!b) continue;
    if (serial) { const had = mb.get(serial); if (had && had !== b) amb.add(serial); else mb.set(serial, b); }
    if (gw) { const set = gb.get(gw) || new Set(); set.add(b); gb.set(gw, set); }
  }
  for (const k of amb) mb.delete(k);
  const modems = []; let skipped = 0;
  for (const [gw, set] of gb) { if (set.size === 1) modems.push([gw, [...set][0]]); else skipped++; }
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM building_fallback'); db.exec('DELETE FROM building_fallback_modem'); db.exec('DELETE FROM building_runs');
    const ins = db.prepare('INSERT OR REPLACE INTO building_fallback(serial, building) VALUES(?,?)');
    for (const [k, v] of mb) ins.run(k, v);
    const insm = db.prepare('INSERT OR REPLACE INTO building_fallback_modem(gwid, building) VALUES(?,?)');
    for (const [k, v] of modems) insm.run(k, v);
    const at = String(j.at || new Date().toISOString()).slice(0, 19);
    const id = db.prepare('INSERT INTO building_runs(at, source, meters, modems, ambiguous_meters, skipped_modems) VALUES(?,?,?,?,?,?)')
      .run(at, String(j.source || ''), mb.size, modems.length, amb.size, skipped).lastInsertRowid;
    db.exec('COMMIT');
    return { ok: true, id, at, rows: rows.length, meters: mb.size, modems: modems.length, ambiguous_meters: amb.size, skipped_modems: skipped };
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
};
// ---- unit fallback: the sheet's "unit" column, shown next to the building. Display only; never overrides a stored field.
const UFB_JUNK = new Set(['', '0', '#n/a', '#ref!', '#value!', '#div/0!', '#name?', '-', 'n/a', 'na', 'null', 'none', 'nan']);
const ufbClean = (v) => { const t = String(v == null ? '' : v).trim(); return UFB_JUNK.has(t.toLowerCase()) ? '' : t; };
const ufbReady = () => {
  db.exec("CREATE TABLE IF NOT EXISTS unit_fallback(serial TEXT PRIMARY KEY, unit TEXT NOT NULL)");
  db.exec("CREATE TABLE IF NOT EXISTS unit_runs(id INTEGER PRIMARY KEY, at TEXT, source TEXT, rows INTEGER, meters INTEGER, ambiguous_meters INTEGER, created TEXT DEFAULT CURRENT_TIMESTAMP)");
};
const ufbMap = () => { try { ufbReady(); return new Map(db.prepare('SELECT serial, unit FROM unit_fallback').all().map((x) => [String(x.serial), x.unit])); } catch { return new Map(); } };
// rows: [meter, modem, unit] straight from the sheet; empty, 0 and #N/A mean no unit; a meter with two different units is left alone
const ufbIngest = (j) => {
  ufbReady();
  const rows = Array.isArray(j.rows) ? j.rows : [];
  const mu = new Map(); const amb = new Set();
  for (const r of rows) {
    const serial = String((r && r[0]) == null ? '' : r[0]).trim();
    const u = ufbClean(r && r[2]);
    if (!serial || !u) continue;
    const had = mu.get(serial); if (had && had !== u) amb.add(serial); else mu.set(serial, u);
  }
  for (const k of amb) mu.delete(k);
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM unit_fallback'); db.exec('DELETE FROM unit_runs');
    const ins = db.prepare('INSERT OR REPLACE INTO unit_fallback(serial, unit) VALUES(?,?)');
    for (const [k, v] of mu) ins.run(k, v);
    const at = String(j.at || new Date().toISOString()).slice(0, 19);
    const id = db.prepare('INSERT INTO unit_runs(at, source, rows, meters, ambiguous_meters) VALUES(?,?,?,?,?)')
      .run(at, String(j.source || ''), rows.length, mu.size, amb.size).lastInsertRowid;
    db.exec('COMMIT');
    return { ok: true, id, at, rows: rows.length, meters: mu.size, ambiguous_meters: amb.size };
  } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
};
const csvOf = (cols, rows) => '\ufeff' + [cols, ...rows.map((r) => cols.map((c) => r[c]))].map((r2) => r2.map(csvCell).join(',')).join('\r\n');
function xlsxBuffer(sheets) {
  const esc = (v) => String(v ?? '').replace(/[&<>\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] || ''));
  const col = (i) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const files = []; const add = (name, data) => files.push({ name, data: Buffer.from(data, 'utf8') });
  add('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '</Types>');
  add('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  add('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets.map((s, i) => `<sheet name="${esc(s.name).slice(0, 31)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>');
  add('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + '</Relationships>');
  sheets.forEach((s, i) => { const all = [s.cols, ...s.rows.map((r) => s.cols.map((c) => r[c]))];
    add(`xl/worksheets/sheet${i + 1}.xml`, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView' + (s.rtl === true ? ' rightToLeft="1"' : '') + ' workbookViewId="0"/></sheetViews><sheetData>' + all.map((r, ri) => `<row r="${ri + 1}">` + r.map((v, ci) => v == null || v === '' ? '' : (typeof v === 'number' && Number.isFinite(v) ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`)).join('') + '</row>').join('') + '</sheetData></worksheet>'); });
  // zip (deflate)
  const crcT = (b) => zlib.crc32(b); const parts = [], cen = []; let off = 0;
  for (const f of files) { const nm = Buffer.from(f.name); const def = zlib.deflateRawSync(f.data); const crc = crcT(f.data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(0x00210000, 10); lh.writeUInt32LE(crc >>> 0, 14); lh.writeUInt32LE(def.length, 18); lh.writeUInt32LE(f.data.length, 22); lh.writeUInt16LE(nm.length, 26);
    parts.push(lh, nm, def);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(0x00210000, 12); ch.writeUInt32LE(crc >>> 0, 16); ch.writeUInt32LE(def.length, 20); ch.writeUInt32LE(f.data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    cen.push(ch, nm); off += 30 + nm.length + def.length; }
  const cd = Buffer.concat(cen); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cd, end]);
}
function cleanBackup() { // a consistent copy of the database WITHOUT users, sessions or keys
  const tmp = path.join(DATA_DIR, 'backup-' + Date.now() + '.db'); db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  const c = new DatabaseSync(tmp); try { c.exec("DROP TABLE IF EXISTS users; DROP TABLE IF EXISTS sessions; DELETE FROM settings WHERE k LIKE '%key%' OR k LIKE '%hash%'; VACUUM;"); } finally { c.close(); }
  const buf = fs.readFileSync(tmp); fs.unlinkSync(tmp); return buf;
}

// ---------- daily automatic backup (on the data volume) with a restore self-test ----------
const BACKUP_DIR = path.join(DATA_DIR, 'backups'); const BACKUP_KEEP = 3; // owner order 2026-12-13: keep the last 3, not 7 (the volume kept filling)
const DL_TICKETS = new Map(); // one-time download tickets for backup files
function runBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const day = cairoDay(); const file = path.join(BACKUP_DIR, 'app-' + day + '.db'); const tmp = file + '.part';
  try { fs.unlinkSync(tmp); } catch {} try { fs.unlinkSync(file); } catch {}
  db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  // restore test: open the copy, check integrity and that every table has the same row count as the live database
  const c = new DatabaseSync(tmp); let result;
  try {
    const integrity = c.prepare('PRAGMA integrity_check').get().integrity_check; const bad = [];
    for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all()) {
      const a = db.prepare(`SELECT COUNT(*) n FROM "${t.name}"`).get().n; let b = -1; try { b = c.prepare(`SELECT COUNT(*) n FROM "${t.name}"`).get().n; } catch {}
      if (a !== b) bad.push(t.name + ':' + a + '/' + b);
    }
    result = { ok: integrity === 'ok' && !bad.length, day, integrity, mismatched: bad, bytes: fs.statSync(tmp).size, at: new Date().toISOString() };
  } finally { c.close(); }
  if (result.ok) { fs.renameSync(tmp, file); } else { try { fs.unlinkSync(tmp); } catch {} }
  const old = fs.readdirSync(BACKUP_DIR).filter((f) => /^app-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse().slice(BACKUP_KEEP);
  for (const f of old) { try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch (e) { console.error('old backup delete failed', f, e.message); } }
  db.prepare("INSERT INTO settings(k,v) VALUES('last_backup',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(result));
  if (!result.ok) console.error('BACKUP RESTORE TEST FAILED', JSON.stringify(result)); else console.log('backup ok', day, result.bytes + ' bytes');
  return result;
}
function backupIfDue() {
  try {
    const hr = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hour12: false }).format(new Date()));
    const last = db.prepare("SELECT v FROM settings WHERE k='last_backup'").get(); let ld = ''; try { const j = JSON.parse(last.v); if (j.ok) ld = j.day; } catch {}
    if (hr >= 3 && ld !== cairoDay()) runBackup();
  } catch (e) { console.error('backup failed', e.message); }
}

// ---------- numbered schema migrations ----------
// Every change to the data layout from now on is a new entry here. Each runs once, inside a transaction, after an automatic safety copy.
// Version 1 = the layout as it was before this runner existed (tables above, addCol columns, elec_reasons_v2, dashboard layout v2). It changes nothing.
db.exec('CREATE TABLE IF NOT EXISTS schema_version(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
const MIGRATIONS = [
  { version: 1, name: 'baseline (existing layout, no data change)', up: () => {} },
];
function runMigrations() {
  const done = new Set(db.prepare('SELECT version FROM schema_version').all().map((r) => r.version));
  for (const m of MIGRATIONS.slice().sort((a, b) => a.version - b.version)) {
    if (done.has(m.version)) continue;
    if (m.version > 1) { fs.mkdirSync(BACKUP_DIR, { recursive: true }); const f = path.join(BACKUP_DIR, 'pre-migration-v' + m.version + '.db'); try { fs.unlinkSync(f); } catch {} db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`); }
    db.exec('BEGIN');
    try { m.up(); db.prepare('INSERT INTO schema_version(version,name,applied_at) VALUES(?,?,?)').run(m.version, m.name, new Date().toISOString()); db.exec('COMMIT'); console.log('migration applied: v' + m.version, m.name); }
    catch (e) { db.exec('ROLLBACK'); console.error('MIGRATION FAILED v' + m.version, e.message); throw e; }
  }
}
// ---------- routes ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const STATIC = new Map();
const AUDITED = { '/api/meter-set': 'meter', '/api/meter-apply': 'meter', '/api/visit-set': 'meter', '/api/visit-undo': 'meter', '/api/shipment-status': 'shipment' };
async function handle(req, res) {
  const p = new URL(req.url, 'http://x').pathname; const ent = req.method === 'POST' ? AUDITED[p] : null; if (!ent) return handleCore(req, res);
  let key = '', before = null, actor = null;
  try { const u = currentUser(req); actor = u && u.email; const b = await readBody(req); key = ent === 'meter' ? normDigits(String(b.serial || '')).trim() : String(b.id ?? '').trim(); before = key ? (ent === 'meter' ? meterState(key) : shipState(key)) : null; } catch (e) { if (e.message !== 'bad json' && e.message !== 'too large') console.error('audit pre-read failed', e.message); }
  await handleCore(req, res);
  try { if (key && res.statusCode === 200) audit(actor, p.slice(5), ent, key, before, ent === 'meter' ? meterState(key) : shipState(key)); } catch (e) { console.error('audit failed', e.message); }
}
// ---------- the survey (2026-12-09): its own state, its own folder, and not one database row ----------
// A list of modems goes in (numbers and ranges, or a sheet of XL00001_4GR4), ten workers read them one after
// another from one ordered queue, and the sheet that comes out carries exactly the modems that went in.
const { spawn } = require('node:child_process');
const SCAN = { child: null, started: null };
// One-time text conversion of a survey that was stored with Arabic words (run by the older build): headers, status, details,
// meter reasons become English. Only text changes; the originals are copied to scan/orig-ar first. Runs at boot, does nothing when there is no Arabic.
(function scanToEnglish() {
  try {
    const dir = path.join(DATA_DIR, 'scan'); if (!fs.existsSync(dir)) return;
    const AR = /[\u0600-\u06ff]/; const files = ['state.json', 'results.csv', 'meters.csv'].filter((f) => fs.existsSync(path.join(dir, f)));
    if (!files.some((f) => AR.test(fs.readFileSync(path.join(dir, f), 'utf8')))) return;
    const bak = path.join(dir, 'orig-ar'); fs.mkdirSync(bak, { recursive: true });
    for (const f of files) { const b = path.join(bak, f); if (!fs.existsSync(b)) fs.copyFileSync(path.join(dir, f), b); }
    const word = (t) => String(t)
      .replace(/^تمام$/, 'ok').replace(/^عدادات مردّتش في المحاولة (\d+)$/, 'meters did not answer in attempt $1')
      .replace(/^مفيش رد على الاستعلام \(محاولة (\d+)\)$/, 'no reply to the info request (attempt $1)').replace(/^رد بقايمة عدادات فاضية$/, 'answered with an empty meter list');
    const st = { 'تمام': 'OK', 'فشل': 'Failed', 'رد غلط': 'Bad reply', 'موديم غير معروف': 'Unknown modem', 'متصل بدون عدادات': 'Online, no meters', 'مش بيرد': 'No reply', 'مستني': 'Waiting', 'شغال': 'Running', 'اتوقف': 'Stopped' };
    const walk = (o) => { if (Array.isArray(o)) return o.map(walk); if (o && typeof o === 'object') { const r = {}; for (const k of Object.keys(o)) r[k] = walk(o[k]); return r; } return typeof o === 'string' && AR.test(o) ? word(o) : o; };
    const fix = (f, fn) => { const fp = path.join(dir, f); if (fs.existsSync(fp)) { const t = fs.readFileSync(fp, 'utf8'); fs.writeFileSync(fp + '.tmp', fn(t)); fs.renameSync(fp + '.tmp', fp); } };
    fix('state.json', (t) => JSON.stringify(walk(JSON.parse(t))));
    fix('results.csv', (t) => t.split('\n').map((l, i) => {
      if (!AR.test(l)) return l;
      if (i === 0) return l.replace('الموديم', 'Modem').replace('الحالة', 'Status').replace('المحاولات', 'Attempts').replace('عدد العدادات', 'Meters').replace('عدادات ردّت', 'Meters answered').replace('الفيرموير', 'Firmware').replace('الإشارة', 'Signal').replace('مدة التشغيل', 'Uptime').replace('الثواني', 'Seconds').replace('التفاصيل', 'Details');
      const c = l.replace(/\r$/, '').split(','); const cr = /\r$/.test(l) ? '\r' : '';
      if (c.length >= 13) { const tail = c.slice(12).join(','); c[2] = st[c[2]] || c[2]; return c.slice(0, 12).concat([word(tail)]).join(',') + cr; }
      return l; }).join('\n'));
    fix('meters.csv', (t) => t.split('\n').map((l, i) => {
      if (!AR.test(l)) return l;
      if (i === 0) return l.replace('الموديم', 'Modem').replace('العداد', 'Meter').replace('الموديل', 'Model').replace('الحالة', 'Status').replace('السبب', 'Reason').replace('القراءة', 'Reading').replace('المحاولات', 'Attempts');
      return l.replace(/^([^,]*,[^,]*,[^,]*,)ردّ,/, '$1answered,').replace(/^([^,]*,[^,]*,[^,]*,)مردّش,/, '$1no answer,'); }).join('\n'));
    console.log('survey results converted to English; originals in scan/orig-ar');
  } catch (e) { console.error('scanToEnglish failed:', e.message); }
})();
// One-time, at boot: a finished run that was read before the meter identity rule existed gets the rule applied to what it
// already holds (a reply naming another meter no longer counts as answered). Reads nothing from any modem; a copy of the
// run is kept in scan/pre-identity first. A run read by this build carries identity_checked and is left alone.
setTimeout(function scanIdentityFix() {
  try {
    const dir = path.join(DATA_DIR, 'scan'); const sp = path.join(dir, 'state.json');
    if (!fs.existsSync(sp) || SCAN.child) return;
    const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
    // a pass of this fix that left a complete run marked unfinished (every modem done, last phase, no retry): mark it finished again
    const repair = st.identity_checked && st.finished === false && !st.retry && !st.stopped && !st.error && st.total > 0 && st.done === st.total && st.phase === st.phases;
    if (!repair && (st.identity_checked || st.finished !== true || !Array.isArray(st.rows) || !st.rows.length)) return;
    const bak = path.join(dir, 'pre-identity'); fs.mkdirSync(bak, { recursive: true });
    for (const f of ['state.json', 'results.csv', 'meters.csv']) if (fs.existsSync(path.join(dir, f)) && !fs.existsSync(path.join(bak, f))) fs.copyFileSync(path.join(dir, f), path.join(bak, f));
    const child = spawn('python3', [path.join(__dirname, 'scanjob', 'scan_survey.py'), '--reclassify'].concat(repair ? ['--finish'] : [], ['--state', sp, '--out-dir', dir]), { cwd: __dirname, env: Object.assign({}, process.env) });
    SCAN.child = child;
    child.stdout.on('data', (d) => console.log('scan: ' + String(d).trim().slice(0, 1500)));
    child.stderr.on('data', (d) => console.error('scan err: ' + String(d).trim().slice(0, 400)));
    child.on('exit', (c) => { console.log('scan identity fix exit ' + c); SCAN.child = null; });
    child.on('error', (e) => { console.error('scan identity fix failed: ' + e.message); SCAN.child = null; });
  } catch (e) { console.error('scanIdentityFix failed:', e.message); }
}, 3000);
function scanReadState() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'scan', 'state.json'), 'utf8')); } catch { return null; }
}
// A pass that was killed (the app restarted under it, or it was stopped hard) leaves the run marked unfinished, and the
// Retry button refuses to start on an unfinished run. This closes it out from the run's own state file: nothing is read
// from any modem and no meter answer is touched. Only a killed retry pass is closed; a killed first pass keeps the
// modems it never read, which are not a retry target.
function scanCloseRetry(done) {
  const finish = () => { if (done) done(); };
  try {
    const dir = path.join(DATA_DIR, 'scan'); const sp = path.join(dir, 'state.json');
    if (!fs.existsSync(sp) || SCAN.child) return finish();
    const st = JSON.parse(fs.readFileSync(sp, 'utf8'));
    if (!st || st.finished === true || !st.retry) return finish();
    const child = spawn('python3', [path.join(__dirname, 'scanjob', 'scan_survey.py'), '--close', '--state', sp, '--out-dir', dir], { cwd: __dirname, env: Object.assign({}, process.env) });
    SCAN.child = child;
    child.stdout.on('data', (d) => console.log('scan: ' + String(d).trim().slice(0, 400)));
    child.stderr.on('data', (d) => console.error('scan err: ' + String(d).trim().slice(0, 400)));
    child.on('exit', (code) => { console.log('scan close exit ' + code); SCAN.child = null; finish(); });
    child.on('error', (e) => { console.error('scan close failed: ' + e.message); SCAN.child = null; finish(); });
  } catch (e) { console.error('scanCloseRetry failed:', e.message); finish(); }
}
// At boot: a retry pass that was killed under a restart is closed out, so the Retry button works again.
setTimeout(function scanCloseKilledRetry() { scanCloseRetry(); }, 4000);
// The modem column of a sheet, found by itself (owner 2026-12-09: the modem column is not necessarily the first
// one, its header can be written in any spelling, and the position does not matter).
// 1. a header cell that names it: modem / modems / modem no / gateway / gwid / مودم / موديم and the like
// 2. no such header: the column that actually holds XL00001_4GR4 values, and nothing else is read
// A cell that is not in the XL00001_4GR4 form is skipped, never repaired: guessing a modem number is how the
// wrong modem gets surveyed.
const SCAN_HEADER_MODEM = {
  exact: ['modem', 'modems', 'modem no', 'modem number', 'modem id', 'gateway', 'gateway id', 'gwid', 'gw', 'device', 'device id',
    'المودم', 'مودم', 'رقم المودم', 'الموديم', 'موديم', 'رقم الموديم', 'الجهاز', 'جهاز'],
  has: ['modem', 'gateway', 'gwid', 'مودم', 'موديم'],
};
const SCAN_ID_RE = /^XL\s*0*(\d{1,6})\s*_\s*([A-Za-z0-9]{2,8})$/i;
function scanNormId(v) {
  const m = SCAN_ID_RE.exec(String(v == null ? '' : v).trim());
  return m ? 'XL' + String(Number(m[1])).padStart(5, '0') + '_' + m[2].toUpperCase() : null;
}
function scanColLetter(i) { let s = ''; let n = Number(i); do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; }
// ---- meter locations: his sheet (Meters No / Building / Customers Name) kept next to the survey data, applied to the Meters export ----
const LOC_DIR = () => path.join(DATA_DIR, 'scan');
const locKey = (v) => String(v == null ? '' : v).trim().replace(/\.0+$/, '');
const locEmpty = (v) => { const t = String(v == null ? '' : v).trim(); return t === '' || t === '0' || t === '#N/A'; };
const locNorm = (h) => String(h == null ? '' : h).toLowerCase().replace(/\s+/g, ' ').trim();
function locParse(rows) {
  let hi = -1, ki = -1, bi = -1, ni = -1;
  for (let r = 0; r < Math.min(rows.length, 10) && hi < 0; r++) {
    const hs = (rows[r] || []).map(locNorm);
    const k = hs.findIndex((x) => x === 'meters no' || x === 'meter no' || x === 'meters no.' || x === 'meter no.');
    const b = hs.indexOf('building');
    const n = hs.findIndex((x) => x === 'customers name' || x === 'customer name');
    if (k >= 0 && b >= 0 && n >= 0) { hi = r; ki = k; bi = b; ni = n; }
  }
  if (hi < 0) throw new Error('Could not find the columns "Meters No", "Building" and "Customers Name" in the first rows');
  const map = new Map(); let data = 0, dups = 0, blank = 0;
  for (const r of rows.slice(hi + 1)) {
    if (!r || !r.some((x) => String(x == null ? '' : x).trim() !== '')) continue;
    data++; const k = locKey(r[ki]); if (!k) { blank++; continue; }
    if (map.has(k)) { dups++; continue; }
    map.set(k, [String(r[bi] == null ? '' : r[bi]).trim(), String(r[ni] == null ? '' : r[ni]).trim()]);
  }
  return { map, data, dups, blank, cols: { key: rows[hi][ki], building: rows[hi][bi], name: rows[hi][ni] } };
}
function locLoad() {
  try {
    const dir = LOC_DIR(); const meta = JSON.parse(fs.readFileSync(path.join(dir, 'locations.meta.json'), 'utf8'));
    const rows = csvRows(fs.readFileSync(path.join(dir, 'locations.csv'), 'utf8').replace(/^\ufeff/, ''));
    const map = new Map(); for (const r of rows.slice(1)) if (r[0]) map.set(locKey(r[0]), [r[1] || '', r[2] || '']);
    return { meta, map };
  } catch { return null; }
}
const locValue = (loc, meter) => { const e = loc.map.get(locKey(meter)); if (!e) return ['Not listed', 'not_in_sheet']; const bv = String(e[0]).trim(); if (bv !== '' && bv !== '0') return [bv, bv === '#N/A' ? 'building_na' : 'building']; if (!locEmpty(e[1])) return [e[1], 'customer']; return ['Not listed', 'no_value']; }; // Building as written (a literal #N/A stays); empty or 0 takes the customer name; else Not listed
function locApplyCsv(csv, loc) { // adds Building after the Meter column of meters.csv
  const rows = csvRows(csv.replace(/^\ufeff/, '')); if (!rows.length) return csv;
  const out = rows.map((r, i) => { const a = r.slice(); a.splice(2, 0, i === 0 ? 'Building' : locValue(loc, r[1])[0]); return a; });
  return '\ufeff' + out.map((r) => r.map(csvCell).join(',')).join('\r\n');
}
// LOCKED RULE, from the owner (2026-12-09). The Building of a modem is decided exactly like this and is not to be
// changed, tuned or revisited without his explicit word: any real building on any of the modem's meters beats none,
// a literal #N/A is not a building when a real one exists, and when several real buildings appear the most frequent
// one wins (a tie goes to the first meter in the list). Only when no meter has a real building: #N/A if one meter has
// it, else the first meter's customer name, else Not listed.
// Modems sheet: one Building per modem, taken from its meters. Majority of the real building values; a tie goes to the
// first meter in the list. No building anywhere: the first meter's customer name; none of its meters in the sheet: Not listed.
function locModemValues(metersCsv, loc) {
  const rows = csvRows(String(metersCsv || '').replace(/^\ufeff/, '')); const per = new Map();
  for (const r of rows.slice(1)) { if (!r[0]) continue; if (!per.has(r[0])) per.set(r[0], []); per.get(r[0]).push(locValue(loc, r[1])); }
  const out = new Map(); let multi = 0;
  for (const [modem, vals] of per) {
    const bs = vals.filter((v) => v[1] === 'building').map((v) => v[0]); // a literal #N/A is not a building when a real one exists
    if (!bs.length && vals.some((v) => v[1] === 'building_na')) { out.set(modem, '#N/A'); continue; }
    if (bs.length) {
      const cnt = new Map(); for (const b of bs) cnt.set(b, (cnt.get(b) || 0) + 1);
      let best = bs[0]; for (const [b, n] of cnt) if (n > cnt.get(best)) best = b;
      if (cnt.size > 1) multi++; out.set(modem, best);
    } else { const c = vals.find((v) => v[1] === 'customer'); out.set(modem, c ? c[0] : 'Not listed'); }
  }
  return { map: out, multi };
}
function locApplyModemsCsv(csv, metersCsv, loc) { // adds Building after the Modem column of results.csv
  const rows = csvRows(csv.replace(/^\ufeff/, '')); if (!rows.length) return csv;
  const mv = locModemValues(metersCsv, loc).map;
  const out = rows.map((r, i) => { const a = r.slice(); a.splice(2, 0, i === 0 ? 'Building' : (mv.get(r[1]) || 'Not listed')); return a; });
  return '\ufeff' + out.map((r) => r.map(csvCell).join(',')).join('\r\n');
}
function locCoverage(loc) { // counts per case over the meter rows of the finished run
  const st = scanReadState(); const c = { building: 0, building_na: 0, customer: 0, not_in_sheet: 0, no_value: 0, meters: 0 };
  if (!st || !loc) return null;
  for (const r of st.rows || []) for (const m of r.meters || []) { c.meters++; c[locValue(loc, m.serial)[1]]++; }
  return c;
}
function scanRowsFromText(text) {
  const t = String(text || '');
  return t.includes('\t') ? t.split(/\r?\n/).map((l) => l.split('\t')) : csvRows(t);
}
function scanPickColumn(rows) {
  const width = rows.reduce((m, r) => Math.max(m, (r || []).length), 0);
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const cells = (rows[r] || []).map((c) => String(c == null ? '' : c));
    for (let c = 0; c < cells.length; c++) {
      const t = cells[c].toLowerCase().replace(/[_\-.]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!t) continue;
      if (SCAN_HEADER_MODEM.exact.includes(t) || SCAN_HEADER_MODEM.has.some((h) => t.includes(h))) {
        return { col: c, from: r + 1, header: cells[c].trim() };
      }
    }
  }
  let best = -1; let bestCount = 0;
  for (let c = 0; c < width; c++) {
    let n = 0;
    for (const row of rows) if (scanNormId((row || [])[c])) n++;
    if (n > bestCount) { bestCount = n; best = c; }
  }
  return { col: best, from: 0, header: null };
}
function scanIdsFromRows(rows) {
  const pick = scanPickColumn(rows || []);
  if (pick.col < 0) return { ids: [], col: -1, header: null, skipped: 0 };
  const ids = []; let skipped = 0;
  for (let r = pick.from; r < rows.length; r++) {
    const v = String(((rows[r] || [])[pick.col]) == null ? '' : (rows[r] || [])[pick.col]).trim();
    if (!v) continue;
    const id = scanNormId(v);
    if (id) ids.push(id); else skipped++;
  }
  return { ids, col: pick.col, header: pick.header, skipped };
}
function scanIds(text) { return scanIdsFromRows(scanRowsFromText(text)).ids; }
function scanBuildIds(numbers, suffix) {
  const nums = []; const seen = new Set();
  for (const part of String(numbers || '').replace(/\s/g, '').split(',')) {
    if (!part) continue;
    if (part.includes('-') && part.split('-').length === 2) {
      const [a, b] = part.split('-');
      if (/^\d+$/.test(a) && /^\d+$/.test(b)) {
        const lo = Math.min(Number(a), Number(b)); const hi = Math.max(Number(a), Number(b));
        for (let n = lo; n <= hi && n - lo < 5000; n++) if (!seen.has(n)) { seen.add(n); nums.push(n); }
      }
      continue;
    }
    if (/^\d+$/.test(part) && !seen.has(Number(part))) { seen.add(Number(part)); nums.push(Number(part)); }
  }
  return nums.map((n) => 'XL' + String(n).padStart(5, '0') + '_' + suffix);
}

async function handleCore(req, res) {
  const url = new URL(req.url, 'http://x'); const p = url.pathname; const method = req.method;
  if (p === '/healthz') return json(res, 200, { ok: true, commit: process.env.RAILWAY_GIT_COMMIT_SHA || null,
    deployed_at: process.env.RAILWAY_DEPLOYMENT_ID || null });
  if (p.startsWith('/api/')) {
    if (method !== 'GET' && !sameOrigin(req) && !req.headers.authorization) return json(res, 403, { error: 'bad origin' });
    // A tab opened before the old gateway survey was replaced still carries its "Export to Excel" link: send it to the current
    // Modems sheet so it downloads a real file instead of an alert (the old survey's own data is gone, this is the live one).
    if (p === '/api/survey/export.xlsx' && method === 'GET') { res.writeHead(302, { Location: '/api/scan/export?format=xlsx', 'Cache-Control': 'no-store' }); return res.end(); }
    // Legacy Modem was removed (owner decision 2026-12-09). Its API answers 410 and never touches data again.
    if (/^\/api\/(legacy|legacy-upload|legacy-survey|survey|night|ingest|ingest-details|ingest-visits)(\/|$)/.test(p)) return json(res, 410, { error: 'legacy removed' });
    // a one-time ticket is the whole authorisation for this one, so it sits above the login gate
      if (p === '/api/dl' && method === 'GET') {
        const t = String(url.searchParams.get('ticket') || '');
        const rec = DL_TICKETS.get(t);
        if (!rec || rec.exp < Date.now()) { DL_TICKETS.delete(t); return json(res, 403, { error: 'bad or expired ticket' }); }
        const buf = fs.readFileSync(rec.fp);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length, 'Content-Disposition': 'attachment; filename="' + path.basename(rec.fp) + '"' });
        return res.end(buf);
      }
    try {
      // machine ingest: Bearer INGEST_TOKEN
      if (p === '/api/ingest' && method === 'POST') {
        const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); const want = process.env.INGEST_TOKEN || '';
        if (!want || tok.length !== want.length || !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(want))) return json(res, 401, { error: 'unauthorized' });
        const body = await readBody(req); const isNew = !db.prepare('SELECT 1 FROM reports WHERE date=?').get(String(body.date || '')); saveReport(body); purgeOld(); return json(res, 200, { ok: true, date: body.date, newDay: isNew });
      }
      // Read-only feed for the daily shipments job (17:00): per project, the meter list with its current status and
      // problem/solved flags, plus that day's counts and the previous day's counts so the job can diff. GET only, key only.
      if (p === '/api/job/daily' && method === 'GET') {
        if (!jobAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        const qd = String(url.searchParams.get('date') || '').trim();
        const day = /^\d{4}-\d{2}-\d{2}$/.test(qd) ? qd : cairoDay();
        const NAMES = { water: 'Gardenia Water', station: 'Gardenia Station', sherouk: 'West Sherouk City', narges: 'Narges & Yasmin', taj: 'Taj City' };
        const countsOf = (rep) => { const x = rep && rep.totals; return x ? { shipments: x.shipments || 0, meters: x.meters || 0, problem_shipments: x.problemShipments || 0, problem_meters: x.problemMeters || 0, no_status_shipments: x.naShipments || 0, no_status_meters: x.naMeters || 0, amount: Math.round(x.amount || 0) } : null; };
        const projects = [];
        for (const pr of Object.keys(ELEC_REASONS)) {
          const reps = projReports(pr);
          const L = projMeterLists(pr, day);
          // the previous day WITH data for this project, not simply yesterday: a quiet day would otherwise diff against nothing
          const days = reps.map((r) => r.date); const di = days.indexOf(L.day); const pDay = di > 0 ? days[di - 1] : null;
          projects.push({ key: pr, name: NAMES[pr] || pr, kind: 'electricity', day: L.day || null, counts: countsOf(reps.find((r) => r.date === L.day)), previous_day: pDay, previous_counts: countsOf(reps.find((r) => r.date === pDay)),
            meters: L.meters.map((m) => ({ serial: m.serial, unit: m.unit, shipments: m.shipments, amount: Math.round(m.amount || 0), status: m.group === 'success' ? 'success' : m.group === 'field' ? 'failed' : 'no_status', problem: m.reason || '', solved_reason: m.solved_reason || '', solved_by: m.by_user || '', updated: m.updated || '' })) });
        }
        {
          const d = db.prepare('SELECT MAX(date) d FROM shipments').get();
          const wday = /^\d{4}-\d{2}-\d{2}$/.test(qd) && db.prepare('SELECT 1 FROM shipments WHERE date=? LIMIT 1').get(day) ? day : (d && d.d);
          const repOf = (x) => { try { return JSON.parse((db.prepare('SELECT json FROM reports WHERE date=?').get(x) || {}).json || 'null'); } catch { return null; } };
          const by = new Map();
          if (wday) for (const r of db.prepare('SELECT serial, unit, amount, problem FROM shipments WHERE date=?').all(wday)) {
            const k = r.serial || ('u:' + (r.unit || '')); const e = by.get(k) || { serial: r.serial || '', unit: r.unit || '', shipments: 0, amount: 0, problems: new Set() };
            e.shipments++; e.amount += Number(r.amount) || 0; if (r.problem) e.problems.add(String(r.problem)); by.set(k, e);
          }
          const wp = new Map(db.prepare('SELECT serial, problem, status, updated FROM water_problems').all().map((x) => [String(x.serial), x]));
          const vs = new Map(db.prepare('SELECT serial, resolved FROM visits').all().map((x) => [String(x.serial), x]));
          const pw = wday ? (db.prepare('SELECT MAX(date) d FROM shipments WHERE date < ?').get(wday) || {}).d : null;
          projects.push({ key: 'water', name: NAMES.water, kind: 'water', day: wday || null, counts: countsOf(repOf(wday)), previous_day: pw || null, previous_counts: countsOf(repOf(pw)),
            meters: [...by.values()].map((e) => { const w = wp.get(String(e.serial)); const v = vs.get(String(e.serial)); const solved = !!(v && v.resolved); const prob = [...e.problems].join(' | ') || (w ? w.problem : '');
              return { serial: e.serial, unit: e.unit, shipments: e.shipments, amount: Math.round(e.amount), status: prob ? (solved ? 'success' : 'failed') : 'no_status', problem: prob, solved_reason: solved ? 'solved in visits' : '', solved_by: '', updated: (w && w.updated) || '' }; }) });
        }
        return json(res, 200, { ok: true, generated_at: new Date().toISOString(), date: day, projects,
          notes: ['counts are the same numbers the app shows for that day: shipments, distinct meters, problem and no-status figures, and the amount',
            'electricity: success when the meter problem is marked resolved, failed when it has an open problem, no_status when it has no problem row',
            'water: solved/failed comes from the visits table and water_problems; water has no per-user solved-by, so solved_by is empty there',
            'meters lists every meter recharged that day; a meter with no recharge that day is not in the list',
            'previous_day is the day before that project last day WITH data, so a quiet day still diffs against real numbers'] });
      }
      // machine ingest of per-shipment details (rows never go through Git): Bearer <key created by the admin in the panel>
      if (p === '/api/ingest-details' && method === 'POST') {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); const row = db.prepare("SELECT v FROM settings WHERE k='ingest_key_hash'").get();
        const hv = crypto.createHash('sha256').update(tok).digest('hex');
        if (!tok || !row || row.v.length !== hv.length || !crypto.timingSafeEqual(Buffer.from(hv), Buffer.from(row.v))) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'unauthorized' }); }
        const body = await readBody(req, 12_000_000); const rows = Array.isArray(body) ? null : body.rows; const date = String(body.date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Array.isArray(rows) || rows.length > 60000) return json(res, 400, { error: 'need date (YYYY-MM-DD) and rows[]' });
        if (date < cutoff()) return json(res, 400, { error: 'date is past the retention window' });
        const before = new Set(db.prepare('SELECT id FROM shipments WHERE date=?').all(date).map((x) => x.id)); const prevAny = new Set(db.prepare('SELECT DISTINCT id FROM shipments').all().map((x) => x.id));
        importDetails(date, rows); let reportBuilt = false;
        if (body.report === true) { saveReport(buildReport(db.prepare('SELECT id, amount, serial, unit, problem, sdate date FROM shipments WHERE date=?').all(date), date)); reportBuilt = true; }
        const ids = new Set(rows.map((r) => r.id == null ? null : String(r.id))); const added = [...ids].filter((x) => x && !prevAny.has(x)).length, removed = [...before].filter((x) => !ids.has(x)).length;
        const mt = db.prepare('SELECT COUNT(DISTINCT serial) c FROM shipments WHERE date=? AND serial IS NOT NULL').get(date).c;
        db.prepare('INSERT INTO pulls(date,rows,meters,added,removed,source,status,note) VALUES(?,?,?,?,?,?,?,?)').run(date, rows.length, mt, added, removed, String(body.source || 'api').slice(0, 40), 'ok', String(body.note || '').slice(0, 200)); db.prepare('DELETE FROM pulls WHERE id NOT IN (SELECT id FROM pulls ORDER BY id DESC LIMIT 200)').run();
        return json(res, 200, { ok: true, date, rows: rows.length, report: reportBuilt, added, removed });
      }
      // problem map (serial -> problem type from the problems sheet). Replaces the whole map. Bearer <ingest key>.
      if (p === '/api/problem-map' && method === 'POST') {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'unauthorized' }); }
        const body = await readBody(req, 2_000_000); const rows = Array.isArray(body) ? body : body.rows;
        if (!Array.isArray(rows) || rows.length < 1 || rows.length > 20000) return json(res, 400, { error: 'need rows[] of [serial, problem]' });
        const ins = db.prepare('INSERT OR REPLACE INTO problem_map(serial, problem) VALUES(?,?)'); db.exec('BEGIN');
        try { db.exec('DELETE FROM problem_map'); for (const r of rows) { const sr = String(r[0] ?? '').trim(), pr = String(r[1] ?? '').trim(); if (sr && pr) ins.run(sr, pr); } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); return json(res, 500, { error: 'failed' }); }
        return json(res, 200, { ok: true, meters: db.prepare('SELECT COUNT(*) c FROM problem_map').get().c });
      }
      // one-time import of the water problem list into the DB (source of truth from now on). Also keeps problem_map in sync.
      if (p === '/api/water-problems' && method === 'POST') {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'unauthorized' }); }
        const body = await readBody(req, 4_000_000); const rows = body && body.rows;
        if (!Array.isArray(rows) || rows.length < 1 || rows.length > 20000) return json(res, 400, { error: 'need rows[]' });
        const ins = db.prepare("INSERT INTO water_problems(serial,problem,status,updated,source) VALUES(?,?,?,?,'drive import 2026-11-30') ON CONFLICT(serial) DO UPDATE SET problem=excluded.problem, status=excluded.status, updated=excluded.updated");
        db.exec('BEGIN');
        try { if (body.mode === 'replace') db.exec('DELETE FROM water_problems');
          for (const r of rows) { const sr = normDigits(String(r.serial || '')).trim(), pr = String(r.problem || '').trim(); if (sr && pr) ins.run(sr, pr, r.status === 'solved' ? 'solved' : 'open', String(r.updated || '')); }
          db.exec('DELETE FROM problem_map; INSERT INTO problem_map(serial, problem) SELECT serial, problem FROM water_problems;'); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); return json(res, 500, { error: 'failed' }); }
        const g = (q) => db.prepare(q).get().c;
        return json(res, 200, { ok: true, meters: g('SELECT COUNT(*) c FROM water_problems'), open: g("SELECT COUNT(*) c FROM water_problems WHERE status='open'"), solved: g("SELECT COUNT(*) c FROM water_problems WHERE status='solved'"), reasons: g('SELECT COUNT(DISTINCT problem) c FROM water_problems'), problem_map: g('SELECT COUNT(*) c FROM problem_map') });
      }
      // the ERP puller pushes its raw recharge rows here (hourly, cumulative snapshot). Validates, then replaces that Cairo day's shipments and rebuilds its report.
      if (p === '/api/ingest-pull' && method === 'POST') {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'unauthorized' }); }
        const body = await readBody(req, 12_000_000); const rows = Array.isArray(body) ? body : body.rows; const proj = Array.isArray(body) || !body.project ? 'water' : String(body.project).trim().toLowerCase(); const psrc = proj === 'water' ? 'erp-puller' : 'erp-puller:' + proj.slice(0, 20);
        const COLS = ['Sr', 'ID', 'Docstatus', 'Meter Recharged', 'Recharge Amount', 'Meter Serial Number', 'Customer Units', 'Transaction Date Time'];
        const reject = (why) => { db.prepare('INSERT INTO pulls(date,rows,meters,added,removed,source,status,note) VALUES(?,?,?,?,?,?,?,?)').run(cairoDay(), Array.isArray(rows) ? rows.length : 0, 0, 0, 0, psrc, 'rejected', why.slice(0, 200)); return json(res, 422, { ok: false, rejected: true, reason: why }); };
        if (proj !== 'water' && !PROJ_KEYS.includes(proj)) return reject('unknown project ' + proj.slice(0, 30) + ' (use ' + ['water', ...PROJ_KEYS].join('/') + ')');
        if (!Array.isArray(rows) || !rows.length || rows.length > 60000) return reject('need rows[] (1..60000)');
        const keys = Object.keys(rows[0] || {}); const bodyCols = Array.isArray(body.columns) ? body.columns : keys;
        if (COLS.some((c) => !keys.includes(c)) || COLS.some((c, i) => bodyCols[i] !== c)) return reject('columns changed: expected ' + COLS.join(', '));
        const idsSeen = new Set(); for (const r of rows) { const id = r.ID == null ? '' : String(r.ID).trim(); if (!id) return reject('row without ID'); if (idsSeen.has(id)) return reject('duplicate ID ' + id); idsSeen.add(id); }
        const lrKey = proj === 'water' ? 'last_pull_rows' : 'last_pull_rows_' + proj; const lastRows = Number((db.prepare('SELECT v FROM settings WHERE k=?').get(lrKey) || {}).v || 0);
        // No row-count drop guard (owner decision): any drop is accepted, and the shipments that left the pull are solved by the disappearance rule. Empty / broken pulls are still rejected above.
        const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(body.pulled_at || '')); const day = m ? m[1] : cairoDay();
        if (day < cutoff()) return reject('date is past the retention window');
        if (proj !== 'water') { // electricity project: stored per project, never touches the water tables
          const fd = (x) => { const t = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})/.exec(String(x || '')); return t ? `${t[3]}-${t[2]}-${t[1]} ${t[4]}:${t[5]}` : ''; };
          const known = new Map(db.prepare("SELECT id, MAX(serial) serial FROM proj_rows WHERE project=? AND serial<>'' GROUP BY id").all(proj).map((x) => [x.id, x.serial]));
          const prevIds = new Set(db.prepare('SELECT id FROM proj_rows WHERE project=? AND day=?').all(proj, day).map((x) => x.id)); const everIds = new Set(db.prepare('SELECT DISTINCT id FROM proj_rows WHERE project=?').all(proj).map((x) => x.id));
          const prevAll = (() => { const pd = (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=? AND day<=?').get(proj, day) || {}).d; return pd ? db.prepare('SELECT id, serial, unit, amount, tx FROM proj_rows WHERE project=? AND day=?').all(proj, pd) : []; })();
          let noSer = 0, canc = 0;
          const ins = db.prepare('INSERT INTO proj_rows(project,day,id,serial,unit,amount,docstatus,recharged,tx,problem,meter) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
          db.exec('BEGIN');
          try { db.prepare('DELETE FROM proj_rows WHERE project=? AND day=?').run(proj, day);
            for (const r of rows) { const id = String(r.ID).trim(); let ser = r['Meter Serial Number'] == null ? '' : String(r['Meter Serial Number']).trim(); if (!ser && known.has(id)) ser = known.get(id); if (!ser) noSer++; if (Number(r.Docstatus) === 2) canc++;
              const rc = r['Meter Recharged'] == null ? '' : String(r['Meter Recharged']);
              ins.run(proj, day, id, ser, r['Customer Units'] || '', r['Recharge Amount'] == null ? null : Number(r['Recharge Amount']), Number(r.Docstatus) || 0, rc, fd(r['Transaction Date Time']), 0, r.Meter == null ? '' : String(r.Meter).trim()); }
            db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); return json(res, 500, { ok: false, error: 'store failed' }); }
          db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(lrKey, String(rows.length));
          const ids = new Set(rows.map((r) => String(r.ID).trim())); const sv = markSolved(proj, prevAll, ids, day); autoSolveElec(proj, day, !Array.isArray(body) && body.disappeared_no_reason === true); const refr = applyMeterRef(proj); const added = [...ids].filter((x) => !everIds.has(x)).length, removed = [...prevIds].filter((x) => !ids.has(x)).length; const tt = projTotals(proj);
          db.prepare('INSERT INTO pulls(date,rows,meters,added,removed,source,status,note) VALUES(?,?,?,?,?,?,?,?)').run(day, rows.length, tt.totals[1], added, removed, psrc, 'ok', [sv.solved && 'solved=' + sv.solved, sv.reopened && 'reopened=' + sv.reopened, noSer && 'no_serial=' + noSer, canc && 'cancelled=' + canc, refr.added && 'ref_problems=' + refr.added].filter(Boolean).join(' '));
          return json(res, 200, { ok: true, project: proj, solved: sv.solved, reopened: sv.reopened, date: day, rows: rows.length, meters: tt.totals[1], problem_meters: tt.totals[2], problem_shipments: tt.totals[3], added, removed, cancelled: canc, no_serial: noSer, ref_problems: refr.added, ref_kept_manual: refr.kept, ref_not_in_pull: refr.not_in_pull });
        }
        const sidOf = new Map(db.prepare("SELECT id, MAX(serial) serial FROM shipments WHERE serial IS NOT NULL AND serial<>'' GROUP BY id").all().map((x) => [x.id, x.serial]));
        const pm = new Map(db.prepare('SELECT serial, problem FROM problem_map').all().map((x) => [x.serial, x.problem]));
        const fdate = (x) => { const t = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})/.exec(String(x || '')); return t ? `${t[3]}-${t[2]}-${t[1]} ${t[4]}:${t[5]}` : ''; };
        let fromCache = 0, noSerial = 0, cancelled = 0, badDate = 0;
        const out = rows.map((r) => { let ser = r['Meter Serial Number'] == null ? '' : String(r['Meter Serial Number']).trim(); const id = String(r.ID).trim();
          if (!ser && sidOf.has(id)) { ser = sidOf.get(id); fromCache++; } if (!ser) noSerial++; if (Number(r.Docstatus) === 2) cancelled++; const dt = fdate(r['Transaction Date Time']); if (!dt) badDate++;
          return { id, amount: r['Recharge Amount'], serial: ser, unit: r['Customer Units'] || '', problem: (ser && pm.get(ser)) || 'N-A', date: dt, recharged: r['Meter Recharged'] == null ? '' : String(r['Meter Recharged']), docstatus: Number(r.Docstatus) || 0 }; });
        const prevWater = (() => { const pd = (db.prepare('SELECT MAX(date) d FROM shipments WHERE date<=?').get(day) || {}).d; return pd ? db.prepare('SELECT id, serial, unit, amount, sdate tx FROM shipments WHERE date=?').all(pd) : []; })();
        const solvedWater = new Set(db.prepare("SELECT id FROM solved_shipments WHERE project='water' AND reopened_at IS NULL").all().map((x) => x.id)); const before = new Set(db.prepare('SELECT id FROM shipments WHERE date=?').all(day).map((x) => x.id).filter((x) => !solvedWater.has(x))); const prevAny = new Set(db.prepare('SELECT DISTINCT id FROM shipments').all().map((x) => x.id));
        importDetails(day, out); saveReport(buildReport(db.prepare('SELECT id, amount, serial, unit, problem, sdate date FROM shipments WHERE date=?').all(day), day));
        const svw = markSolved('water', prevWater, new Set(out.map((x) => x.id)), day);
        // Water: a shipment that disappeared from the pull is SOLVED, reason "مشكلة مودم" (the modem was offline). Keep it on the report as Success.
        try { const touched = new Set(); const has = db.prepare('SELECT 1 FROM shipments WHERE date=? AND id=?'), insS = db.prepare('INSERT INTO shipments(date,id,amount,serial,unit,problem,sdate) VALUES(?,?,?,?,?,?,?)'), stx = db.prepare('SELECT 1 FROM shipment_status WHERE date=? AND id=?'), othr = db.prepare("SELECT 1 FROM shipment_status WHERE id=? AND date<>? AND state='success'"), putS = db.prepare("INSERT INTO shipment_status(date,id,state,note,extra,by_user,updated,resolved_at,closed) VALUES(?,?,'success','مشكلة مودم',NULL,'erp-puller',CURRENT_TIMESTAMP,?,0)");
          const oldRow = db.prepare('SELECT amount, serial, unit, problem, sdate FROM shipments WHERE id=? ORDER BY date DESC LIMIT 1');
          for (const g of db.prepare("SELECT id, serial, unit, amount, tx, solved_at FROM solved_shipments WHERE project='water' AND reopened_at IS NULL AND day=?").all(day)) { if (has.get(day, g.id) || othr.get(g.id, day)) continue; const o = oldRow.get(g.id) || {};
            insS.run(day, g.id, o.amount != null ? o.amount : g.amount, o.serial || g.serial || null, o.unit || g.unit || null, o.problem || 'N-A', o.sdate || g.tx || null); { const ex0 = db.prepare('SELECT state FROM shipment_status WHERE date=? AND id=?').get(day, g.id); if (!ex0) putS.run(day, g.id, cairoDay(g.solved_at)); else if (ex0.state !== 'success') db.prepare("UPDATE shipment_status SET state='success', note='مشكلة مودم', extra=NULL, by_user='erp-puller', updated=CURRENT_TIMESTAMP, resolved_at=?, closed=0 WHERE date=? AND id=?").run(cairoDay(g.solved_at), day, g.id); } touched.add(o.serial || g.serial || ''); }
          // a shipment that came back is not solved by that rule any more
          for (const g of db.prepare("SELECT t.id, s.serial FROM shipment_status t JOIN shipments s ON s.date=t.date AND s.id=t.id WHERE t.date=? AND t.state='success' AND t.by_user='erp-puller'").all(day)) { const sv0 = db.prepare('SELECT reopened_at FROM solved_shipments WHERE project=? AND id=?').get('water', g.id); if (sv0 && sv0.reopened_at) { db.prepare("DELETE FROM shipment_status WHERE date=? AND id=? AND by_user='erp-puller'").run(day, g.id); const vv = db.prepare('SELECT by_user FROM visits WHERE serial=? AND manual=1').get(g.serial); if (vv && vv.by_user === 'erp-puller') undoManual(g.serial); } }
          // meter level: when all the meter's open shipments are solved the meter is Success Water (same rule as the manual button)
          for (const sr of touched) { if (!sr) continue; const sh = db.prepare("SELECT s.id, COALESCE(t.state,'progress') state, COALESCE(t.note,'') note, COALESCE(t.closed,0) closed FROM shipments s LEFT JOIN shipment_status t ON t.date=s.date AND t.id=s.id WHERE s.date=? AND s.serial=?").all(day, sr); const open = sh.filter((x) => !x.closed); const cur0 = db.prepare('SELECT manual, resolved FROM visits WHERE serial=?').get(sr);
            if (open.length && open.every((x) => x.state === 'success' && x.note.trim()) && !(cur0 && cur0.manual === 1 && cur0.resolved === 1)) setManual(sr, true, [...new Set(open.map((x) => x.note.trim()))].join(' + '), 'erp-puller', null); } } catch (e) { console.error('water auto-solve failed', e.message); }
        const rchg = recordRecharges(out, day, new Date().toISOString().slice(0, 16).replace('T', ' '));
        db.prepare("INSERT INTO settings(k,v) VALUES('last_pull_rows',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(String(rows.length));
        const ids = new Set(out.map((x) => x.id)); const added = [...ids].filter((x) => !prevAny.has(x)).length, removed = [...before].filter((x) => !ids.has(x)).length;
        const mt = db.prepare("SELECT COUNT(DISTINCT serial) c FROM shipments WHERE date=? AND serial IS NOT NULL AND serial<>''").get(day).c;
        const note = [svw.solved && 'solved=' + svw.solved, svw.reopened && 'reopened=' + svw.reopened, rchg && 'changes=' + rchg, fromCache && 'serial_from_id=' + fromCache, noSerial && 'no_serial=' + noSerial, cancelled && 'cancelled=' + cancelled, badDate && 'bad_date=' + badDate].filter(Boolean).join(' ');
        db.prepare('INSERT INTO pulls(date,rows,meters,added,removed,source,status,note) VALUES(?,?,?,?,?,?,?,?)').run(day, rows.length, mt, added, removed, 'erp-puller', 'ok', note); db.prepare('DELETE FROM pulls WHERE id NOT IN (SELECT id FROM pulls ORDER BY id DESC LIMIT 200)').run();
        return json(res, 200, { ok: true, date: day, rows: rows.length, meters: mt, added, removed, solved: svw.solved, reopened: svw.reopened, cancelled, no_serial: noSerial });
      }
      // meter reference sheet for an electricity project: rows of {serial, problem, unit?}. Bearer <ingest key>.
      // mode:"replace" replaces that project's whole sheet. The problem names are added to the project's reason list if missing.
      if (p === '/api/ingest-meter-ref' && method === 'POST') {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'unauthorized' }); }
        const body = await readBody(req, 4_000_000); const rows = Array.isArray(body) ? body : body.rows;
        const proj = Array.isArray(body) ? '' : String(body.project || '').trim().toLowerCase();
        if (!PROJ_KEYS.includes(proj)) return json(res, 400, { error: 'project must be one of ' + PROJ_KEYS.join('/') });
        if (!Array.isArray(rows) || !rows.length || rows.length > 20000) return json(res, 400, { error: 'need rows[] (1..20000) of {serial, problem, unit?}' });
        const seen = new Set(); const clean = [];
        for (const r of rows) {
          const a = Array.isArray(r); const sr = String((a ? r[0] : r.serial) ?? '').trim(), pr = String((a ? r[1] : r.problem) ?? '').trim(), un = String((a ? r[2] : r.unit) ?? '').trim();
          if (!sr || !pr) return json(res, 400, { error: 'row without serial or problem' });
          if (seen.has(sr)) return json(res, 400, { error: 'duplicate serial ' + sr });
          seen.add(sr); clean.push([sr, un, pr]);
        }
        const src = String((Array.isArray(body) ? '' : body.source) || 'ref-sheet').slice(0, 60);
        const ins = db.prepare('INSERT INTO proj_meter_ref(project,serial,unit,problem,source,added) VALUES(?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(project,serial) DO UPDATE SET unit=excluded.unit, problem=excluded.problem, source=excluded.source');
        db.exec('BEGIN');
        try { if (!Array.isArray(body) && body.mode === 'replace') db.prepare('DELETE FROM proj_meter_ref WHERE project=?').run(proj); for (const [sr, un, pr] of clean) ins.run(proj, sr, un, pr, src); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); return json(res, 500, { error: 'failed' }); }
        const reasonsAdded = [];
        for (const pr of [...new Set(clean.map((r) => r[2]))]) if (!db.prepare('SELECT 1 FROM proj_reasons WHERE project=? AND kind=? AND label=?').get(proj, 'problem', pr)) { db.prepare('INSERT INTO proj_reasons(project,kind,label,sort) VALUES(?,?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM proj_reasons WHERE project=? AND kind=?))').run(proj, 'problem', pr, proj, 'problem'); reasonsAdded.push(pr); audit('ref-sheet', 'reason-added', 'proj-reason', proj + ':' + pr, null, { kind: 'problem', label: pr }); }
        const ap = applyMeterRef(proj);
        return json(res, 200, { ok: true, project: proj, stored: db.prepare('SELECT COUNT(*) c FROM proj_meter_ref WHERE project=?').get(proj).c, day: ap.day, problems_set: ap.added, kept_manual: ap.kept, not_in_pull: ap.not_in_pull, reasons_added: reasonsAdded });
      }
      if (p === '/api/ingest-visits' && method === 'POST') {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'unauthorized' }); }
        const body = await readBody(req, 6_000_000); const rows = Array.isArray(body) ? body : body.rows;
        if (!Array.isArray(rows) || rows.length > 20000) return json(res, 400, { error: 'need rows[] of {serial, resolved, visited?, problem?, note?}' });
        return json(res, 200, { ok: true, rows: ingestVisits(rows), total: db.prepare('SELECT COUNT(*) c FROM visits').get().c });
      }
      // pull-now: the admin asks (POST /api/pull-requests, session); the puller polls GET /api/pull-request and confirms with POST /api/pull-request/done. Bearer <ingest key>.
      if ((p === '/api/pull-request' && method === 'GET') || (p === '/api/pull-request/done' && method === 'POST')) {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'unauthorized' }); }
        db.exec("UPDATE pull_requests SET status='expired', done_at=CURRENT_TIMESTAMP WHERE status='pending' AND at < datetime('now','-30 minutes')");
        if (method === 'GET') { const r = db.prepare("SELECT id, at FROM pull_requests WHERE status='pending' ORDER BY id LIMIT 1").get(); return json(res, 200, { pending: !!r, id: r ? r.id : null, requested_at: r ? r.at : null }); }
        const b = await readBody(req); const id = Number(b.id); const r = db.prepare('SELECT id, status FROM pull_requests WHERE id=?').get(id); if (!r) return json(res, 404, { error: 'unknown request' });
        db.prepare("UPDATE pull_requests SET status=?, done_at=CURRENT_TIMESTAMP, note=? WHERE id=?").run(b.ok === false ? 'failed' : 'done', String(b.note || '').slice(0, 200), id); return json(res, 200, { ok: true });
      }
      // machine READ of the app edits (meter status + problem type) so Drive can mirror them. Read-only. Bearer <ingest key>. ?day=YYYY-MM-DD (Cairo day, default today) or ?all=1
      if (p === '/api/edits' && method === 'GET') {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'unauthorized' }); }
        const day = url.searchParams.get('day') || cairoDay(); const all = url.searchParams.get('all') === '1';
        if (!all && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return json(res, 400, { error: 'day must be YYYY-MM-DD' });
        const rows = db.prepare('SELECT serial, resolved, visited, problem, reason, note, by_user, updated FROM visits WHERE manual=1 ORDER BY updated, serial').all()
          .map((v) => ({ serial: v.serial, state: v.resolved ? 'solved' : 'not_solved', problem_type: v.resolved ? (v.reason || '') : (v.note || ''), solved_date: v.resolved ? (v.visited || '') : '', original_problem: v.problem || '', by: v.by_user || '', edited_at: v.updated, edited_day: cairoDay(v.updated) }))
          .filter((v) => all || v.edited_day === day);
        const prog = latestShipDate();
        return json(res, 200, { day: all ? 'all' : day, report_date: prog || '', count: rows.length, solved: rows.filter((x) => x.state === 'solved').length, not_solved: rows.filter((x) => x.state === 'not_solved').length, rows });
      }
      // ---- legacy modem workbook: the pipeline uploads the files with the ingest key (raw body, one file per call) ----
      if (p === '/api/legacy-upload' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        const key = String(url.searchParams.get('file') || ''); if (!LEGACY_FILES[key]) return json(res, 400, { error: 'unknown file (use ' + Object.keys(LEGACY_FILES).join('/') + ')' });
        const qd = url.searchParams.get('date'); const day = legacyDay(qd) || (qd ? '' : cairoDay()); if (!day) return json(res, 400, { error: 'bad date (use YYYY-MM-DD)' });
        let buf; try { buf = await readRawBody(req); } catch { return json(res, 413, { error: 'too large' }); }
        if (!buf.length) return json(res, 400, { error: 'empty body' });
        const dir = legacyDir(day); fs.mkdirSync(dir, { recursive: true });
        const dest = path.join(dir, LEGACY_FILES[key]); fs.writeFileSync(dest + '.part', buf); fs.renameSync(dest + '.part', dest);
        const m = legacyMeta(day) || {}; m.date = day; m.files = Object.assign({}, m.files || {}, { [key]: { bytes: buf.length, at: new Date().toISOString() } });
        saveLegacyMeta(m, day);
        return json(res, 200, { ok: true, file: key, date: day, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) });
      }
      // the nightly read-only fleet survey: one latest JSON, kept outside the day folders so it never adds a build day
      // the fleet records the site shows: modems and meters from one survey run. A newer run replaces the older one.
      if (p === '/api/fleet-state' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        let buf; try { buf = await readRawBody(req); } catch { return json(res, 413, { error: 'too large' }); }
        let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return json(res, 400, { error: 'not json' }); }
        if (!j || !Array.isArray(j.gateways)) return json(res, 400, { error: 'gateways missing' });
        return json(res, 200, fleetIngest(j));
      }
      // the buildings sheet: kept as a fallback only, used where a meter or a modem has no building
      if (p === '/api/building-fallback' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        let buf; try { buf = await readRawBody(req); } catch { return json(res, 413, { error: 'too large' }); }
        let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return json(res, 400, { error: 'not json' }); }
        if (!j || !Array.isArray(j.rows)) return json(res, 400, { error: 'rows missing' });
        return json(res, 200, bfbIngest(j));
      }
      // the same sheet's unit column, shown beside the building
      if (p === '/api/unit-fallback' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        let buf; try { buf = await readRawBody(req); } catch { return json(res, 413, { error: 'too large' }); }
        let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return json(res, 400, { error: 'not json' }); }
        if (!j || !Array.isArray(j.rows)) return json(res, 400, { error: 'rows missing' });
        return json(res, 200, ufbIngest(j));
      }
      // the owner's re-read results for meters the survey could not read: applied to those meter records only
      if (p === '/api/meter-states' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        let buf; try { buf = await readRawBody(req); } catch { return json(res, 413, { error: 'too large' }); }
        let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return json(res, 400, { error: 'not json' }); }
        if (!j || !Array.isArray(j.rows)) return json(res, 400, { error: 'rows missing' });
        const fl = fleetState(); if (!fl) return json(res, 409, { error: 'no fleet run' });
        const rows = j.rows.map((r) => ({ serial: String((r && r[0]) || '').trim(), gwid: String((r && r[1]) || '').trim(),
          state: String((r && r[2]) || '').trim().toLowerCase(), err: String((r && r[3]) || '') }))
          .filter((r) => r.serial && ['online', 'problem', 'never_read'].indexOf(r.state) >= 0);
        const cur = new Map(db.prepare('SELECT serial, gwid FROM fleet_meters WHERE run_id=?').all(fl.id).map((x) => [String(x.serial), String(x.gwid)]));
        const missing = []; const mismatch = []; const ok = [];
        for (const r of rows) {
          if (!cur.has(r.serial)) { missing.push(r.serial); continue; }
          if (r.gwid && cur.get(r.serial) !== r.gwid) { mismatch.push({ serial: r.serial, inFile: cur.get(r.serial), given: r.gwid }); continue; }
          ok.push(r);
        }
        db.exec('BEGIN');
        try {
          const up = db.prepare('UPDATE fleet_meters SET state=?, err=? WHERE run_id=? AND serial=?');
          for (const r of ok) up.run(r.state, r.state === 'problem' ? r.err : '', fl.id, r.serial);
          const agg = db.prepare("SELECT sum(state='online') a, sum(state='problem') b, sum(state='never_read') c, count(*) n FROM fleet_meters WHERE run_id=?").get(fl.id);
          const b = Object.assign({}, fl.buckets || {}, { online: Number(agg.a) || 0, meter_problem: Number(agg.b) || 0, never_read: Number(agg.c) || 0 });
          db.prepare('UPDATE fleet_runs SET meters_online=?, meters_problem=?, meters_never_read=?, meters_total=?, buckets=? WHERE id=?')
            .run(Number(agg.a) || 0, Number(agg.b) || 0, Number(agg.c) || 0, Number(agg.n) || 0, JSON.stringify(b), fl.id);
          db.exec('COMMIT');
        } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
        const after = fleetState();
        return json(res, 200, { ok: true, applied: ok.length, missing, mismatch, meters_online: after.meters_online,
          meters_problem: after.meters_problem, meters_never_read: after.meters_never_read, meters_total: after.meters_total });
      }
      // the owner's canonical state file, uploaded with the ingest key: loaded as-is, never merged or recomputed
      if (p === '/api/night/seed' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        if (nightState.running) return json(res, 409, { error: 'busy' });
        let buf; try { buf = await readRawBody(req); } catch { return json(res, 413, { error: 'too large' }); }
        let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return json(res, 400, { error: 'not json' }); }
        return json(res, 200, nightLoadCanonical(j));
      }
      if (p === '/api/legacy-survey' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        let buf; try { buf = await readRawBody(req); } catch { return json(res, 413, { error: 'too large' }); }
        if (!buf.length) return json(res, 400, { error: 'empty body' });
        let j; try { j = JSON.parse(buf.toString('utf8')); } catch { return json(res, 400, { error: 'not json' }); }
        if (!j || typeof j !== 'object') return json(res, 400, { error: 'not an object' });
        const partRaw = String(url.searchParams.get('part') || 'report');
        const PART_FILE = { report: 'night-survey.json', gateways: 'night-survey-gateways.json', meters: 'night-survey-meter-pass1.json', 'meters-delta': 'night-survey-meter-pass2-delta.json', final: 'night-survey-final-readout.json' };
        const part = PART_FILE[partRaw] ? partRaw : 'report';
        const dest = path.join(LEGACY_DIR, PART_FILE[part]);
        fs.writeFileSync(dest + '.part', buf); fs.renameSync(dest + '.part', dest);
        return json(res, 200, { ok: true, part, bytes: buf.length, generated_at: String(j.generated_at || (j.summary && j.summary.generated_at) || ''), gateways_total: Number(j.gateways_total || (j.summary && j.summary.gateways_total)) || 0 });
      }
      if (p === '/api/legacy-meta' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        const b = await readBody(req, 300_000);
        const day = legacyDay(b.date) || legacyDay(b.built_at) || cairoDay();
        const meta = { date: day, built_at: String(b.built_at || new Date().toISOString()).slice(0, 19), sheets: Array.isArray(b.sheets) ? b.sheets.slice(0, 8).map((x) => ({ key: String(x.key || '').slice(0, 24), name: String(x.name || '').slice(0, 60), rows: Number(x.rows) || 0 })) : [], note: String(b.note || '').slice(0, 200) };
        saveLegacyMeta(Object.assign({}, legacyMeta(day) || {}, meta), day);
        return json(res, 200, { ok: true, date: day, meta });
      }
      // the pipeline polls this with the ingest key and confirms with .../done
      if (p === '/api/legacy-rebuild' && method === 'GET') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        db.exec("UPDATE legacy_requests SET status='expired', done_at=CURRENT_TIMESTAMP WHERE status='pending' AND at < datetime('now','-2 hours')");
        const r = db.prepare("SELECT id, at FROM legacy_requests WHERE status='pending' ORDER BY id LIMIT 1").get();
        return json(res, 200, { pending: !!r, id: r ? r.id : null, requested_at: r ? r.at : null });
      }
      if (p === '/api/legacy-rebuild/done' && method === 'POST') {
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        const b = await readBody(req); const id = Number(b.id); const r = db.prepare('SELECT id, status FROM legacy_requests WHERE id=?').get(id); if (!r) return json(res, 404, { error: 'unknown request' });
        db.prepare("UPDATE legacy_requests SET status=?, done_at=CURRENT_TIMESTAMP, note=? WHERE id=?").run(b.ok === false ? 'failed' : 'done', String(b.note || '').slice(0, 200), id); return json(res, 200, { ok: true });
      }
      if (p === '/api/login' && method === 'POST') {
        const ip = clientIp(req); if (rateLimited(ip)) return json(res, 429, { error: 'محاولات كتير، جرب بعد شوية' });
        const { email, password } = await readBody(req);
        const lg = String(email || '').trim(); const u = db.prepare('SELECT * FROM users WHERE email=?').get(lg.toLowerCase()) || (lg ? db.prepare('SELECT * FROM users').all().find((x) => x.name && normName(x.name) === normName(lg)) : undefined);
        const typed = String(password || ''); if (!u || !(pwMatches(typed, u.pass) || (!u.pw_set && u.role === 'admin' && pwMatches(typed, BOOT_HASH)))) { attempts.get(ip)?.push(Date.now()) ?? attempts.set(ip, [Date.now()]); return json(res, 401, { error: 'اليوزر أو الباسورد غلط' }); }
        const token = crypto.randomBytes(32).toString('hex'); db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(token, u.id, Date.now() + 14 * 86400_000);
        return json(res, 200, { ok: true }, { 'Set-Cookie': `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${14 * 86400}${isHttps(req) ? '; Secure' : ''}` });
      }
      // read-only: the fleet ids the night job polls, for a build that holds the upload key.
      // Same Bearer key as the upload routes, no session, no writes, nothing built.
      if (p === '/api/labels-report' && method === 'GET') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const fix = db.prepare('SELECT * FROM label_fix ORDER BY id DESC LIMIT 1').get() || null;
        const distinct = db.prepare("SELECT problem, count(*) c FROM proj_upload_rows WHERE COALESCE(problem,'')<>'' GROUP BY problem ORDER BY c DESC LIMIT 20").all();
        const batch = db.prepare("SELECT id, project, filename, at, rows FROM proj_uploads ORDER BY id DESC LIMIT 3").all();
        return json(res, 200, { fix, distinct, batch });
      }
      // ---- Gateway survey: his own tool, run here. A list of gateways, split across N workers, read only. ----
      if (p === '/api/survey/start' && method === 'POST') {
        if ((currentUser(req)||{}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        if (surveyState.child) return json(res, 409, { error: 'busy', message: 'في سيرفي شغال دلوقتي، استنى يخلص أو أوقفه' });
        const b = await readBody(req, 20000);
        const numbers = String(b.numbers || '').replace(/[^0-9,\-\s]/g, '').slice(0, 2000);
        const suffix = String(b.suffix || '4GR4').replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || '4GR4';
        const workers = Math.max(1, Math.min(25, Number(b.workers) || 10)); // the box holds about 25: 954 MB ceiling, about 20 MB a worker
        const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
        const timeout = num(b.timeout, 30, 1, 120), attempts = num(b.attempts, 1, 1, 5);
        const meterTimeout = num(b.meter_timeout, 30, 1, 120), meterAttempts = num(b.meter_attempts, 1, 1, 5);
        const dir = path.join(DATA_DIR, 'survey'); fs.mkdirSync(dir, { recursive: true });
        const statePath = path.join(dir, 'state.json'), excelPath = path.join(dir, 'export.csv'), ctlPath = path.join(dir, 'control.json');
        try { fs.unlinkSync(ctlPath); } catch {}
        try { fs.unlinkSync(statePath); } catch {}
        try { fs.unlinkSync(excelPath); } catch {}
        const args = ['gateway_survey.py', '--numbers', numbers, '--suffix', suffix, '--workers', String(workers),
          '--timeout', String(timeout), '--attempts', String(attempts), '--meter-timeout', String(meterTimeout),
          '--meter-attempts', String(meterAttempts), '--out', statePath, '--excel', excelPath, '--control', ctlPath,
          '--config', path.join(NIGHT_DIR, 'xlabs_night_job_config.json')];
        const child = require('child_process').spawn('python3', args, { cwd: NIGHT_DIR, env: Object.assign({}, process.env) });
        const logPath = path.join(dir, 'survey-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.log');
        const out = fs.openSync(logPath, 'a');
        child.stdout.on('data', (x) => { try { fs.writeSync(out, x); } catch {} });
        child.stderr.on('data', (x) => { try { fs.writeSync(out, x); } catch {} });
        surveyState.child = child; surveyState.log = logPath; surveyState.startedAt = new Date().toISOString();
        child.on('close', (code) => { try { fs.closeSync(out); } catch {} surveyState.child = null; surveyState.exit = code; });
        try { audit((currentUser(req)||{}).email || 'admin', 'survey-start', 'survey', numbers, null, { suffix, workers }); } catch {}
        return json(res, 200, { ok: true, numbers, suffix, workers, timeout, attempts, meter_timeout: meterTimeout, meter_attempts: meterAttempts });
      }
      if (p === '/api/survey/sys' && method === 'GET') {
        // what this box actually has, so a worker count is chosen from the real headroom and not from a guess
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const rd = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return null; } };
        const meminfo = {};
        for (const line of String(rd('/proc/meminfo') || '').split('\n')) {
          const m = /^(\w+):\s+(\d+) kB$/.exec(line); if (m) meminfo[m[1]] = Math.round(Number(m[2]) / 1024);
        }
        const cg = { max: rd('/sys/fs/cgroup/memory.max'), current: rd('/sys/fs/cgroup/memory.current'),
          v1_limit: rd('/sys/fs/cgroup/memory/memory.limit_in_bytes'), v1_usage: rd('/sys/fs/cgroup/memory/memory.usage_in_bytes') };
        const proc = require('process').memoryUsage();
        return json(res, 200, { meminfo, cgroup: cg, node: { rss_mb: Math.round(proc.rss / 1048576), heap_mb: Math.round(proc.heapUsed / 1048576) },
          os: { total_mb: Math.round(require('os').totalmem() / 1048576), free_mb: Math.round(require('os').freemem() / 1048576), cpus: require('os').cpus().length } });
      }
      if (p === '/api/survey/log' && method === 'GET') {
        // what the supervisor printed, so a run that stops early says why instead of freezing the page
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        let txt = '';
        try { txt = fs.readFileSync(surveyState.log || '', 'utf8'); } catch {}
        const lines = txt.split('\n').filter((x) => x.trim());
        return json(res, 200, { log: String(surveyState.log || '').split('/').pop(), lines: lines.slice(-120), exit: surveyState.exit, started: surveyState.startedAt });
      }
      if (p === '/api/survey/state' && method === 'GET') {
        const dir = path.join(DATA_DIR, 'survey');
        const statePath = path.join(dir, 'state.json'), excelPath = path.join(dir, 'export.csv');
        let st = null;
        try { st = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch {}
        if (!st) return json(res, 200, { available: false, running: !!surveyState.child });
        st.running = !!surveyState.child;
        // a state file that never finished and has no supervisor behind it is a run that was cut off, not a stuck worker
        st.stalled = st.finished !== true && !surveyState.child;
        st.exit = surveyState.exit == null ? null : surveyState.exit;
        st.excel = fs.existsSync(excelPath) ? { bytes: fs.statSync(excelPath).size, mtime: fs.statSync(excelPath).mtime.toISOString() } : null;
        return json(res, 200, Object.assign({ available: true }, st));
      }
      // ---------- the survey: a list of modems in, one row per modem out, three whole attempts each ----------
      // New on 2026-12-09. Additive only: its own folder under DATA_DIR, its own routes under /api/scan, and it
      // writes no database row at all. The modems come from numbers and ranges or from a sheet, and the sheet that
      // comes out carries exactly the modems that went in, in the order they went in.
      if (p === '/api/scan/parse' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 12 * 1024 * 1024);
        let rows;
        if (b.b64) {
          const buf = Buffer.from(String(b.b64).replace(/^data:[^,]*,/, ''), 'base64');
          const nm = String(b.name || '').toLowerCase();
          rows = /\.(xlsx|xlsm)$/.test(nm) ? xlsxRows(buf) : scanRowsFromText(buf.toString('utf8'));
        } else rows = scanRowsFromText(b.text);
        const got = scanIdsFromRows(rows);
        const ids = got.ids;
        return json(res, 200, { ok: true, count: ids.length, ids: ids.slice(0, 5000), first: ids[0] || '',
          last: ids[ids.length - 1] || '', column: got.col >= 0 ? scanColLetter(got.col) : '',
          header: got.header || '', skipped: got.skipped });
      }
      if (p === '/api/scan/state' && method === 'GET') {
        if (!currentUser(req)) return json(res, 401, { error: 'unauthorized' });
        const st = scanReadState();
        if (!st) return json(res, 200, { running: !!SCAN.child, state: null });
        if (String(url.searchParams.get('lean') || '') === '1') {
          const rows = (st.rows || []).filter((r) => r.status !== 'pending').map((r) => ({ idx: r.idx, gwid: r.gwid, status: r.status, attempts: r.attempts, meters_total: r.meters_total, meters_ok: r.meters_ok, detail: r.detail, seconds: r.seconds }));
          // every meter that did not answer, with the modem's own reason: the page shows it as a table, and the lean
          // rows above carry no meter detail (owner 2026-12-09)
          const notAnswered = [];
          for (const r of st.rows || []) for (const m of r.meters || []) if (!m.online) notAnswered.push([r.gwid, String(m.serial), String(m.why || 'no reason')]);
          return json(res, 200, { running: !!SCAN.child, state: { run_id: st.run_id, started_at: st.started_at, finished: st.finished, stopped: st.stopped, error: st.error, total: st.total, done: st.done, ok: st.ok, failed: st.failed, retry: st.retry || null, phase: st.phase || 0, phases: st.phases || 1, phase_retry: !!st.phase_retry, phase_total: st.phase_total || 0, phase_done: st.phase_done || 0, meters_total: st.meters_total || 0, meters_ok: st.meters_ok || 0, meters_failed: st.meters_failed || 0, meter_reasons: st.meter_reasons || {}, progress: st.progress || null, not_answered: notAnswered, workers: st.workers, elapsed: st.elapsed, in_flight: st.in_flight || [], rows } });
        }
        return json(res, 200, { running: !!SCAN.child, state: st });
      }
      if (p === '/api/scan/start' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        if (SCAN.child) return json(res, 409, { error: 'A run is already going, wait for it or stop it' });
        const b = await readBody(req, 400000);
        const workers = Math.max(1, Math.min(30, Number(b.workers) || 10));
        const attempts = Math.max(1, Math.min(5, Number(b.attempts) || 3));
        let ids = Array.isArray(b.ids) ? b.ids.map((x) => String(x).trim()).filter(Boolean) : [];
        if (!ids.length && b.numbers) ids = scanBuildIds(b.numbers, String(b.suffix || '4GR4'));
        ids = ids.filter((x) => /^XL\d{1,6}_[A-Za-z0-9]{2,8}$/i.test(x));
        if (!ids.length) return json(res, 400, { error: 'No modems in the request' });
        if (ids.length > 5000) return json(res, 400, { error: 'At most 5000 modems per run' });
        const dir = path.join(DATA_DIR, 'scan');
        fs.mkdirSync(dir, { recursive: true });
        for (const f of ['state.json', 'results.csv', 'meters.csv', 'control.json', 'raw.jsonl']) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
        const runId = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
        const args = [path.join(__dirname, 'scanjob', 'scan_survey.py'), '--ids', ids.join(','), '--workers', String(workers),
          '--attempts', String(attempts), '--state', path.join(dir, 'state.json'), '--out-dir', dir,
          '--control', path.join(dir, 'control.json'), '--run-id', runId];
        const child = spawn('python3', args, { cwd: __dirname, env: Object.assign({}, process.env) });
        SCAN.child = child;
        SCAN.started = new Date().toISOString();
        child.stdout.on('data', (d) => console.log('scan: ' + String(d).trim().slice(0, 400)));
        child.stderr.on('data', (d) => console.error('scan err: ' + String(d).trim().slice(0, 400)));
        child.on('exit', (code) => { console.log('scan exit ' + code); SCAN.child = null; });
        child.on('error', (e) => { console.error('scan spawn failed: ' + e.message); SCAN.child = null; });
        try { audit((currentUser(req) || {}).email || 'admin', 'scan-start', 'scan', runId, null, { total: ids.length, workers, attempts }); } catch {}
        return json(res, 200, { ok: true, run_id: runId, total: ids.length, workers, attempts });
      }
      // The Retry button: pressed by him, after a run has finished. Never started by the server on its own.
      // Works over the finished run's own state file (its modems and meters stay), a copy of the run is kept first.
      if (p === '/api/scan/retry' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        if (SCAN.child) return json(res, 409, { error: 'A run is already going, wait for it or stop it' });
        const b = await readBody(req, 4000);
        const workers = Math.max(1, Math.min(30, Number(b.workers) || 10));
        const attempts = Math.max(1, Math.min(50, Math.floor(Number(b.attempts)) || 3));
        // Owner request 2026-12-09: the two reply waits are set on the Retry box only, and they belong to this pass.
        const rTimeout = Math.max(5, Math.min(30, Number(b.timeout) || 30));
        const rMeterTimeout = Math.max(10, Math.min(60, Number(b.meterTimeout) || 60));
        const dir = path.join(DATA_DIR, 'scan');
        const st = scanReadState();
        if (!st || !Array.isArray(st.rows) || !st.rows.length) return json(res, 400, { error: 'There is no finished run to retry' });
        if (st.finished !== true) return json(res, 409, { error: 'The run has not finished yet: wait for it to end, then press Retry' });
        const keep = path.join(dir, 'pre-retry-' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z');
        // Owner order 2026-12-13: a retry's copy must not pile up on the volume. Only the newest copy is ever kept,
        // and it is deleted when the retry ends clean; a retry that dies keeps its one copy, since that is the state it left.
        try { for (const f of fs.readdirSync(dir)) if (/^pre-retry-/.test(f) && path.join(dir, f) !== keep) fs.rmSync(path.join(dir, f), { recursive: true, force: true }); } catch (e) { console.error('old pre-retry copies: ' + e.message); }
        try { fs.mkdirSync(keep, { recursive: true }); for (const f of ['state.json', 'results.csv', 'meters.csv', 'raw.jsonl']) if (fs.existsSync(path.join(dir, f))) fs.copyFileSync(path.join(dir, f), path.join(keep, f)); } catch (e) { return json(res, 500, { error: 'Could not keep a copy of the run first: ' + e.message }); }
        try { fs.unlinkSync(path.join(dir, 'control.json')); } catch {}
        const args = [path.join(__dirname, 'scanjob', 'scan_survey.py'), '--retry', '--workers', String(workers), '--attempts', String(attempts),
          '--timeout', String(rTimeout), '--meter-timeout', String(rMeterTimeout),
          '--state', path.join(dir, 'state.json'), '--out-dir', dir, '--control', path.join(dir, 'control.json'), '--run-id', String(st.run_id || '')];
        const child = spawn('python3', args, { cwd: __dirname, env: Object.assign({}, process.env) });
        SCAN.child = child;
        SCAN.started = new Date().toISOString();
        child.stdout.on('data', (d) => console.log('scan: ' + String(d).trim().slice(0, 400)));
        child.stderr.on('data', (d) => console.error('scan err: ' + String(d).trim().slice(0, 400)));
        child.on('exit', (code) => {
          console.log('scan retry exit ' + code); SCAN.child = null;
          if (code === 0) { try { fs.rmSync(keep, { recursive: true, force: true }); console.log('pre-retry copy removed: ' + path.basename(keep)); } catch (e) { console.error('pre-retry copy: ' + e.message); } }
        });
        child.on('error', (e) => { console.error('scan retry spawn failed: ' + e.message); SCAN.child = null; });
        try { audit((currentUser(req) || {}).email || 'admin', 'scan-retry', 'scan', String(st.run_id || ''), null, { workers, attempts, timeout: rTimeout, meter_timeout: rMeterTimeout }); } catch {}
        return json(res, 200, { ok: true, run_id: st.run_id, workers, attempts, timeout: rTimeout, meter_timeout: rMeterTimeout, copy: path.basename(keep) });
      }
      // One modem read once, every raw reply kept whole: for looking at what a meter really returns. It touches no run data.
      if (p === '/api/scan/probe' && method === 'GET') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const g = String(url.searchParams.get('modem') || '');
        if (!/^XL\d{1,6}_[A-Za-z0-9]{2,8}$/i.test(g)) return json(res, 400, { error: 'Bad modem id' });
        try { return json(res, 200, { running: !!SCAN.child, probe: JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'scan', 'probe-' + g + '.json'), 'utf8')) }); } catch { return json(res, 200, { running: !!SCAN.child, probe: null }); }
      }
      if (p === '/api/scan/probe' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        if (SCAN.child) return json(res, 409, { error: 'A run is already going, wait for it or stop it' });
        const b = await readBody(req, 2000);
        const g = String(b.modem || '').trim();
        if (!/^XL\d{1,6}_[A-Za-z0-9]{2,8}$/i.test(g)) return json(res, 400, { error: 'Bad modem id' });
        const dir = path.join(DATA_DIR, 'scan'); fs.mkdirSync(dir, { recursive: true });
        try { fs.unlinkSync(path.join(dir, 'probe-' + g + '.json')); } catch {}
        const child = spawn('python3', [path.join(__dirname, 'scanjob', 'scan_survey.py'), '--probe', g, '--state', path.join(dir, 'state.json'), '--out-dir', dir], { cwd: __dirname, env: Object.assign({}, process.env) });
        SCAN.child = child; SCAN.started = new Date().toISOString();
        child.stdout.on('data', (d) => console.log('scan: ' + String(d).trim().slice(0, 400)));
        child.stderr.on('data', (d) => console.error('scan err: ' + String(d).trim().slice(0, 400)));
        child.on('exit', (code) => { console.log('scan probe exit ' + code); SCAN.child = null; });
        child.on('error', (e) => { console.error('scan probe spawn failed: ' + e.message); SCAN.child = null; });
        try { audit((currentUser(req) || {}).email || 'admin', 'scan-probe', 'scan', g, null, {}); } catch {}
        return json(res, 200, { ok: true, modem: g });
      }
      if (p === '/api/scan/stop' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const dir = path.join(DATA_DIR, 'scan');
        try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'control.json'), JSON.stringify({ stop: true })); } catch {}
        if (SCAN.child) {
          const child = SCAN.child;
          // a killed pass is closed out once the child is gone, so the Retry button can start again
          child.once('exit', () => setTimeout(() => scanCloseRetry(), 500));
          try { child.kill('SIGTERM'); } catch {}
        } else scanCloseRetry();
        return json(res, 200, { ok: true });
      }
      if (p === '/api/scan/locations' && method === 'GET') {
        if (!currentUser(req)) return json(res, 401, { error: 'unauthorized' });
        const loc = locLoad(); if (!loc) return json(res, 200, { stored: false });
        return json(res, 200, { stored: true, meta: loc.meta, coverage: locCoverage(loc) });
      }
      if (p === '/api/scan/locations' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 12 * 1024 * 1024);
        let rows;
        try {
          if (b.b64) { const buf = Buffer.from(String(b.b64).replace(/^data:[^,]*,/, ''), 'base64'); rows = /\.(xlsx|xlsm)$/i.test(String(b.name || '')) ? xlsxRows(buf) : scanRowsFromText(buf.toString('utf8')); }
          else rows = scanRowsFromText(b.text);
        } catch (e) { return json(res, 400, { error: 'Could not read the file: ' + e.message }); }
        let got; try { got = locParse(rows); } catch (e) { return json(res, 400, { error: e.message }); }
        if (!got.map.size) return json(res, 400, { error: 'No meter numbers found in the sheet' });
        const dir = LOC_DIR(); fs.mkdirSync(dir, { recursive: true });
        const old = ['locations.csv', 'locations.meta.json'].filter((f) => fs.existsSync(path.join(dir, f)));
        if (old.length) { const bk = path.join(dir, 'locations-prev', new Date().toISOString().replace(/[:.]/g, '-')); fs.mkdirSync(bk, { recursive: true }); for (const f of old) fs.copyFileSync(path.join(dir, f), path.join(bk, f)); }
        const csv = '\ufeff' + [['Meters No', 'Building', 'Customers Name'], ...[...got.map].map(([k, v]) => [k, v[0], v[1]])].map((r) => r.map(csvCell).join(',')).join('\r\n');
        fs.writeFileSync(path.join(dir, 'locations.csv.tmp'), csv); fs.renameSync(path.join(dir, 'locations.csv.tmp'), path.join(dir, 'locations.csv'));
        const meta = { name: String(b.name || 'sheet').slice(0, 200), uploaded_at: new Date().toISOString(), rows: got.data, meters: got.map.size, duplicates: got.dups, blank_meter: got.blank, columns: got.cols };
        fs.writeFileSync(path.join(dir, 'locations.meta.json'), JSON.stringify(meta));
        const loc = locLoad(); return json(res, 200, { ok: true, meta, coverage: locCoverage(loc) });
      }
      if (p === '/api/scan/export' && method === 'GET') {
        if (!currentUser(req)) return json(res, 401, { error: 'unauthorized' });
        const dir = path.join(DATA_DIR, 'scan');
        const which = String(url.searchParams.get('file') || 'results') === 'meters' ? 'meters' : 'results';
        const fp = path.join(dir, which + '.csv');
        if (!fs.existsSync(fp)) return json(res, 404, { error: 'No export yet' });
        let csv = fs.readFileSync(fp, 'utf8');
        // a counter tile on the Survey page downloads just its own rows, same columns as the full sheet
        const subset = String(url.searchParams.get('subset') || '');
        const SUBSETS = { modems: { total: null, done: (st) => st !== 'Waiting' && st !== 'Running', ok: (st) => st === 'OK', failed: (st) => ['Failed', 'No reply', 'Bad reply', 'Unknown modem'].includes(st) },
          meters: { total: null, answered: (st) => st === 'answered', not_answered: (st) => st === 'no answer' } };
        let subName = '';
        if (subset) {
          const defs = SUBSETS[which === 'meters' ? 'meters' : 'modems'];
          if (!Object.prototype.hasOwnProperty.call(defs, subset)) return json(res, 400, { error: 'Unknown subset' });
          subName = subset.replace(/_/g, '-');
          if (defs[subset]) {
            const rows0 = csvRows(csv.replace(/^\ufeff/, '')); const si = rows0.length ? rows0[0].indexOf('Status') : -1;
            if (si < 0) return json(res, 500, { error: 'Status column not found' });
            csv = '\ufeff' + [rows0[0]].concat(rows0.slice(1).filter((r) => defs[subset](r[si]))).map((r) => r.map(csvCell).join(',')).join('\r\n');
          }
        }
        if (which === 'meters') { const loc = locLoad(); if (loc) csv = locApplyCsv(csv, loc); }
        else { const loc = locLoad(); const mp = path.join(dir, 'meters.csv'); if (loc && fs.existsSync(mp)) csv = locApplyModemsCsv(csv, fs.readFileSync(mp, 'utf8'), loc); }
        const base = (which === 'meters' ? 'survey-meters' : 'survey-modems') + (subName ? '-' + subName : '');
        if (String(url.searchParams.get('format') || '') === 'xlsx') {
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'Content-Disposition': 'attachment; filename="' + base + '.xlsx"', 'Cache-Control': 'no-store' });
          return res.end(csvXlsxBuffer(csv, which === 'meters' ? 'Meters' : 'Modems'));
        }
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="' + base + '.csv"', 'Cache-Control': 'no-store' });
        return res.end(csv);
      }
      // Owner order 2026-12-13: one command, one real file download: the meters that did not answer and the modems that are offline.
      if (p === '/api/scan/noanswer.xlsx' && method === 'GET') {
        if (!currentUser(req)) return json(res, 401, { error: 'unauthorized' });
        const buf = xlsxBuffer(scanNoAnswerSheets());
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="meters-not-answered-and-modems-offline.xlsx"', 'Cache-Control': 'no-store' });
        return res.end(buf);
      }
      if (p === '/api/survey/control' && method === 'POST') {
        if ((currentUser(req)||{}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 2000);
        const dir = path.join(DATA_DIR, 'survey'); fs.mkdirSync(dir, { recursive: true });
        const ctl = { paused: !!b.paused, stop: !!b.stop };
        fs.writeFileSync(path.join(dir, 'control.json'), JSON.stringify(ctl));
        if (ctl.stop && surveyState.child) { try { surveyState.child.kill('SIGTERM'); } catch {} }
        return json(res, 200, Object.assign({ ok: true }, ctl));
      }
      if (p === '/api/survey/clear' && method === 'POST') {
        if ((currentUser(req)||{}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        if (surveyState.child) return json(res, 409, { error: 'busy' });
        const dir = path.join(DATA_DIR, 'survey');
        for (const f of ['state.json', 'export.csv', 'control.json']) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
        for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (/\.w\d+\.json$/.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }
        surveyState.exit = null;
        return json(res, 200, { ok: true });
      }
      if (p === '/api/survey/export.xlsx' && method === 'GET') {
        const csvPath = path.join(DATA_DIR, 'survey', 'export.csv');
        if (!fs.existsSync(csvPath)) return json(res, 404, { error: 'No export yet' });
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="gateway-survey.xlsx"', 'Cache-Control': 'no-store' });
        return res.end(csvXlsxBuffer(fs.readFileSync(csvPath, 'utf8'), 'Gateway survey'));
      }
      if (p === '/api/legacy/fleet-ids' && method === 'GET') {
        const ip = clientIp(req); if (readRateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { noteFail(ip, true); return json(res, 401, { error: 'unauthorized' }); }
        const fp = path.join(NIGHT_DIR, 'fleet-ids.txt');
        let ids = []; let mtime = null;
        try {
          ids = fs.readFileSync(fp, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith('#'));
          mtime = fs.statSync(fp).mtime.toISOString();
        } catch (e) { return json(res, 404, { error: 'no fleet list yet', detail: e.message }); }
        return json(res, 200, { count: ids.length, mtime, ids });
      }
      // read-only: the ids whose last scan answered the broker (the scan-derived fleet), for a build that holds the
      // upload key. Same Bearer key as the upload routes, no session, no writes, nothing built.
      if (p === '/api/legacy/scan-answered' && method === 'GET') {
        const ip = clientIp(req); if (readRateLimited(ip)) return json(res, 429, { error: 'too many attempts' });
        if (!ingestAuthorized(req)) { noteFail(ip, true); return json(res, 401, { error: 'unauthorized' }); }
        const fp = path.join(NIGHT_DIR, 'fleet-scanned.txt');
        let ids = []; let mtime = null;
        try {
          ids = fs.readFileSync(fp, 'utf8').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith('#'));
          mtime = fs.statSync(fp).mtime.toISOString();
        } catch (e) { return json(res, 404, { error: 'no scan result yet', detail: e.message }); }
        return json(res, 200, { count: ids.length, mtime, ids });
      }
      const user = currentUser(req);
      if (p === '/api/logout' && method === 'POST') { const t = parseCookies(req).sid; if (t) db.prepare('DELETE FROM sessions WHERE token=?').run(t); return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; HttpOnly; Path=/; Max-Age=0' }); }
      if (!user) return json(res, 401, { error: 'login required' });
      { const sec = sectionOfPath(p); if (sec && !hasSection(user, sec)) return json(res, 403, { error: 'section not open for this account' }); }
      { if (!hasProjects(user) && (isProjPath(p) || url.searchParams.has('project'))) return json(res, 403, { error: 'projects not open for this account' }); }
      // ---- legacy modem page (session) ----
      if (p === '/api/legacy/meta' && method === 'GET') {
        const days = legacyDays(); const day = legacyDay(url.searchParams.get('date')) || days[0] || '';
        const m = day ? legacyMeta(day) : null; const files = {}; const stats = {};
        for (const [k, f] of Object.entries(LEGACY_FILES)) { const fp = path.join(legacyDir(day), f);
          let st = null; try { st = day ? fs.statSync(fp) : null; } catch {}
          files[k] = st ? st.size : 0;
          stats[k] = { name: f, bytes: st ? st.size : 0, mtime: st ? st.mtime.toISOString() : null, at: (m && m.files && m.files[k] && m.files[k].at) || null }; }
        const last = db.prepare('SELECT id, at, by_user, status, done_at, note FROM legacy_requests ORDER BY id DESC LIMIT 1').get() || null;
        if (!day || (!m && !files.workbook)) return json(res, 200, { available: false, date: day, days, files, stats, last_request: last });
        return json(res, 200, { available: !!files.workbook, date: day, days, built_at: (m && m.built_at) || '', sheets: (m && m.sheets) || [], note: (m && m.note) || '', files, stats, last_request: last });
      }
      if (p === '/api/legacy/dates' && method === 'GET') return json(res, 200, { days: legacyDays() });
      // a period covers every build day in it: all four sheets are read from those day files and filtered on their date column
      if (p === '/api/legacy/range-info' && method === 'GET') {
        const day = legacyDay(url.searchParams.get('date'));
        const scope = legacyScope(url.searchParams, day);
        if (!scope) return json(res, 400, { error: 'اختار الفترة صح (من - إلى)' });
        if (!scope.days.length) return json(res, 200, { all: !!scope.all, from: scope.from, to: scope.to, days: [], sheets: {} });
        const c = legacyScopeCounts(scope, day);
        legacyWarmWorkbook(scope, day);
        return json(res, 200, { all: !!scope.all, from: scope.from, to: scope.to, days: scope.days, sheets: c.sheets });
      }
      // survey files are read with an mtime-keyed cache so a re-upload is never served stale
      if (p === '/api/legacy/modems' && method === 'GET') {
        const day = legacyDay(url.searchParams.get('date'));
        const scope = legacyScope(url.searchParams, day);
        if (!scope) return json(res, 400, { error: 'اختار الفترة صح (من - إلى)' });
        const plan = legacySheetPlan('meter', scope, day);
        const rep = legacyReadSurvey('night-survey.json'); const gw = legacyReadSurvey('night-survey-gateways.json');
        const bmap = plan.days.length ? legacyModemBuildings(plan) : new Map();
        const sheetCount = legacyModemMeterCounts(plan);
        const mr2 = legacyMeterRows(plan);
        let rows;
        if (gw && Array.isArray(gw.gateways) && gw.gateways.length) {
          rows = gw.gateways.map((g) => {
            const bs = [...(bmap.get(String(g.gwid)) || [])];
            const sheetN = sheetCount.get(String(g.gwid));
            return { gwid: String(g.gwid || ''), status: g.status || null,
              meters: g.meters_known ? (Number(g.meter_count) || 0) : null,
              problems: mr2.badByGw.has(String(g.gwid)) ? mr2.badByGw.get(String(g.gwid)) : (Number(g.meters_in_error) || 0),
              review: mr2.badByGw.has(String(g.gwid)) || Number(g.meters_in_error) > 0,
              no_meter_list: String(g.status || '') === 'online' && !g.meters_known,
              building: bs[0] || '', more_buildings: Math.max(0, bs.length - 1), note: String(g.note || ''),
              serials: (g.meters || []).map((m) => String(m.serial || m.meter || '')).filter(Boolean).join(' ') };
          });
        } else {
          rows = [...sheetCount.entries()].map(([gwid, n]) => { const bs = [...(bmap.get(gwid) || [])];
            return { gwid, status: null, meters: n, problems: 0, building: bs[0] || '', more_buildings: Math.max(0, bs.length - 1), note: '' }; });
        }
        const fl = fleetState();
        if (fl) {
          // the survey file carries no building, so the label the sheet already knows stays with each modem
          const bldBy = new Map(rows.map((r) => [String(r.gwid), r]));
          const bfbModems = bfbMaps().modems;
          // needs review = the modem has at least one meter reporting a problem, the same rule the sheet path used
          const probBy = new Map(db.prepare("SELECT gwid, count(*) c FROM fleet_meters WHERE run_id=? AND state='problem' GROUP BY gwid").all(fl.id).map((x) => [x.gwid, x.c]));
          const serBy = new Map(db.prepare("SELECT gwid, group_concat(serial, ' ') s FROM fleet_meters WHERE run_id=? GROUP BY gwid").all(fl.id).map((x) => [x.gwid, x.s]));
          const bstat = { total: 0, joined: 0, name_only: 0, number_only: 0, none: 0, from_fallback: 0 };
          rows = db.prepare('SELECT gwid, status, meters FROM fleet_modems WHERE run_id=? ORDER BY gwid').all(fl.id).map((r) => ({
            gwid: r.gwid, status: r.status || null, meters: r.meters,
            problems: probBy.get(r.gwid) || 0, review: probBy.has(r.gwid),
            no_meter_list: String(r.status || '') === 'online' && !r.meters,
            building: bldJoin((bldBy.get(String(r.gwid)) || {}).building || '', bfbModems.get(String(r.gwid)) || ''),
            building_number: (bldBy.get(String(r.gwid)) || {}).building || '', building_name: bfbModems.get(String(r.gwid)) || '',
            more_buildings: (bldBy.get(String(r.gwid)) || {}).more_buildings || 0,
            note: (bldBy.get(String(r.gwid)) || {}).note || '', serials: serBy.get(r.gwid) || '' })).map((r) => {
            if (!r.building_number && r.building_name) bstat.from_fallback++;
            bstat.total++; bstat[bldKind(r.building)]++; return r; });
          return json(res, 200, { available: rows.length > 0, at: fl.at, count: rows.length, fleet: { at: fl.at }, buildings: bstat, modems: rows });
        }
        return json(res, 200, { available: rows.length > 0, at: rep ? String(rep.generated_at || '') : '', count: rows.length, modems: rows });
      }
      if (p === '/api/legacy/meters' && method === 'GET') {
        const day = legacyDay(url.searchParams.get('date'));
        const scope = legacyScope(url.searchParams, day);
        if (!scope) return json(res, 400, { error: 'اختار الفترة صح (من - إلى)' });
        const plan = legacySheetPlan('meter', scope, day);
        const mr = legacyMeterRows(plan);
        const fl = fleetState();
        if (fl) {
          const bldByS = legacyMeterBuildings(plan);
          const bfb = bfbMaps(); const ufM = ufbMap();
          const bstat = { total: 0, joined: 0, name_only: 0, number_only: 0, none: 0, from_fallback: 0 };
          const rowsF = db.prepare('SELECT gwid, serial, model, state, err FROM fleet_meters WHERE run_id=? ORDER BY gwid, serial').all(fl.id).map((r) => {
            const sheet = bldByS.get(String(r.serial)) || {};
            const stored = sheet.building || '';
            const name = bfb.meters.get(String(r.serial)) || '';
            const b = bldJoin(stored, name);
            if (!stored && name) bstat.from_fallback++;
            bstat.total++; bstat[bldKind(b)]++;
            return { gwid: r.gwid, serial: r.serial, model: r.model || '', building: b, building_number: stored, building_name: name, unit: ufM.get(String(r.serial)) || '',
              more_buildings: sheet.more_buildings || 0,
              status: r.state === 'online' ? 'online' : 'offline', kind: r.state === 'problem' ? 'meter' : (r.state === 'never_read' ? 'never_read' : ''),
              problem: r.err || (r.state === 'never_read' ? 'لم يُقرأ' : ''), at: fl.at };
          });
          // the meters the night job's map adds for modems whose list could not be read are real meters we have never
          // asked, so they are listed as their own never-read rows instead of inflating the online/offline ones
          const nrdM = nightDoneToday();
          let addedM = 0;
          if (nrdM) {
            const have = new Set(rowsF.map((x) => String(x.gwid) + '|' + String(x.serial)));
            const sheetP = legacySheetPairs(plan);
            for (const k of nightMapPairs()) {
              if (have.has(k) || !sheetP.has(k)) continue; have.add(k);
              const [g, se] = k.split('|');
              const sheet = bldByS.get(String(se)) || {};
              const nmB = bfb.meters.get(String(se)) || '';
              rowsF.push({ gwid: g, serial: se, model: '', building: bldJoin(sheet.building || '', nmB), building_number: sheet.building || '',
                building_name: nmB, unit: ufM.get(String(se)) || '', more_buildings: sheet.more_buildings || 0,
                status: 'offline', kind: 'never_read', problem: 'لم يُقرأ', at: fl.at });
              addedM++;
            }
          }
          return json(res, 200, { available: rowsF.length > 0, at: fl.at, count: rowsF.length, totals: null, fleet: { at: fl.at },
            night: nrdM ? { run_id: nrdM.id, added: addedM } : null, buildings: bstat, meters: rowsF });
        }
        return json(res, 200, { available: mr.rows.length > 0, at: mr.at, count: mr.rows.length, totals: mr.totals, meters: mr.rows });
      }
      // dashboard under Legacy Modem: real totals from the meter sheet, the online/offline split waits for its source
      if (p === '/api/legacy/dash' && method === 'GET') {
        const day = legacyDay(url.searchParams.get('date'));
        const scope = legacyScope(url.searchParams, day);
        if (!scope) return json(res, 400, { error: 'اختار الفترة صح (من - إلى)' });
        const plan = legacySheetPlan('meter', scope, day);
        const head = legacySheetHead(plan.days, plan.key);
        if (!head.cols.length) {
          // no meter sheet uploaded: the broker survey alone is enough to fill the dashboard
          const flo = fleetState();
          if (!flo) return json(res, 200, { available: false, all: !!scope.all, modems: null, meters: null });
          const probsO = db.prepare("SELECT gwid, serial, model, err FROM fleet_meters WHERE run_id=? AND state='problem' ORDER BY gwid, serial").all(flo.id);
          const neverO = db.prepare("SELECT count(*) c FROM fleet_meters WHERE run_id=? AND state='never_read'").get(flo.id).c;
          const noListO = db.prepare("SELECT count(*) c FROM fleet_modems WHERE run_id=? AND status='online' AND meters=0").get(flo.id).c;
          const reviewO = db.prepare("SELECT count(DISTINCT gwid) c FROM fleet_meters WHERE run_id=? AND state='problem'").get(flo.id).c;
          const bO = flo.buckets || {};
          return json(res, 200, { available: true, all: !!scope.all, source: 'fleet',
            fleet: { id: flo.id, at: flo.at, source: flo.source, modems_total: flo.modems_total, modems_online: flo.modems_online, modems_offline: flo.modems_offline,
              meters_total: flo.meters_total, meters_online: flo.meters_online, meters_problem: flo.meters_problem, meters_never_read: neverO, buckets: bO },
            modems: { total: flo.modems_total, online: flo.modems_online, offline: flo.modems_offline, meters_online: flo.meters_online,
              meters_offline: flo.meters_problem + neverO, problems: reviewO, review: reviewO, unknown_meters: noListO, surveyed: flo.modems_total },
            meters: { total: flo.meters_total, offline_modems: Number(bO.modem_offline) || 0, online: flo.meters_online, problem: flo.meters_problem,
              never_read: neverO, known: flo.meters_total, offline: flo.meters_problem + neverO, in_error: flo.meters_problem },
            survey: { at: flo.at, total: flo.modems_total, online: flo.modems_online, offline: flo.modems_offline, meters: flo.meters_total,
              meters_online: flo.meters_online, meters_problem: flo.meters_problem, meters_never_read: neverO, meters_offline: flo.meters_problem + neverO,
              meters_core: flo.meters_total, meters_in_error: flo.meters_problem, fleet: true },
            meter_problems: probsO.map((x) => ({ gwid: x.gwid, serial: x.serial, model: x.model || '', building: '', more_buildings: 0, unit: '', err: x.err || '', kind: 'meter', result: 'timeout', detail: x.err || '' })),
            meter_problem_total: probsO.length, by_project: [], modems_list: [] });
        }
        const ix = (name) => head.cols.findIndex((x) => String(x).toLowerCase() === name.toLowerCase());
        const iModem = ix('Gateway Name (Modem)'); const iBuild = ix('Building Number'); const iProj = ix('Project');
        const modems = new Map(); const buildings = new Set(); const byProj = new Map(); let rows = 0; let metersOfflineModems = 0;
        const gwSurvey = legacyReadSurvey('night-survey-gateways.json');
        const offlineGw = new Set((gwSurvey && Array.isArray(gwSurvey.gateways) ? gwSurvey.gateways : []).filter((g) => String(g.status || '') === 'offline').map((g) => String(g.gwid)));
        for (const r of legacySheetRows(plan.days, plan.key, plan.from, plan.to)) {
          rows++;
          const m = iModem >= 0 ? String(r[iModem] || '').trim() : '';
          const b = iBuild >= 0 ? String(r[iBuild] || '').trim() : '';
          const pj = iProj >= 0 ? String(r[iProj] || '').trim() : '';
          if (m) { const e = modems.get(m) || { modem: m, meters: 0, buildings: new Set() }; e.meters++; if (b) e.buildings.add(b); modems.set(m, e); if (offlineGw.has(m)) metersOfflineModems++; }
          if (b) buildings.add(b);
          if (pj) byProj.set(pj, (byProj.get(pj) || 0) + 1);
        }
        const list = [...modems.values()].map((x) => ({ modem: x.modem, meters: x.meters, buildings: x.buildings.size })).sort((a, b) => b.meters - a.meters);
        const mr = legacyMeterRows(plan);
        const meterProblems = mr.badRows;
        // every meter that did not answer, in one table: the survey's own faults, the meters on gateways that answer
        // no meter, and the meters whose modem is offline (matched from the sheet by the survey)
        const finP = legacyReadSurvey('night-survey-final-readout.json');
        const seenP = new Set(meterProblems.map((x) => String(x.gwid) + '|' + String(x.serial)));
        const bmapP = plan.days.length ? legacyModemBuildings(plan) : new Map();
        const addProblems = (arr, prob, result) => {
          for (const x of (Array.isArray(arr) ? arr : [])) {
            const k = String(x.gwid || '') + '|' + String(x.serial || '');
            if (!x || !x.serial || seenP.has(k)) continue;
            seenP.add(k);
            const bs = [...(bmapP.get(String(x.gwid || '')) || [])];
            meterProblems.push({ gwid: String(x.gwid || ''), building: bs[0] || '', more_buildings: Math.max(0, bs.length - 1),
              serial: String(x.serial || ''), model: String(x.model || ''), problem: prob, result: String(x.result || result || ''),
              detail: String(x.err || ''), rqid: x.rqid == null ? null : x.rqid, kind: 'gateway', at: '' });
          }
        };
        addProblems(finP && finP.meters_offline_gateway_side_list, 'gateway_no_reply', 'timeout');
        addProblems(finP && finP.meters_offline_modem_list, 'modem_offline', 'offline');
        let survey = null;
        try { survey = JSON.parse(fs.readFileSync(path.join(LEGACY_DIR, 'night-survey.json'), 'utf8')); } catch {}
        const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) ? null : Number(v);
        const sv = survey ? {
          at: String(survey.generated_at || ''), minutes: Number(survey.duration_minutes) || 0,
          total: Number(survey.gateways_total) || 0, online: Number(survey.gateways_online) || 0,
          offline: Number(survey.gateways_offline) || 0,
          // meter-level numbers: the meter pass fills meters_online / meters_offline / meters_problem; until it lands they stay null (not zero)
          // the meter total the owner reads includes the meters the sheet knows on modems that never answered info:
          // they are real meters, so they belong in the total, and they show as their own row in the meter block
          meters_core: (mr.totals && mr.totals.total) || num(survey.meters_total),
          meters_offline_modem: metersOfflineModems,
          meters: (((mr.totals && mr.totals.total) || num(survey.meters_total)) || 0) + metersOfflineModems,
          meters_online: mr.totals ? mr.totals.online : num(survey.meters_online),
          meters_offline: mr.totals ? mr.totals.offline : num(survey.meters_offline),
          meters_problem: mr.totals ? mr.totals.problem : num(survey.meters_problem !== undefined ? survey.meters_problem : survey.meters_in_error),
          meters_online_list: Array.isArray(survey.meters_online_list) ? survey.meters_online_list.slice(0, 500) : null,
          meters_offline_list: Array.isArray(survey.meters_offline_list) ? survey.meters_offline_list.slice(0, 500) : null,
          meters_offline_dead: mr.totals ? (mr.totals.offline_dead == null ? null : mr.totals.offline_dead) : null,
          dead_gateways: mr.totals ? (mr.totals.dead_gateways == null ? null : mr.totals.dead_gateways) : null,
          meters_in_error: num(survey.meters_in_error) || 0, gw_with_errors: Number(survey.gateways_with_meter_errors) || 0,
          offline_list: Array.isArray(survey.offline) ? survey.offline.slice(0, 300).map((x) => ({ gwid: String(x.gwid || ''), meters: x.meters_known ? (Number(x.meters) || 0) : null, note: String(x.note || '') })) : [],
        } : null;
        const out = {
          available: true, all: !!scope.all, days: plan.days.length, survey: sv,
          modems: { total: modems.size, buildings: buildings.size, meters: rows,
            meters_online: sv && sv.meters_core != null ? Math.max(0, Number(sv.meters_core) - metersOfflineModems) : null,
            meters_offline: metersOfflineModems, meters_noml: null,
            online: sv ? sv.online : null, offline: sv ? sv.offline : null,
            problems: (mr.totals && mr.totals.gw_problem != null) ? mr.totals.gw_problem : (sv ? sv.gw_with_errors : null),
            unknown_meters: (() => { const g2 = legacyReadSurvey('night-survey-gateways.json'); return g2 && Array.isArray(g2.gateways) ? g2.gateways.filter((x) => String(x.status || '') === 'online' && !x.meters_known).length : null; })(),
            surveyed: sv ? sv.total : null },
          meters: { total: rows, offline_modems: metersOfflineModems, known: sv ? sv.meters : null, in_error: sv ? sv.meters_in_error : null,
            online: sv ? sv.meters_online : null, offline: sv ? sv.meters_offline : null, problem: sv ? sv.meters_problem : null },
          meter_problems: meterProblems.slice(0, 2000), meter_problem_total: meterProblems.length,
          by_project: [...byProj.entries()].map(([k, v]) => ({ project: k, meters: v })).sort((a, b) => b.meters - a.meters),
          modems_list: list.slice(0, 500),
        };
        // when the fleet records were ingested, the dashboard numbers come from them, not from the sheet or the survey
        const fl = fleetState();
        if (fl) {
          const probs = db.prepare("SELECT gwid, serial, model, err FROM fleet_meters WHERE run_id=? AND state='problem' ORDER BY gwid, serial").all(fl.id);
          // never-read is its own state everywhere: counted from the records, never folded into "has a problem"
          const neverN = db.prepare("SELECT count(*) c FROM fleet_meters WHERE run_id=? AND state='never_read'").get(fl.id).c;
          out.fleet = { id: fl.id, at: fl.at, source: fl.source, modems_total: fl.modems_total, modems_online: fl.modems_online,
            modems_offline: fl.modems_offline, meters_total: fl.meters_total, meters_online: fl.meters_online,
            meters_problem: fl.meters_problem, meters_never_read: fl.meters_never_read, buckets: fl.buckets };
          out.modems = Object.assign({}, out.modems, { total: fl.modems_total, online: fl.modems_online, offline: fl.modems_offline,
            meters_online: fl.meters_online, meters_offline: fl.meters_problem + fl.meters_never_read, problems: fl.meters_problem });
          // the fleet is the list we keep (fleet-ids.txt), not the count the last survey walked: the card shows both,
          // so a walk list that is narrower than the fleet can never pass for the fleet itself
          try {
            const flIds = fs.readFileSync(path.join(NIGHT_DIR, 'fleet-ids.txt'), 'utf8').split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#'));
            if (flIds.length) { out.modems.fleet_total = flIds.length; out.modems.surveyed = Number(fl.modems_total) || Number(out.modems.surveyed) || null; }
          } catch {}
          out.meters = Object.assign({}, out.meters, { offline_modems: Number(fl.buckets && fl.buckets.modem_offline) || 0, total: fl.meters_total, online: fl.meters_online,
            problem: fl.meters_problem, never_read: neverN, known: fl.meters_total,
            offline: fl.meters_problem + neverN, in_error: fl.meters_problem });
          const bldD = legacyMeterBuildings(plan); const bfbD = bfbMaps().meters; const ufD = ufbMap();
          out.meter_problems = probs.map((x) => {
            const sb = bldD.get(String(x.serial)) || {};
            return { gwid: x.gwid, serial: x.serial, model: x.model, building: bldJoin(sb.building || '', bfbD.get(String(x.serial)) || ''),
              more_buildings: sb.more_buildings || 0, unit: ufD.get(String(x.serial)) || '', err: x.err || '', kind: 'meter', result: 'timeout', detail: x.err || '' };
          });
          out.meter_problem_total = probs.length;
          // every dashboard block reads the survey block, so the survey numbers come from the fleet records too
          const nm = db.prepare("SELECT count(*) c FROM fleet_modems WHERE run_id=? AND status='online' AND meters=0").get(fl.id).c;
          const reviewN = db.prepare("SELECT count(DISTINCT gwid) c FROM fleet_meters WHERE run_id=? AND state='problem'").get(fl.id).c;
          // never-read is its own state everywhere: counted from the records, never folded into "has a problem"
          out.modems.problems = reviewN; out.modems.review = reviewN;
          out.survey = Object.assign({}, out.survey || {}, { at: fl.at, total: fl.modems_total, online: fl.modems_online, offline: fl.modems_offline,
            meters: fl.meters_total, meters_online: fl.meters_online, meters_problem: fl.meters_problem, meters_never_read: fl.meters_never_read,
            meters_offline: fl.meters_problem + neverN, meters_core: fl.meters_total, meters_in_error: fl.meters_problem, meters_never_read: neverN,
            gateways_with_meter_errors: null, fleet: true });
          out.modems.unknown_meters = nm;
          // the night job's own meter population for today, when a run has finished today: today's survey plus the
          // sheet meters its map adds, with the rows carried over from earlier days left out. The online/problem split
          // stays the survey's, so the cards keep adding up and the fault list below them still matches its count.
          const nrd = nightDoneToday();
          if (nrd) {
            const sc = nightMeterScope(fl, legacySheetPairs(plan));
            const probN = Number(fl.meters_problem) || 0;
            const neverScoped = Math.max(0, sc.total - (Number(fl.meters_online) || 0) - probN);
            out.fleet.meters_total = sc.total; out.fleet.meters_never_read = neverScoped;
            out.fleet.night = { run_id: nrd.id, at: nrd.readout.generated_at || nrd.at, readout_total: nrd.readout.meters_total, added: sc.added, survey: sc.survey };
            out.meters.total = sc.total; out.meters.never_read = neverScoped; out.meters.known = sc.total;
            out.meters.offline = probN + neverScoped;
            out.survey.meters = sc.total; out.survey.meters_core = sc.total;
            out.survey.meters_never_read = neverScoped; out.survey.meters_offline = probN + neverScoped;
          }
        }
        return json(res, 200, out);
      }
      if (p === '/api/night/status' && method === 'GET') return json(res, 200, nightStatus());
      if (p === '/api/night/schedule-plan' && method === 'GET') {
        // read-only: the slot table, its priority order, and the cap each mode gets. ?at=HH:MM (Cairo, today)
        // or ?at=<timestamp> asks the same question for a chosen moment
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const at = String(new URL(req.url, 'http://x').searchParams.get('at') || '');
        let nowMs = Date.now();
        if (at) {
          const hm = /^([01]?\d|2[0-3]):[0-5]\d$/.test(at) ? at.padStart(5, '0') : '';
          const t = hm ? cairoWallMs(nightCairoDay(), hm) : Date.parse(at);
          if (!Number.isFinite(t)) return json(res, 400, { error: 'at must be HH:MM (Cairo, today) or a timestamp' });
          nowMs = t;
        }
        return json(res, 200, Object.assign(nightPlan(nowMs), { at: at || null }));
      }
      if (p === '/api/night/targets' && method === 'GET') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        // what the 08:00 field sweep would touch right now: the day's offline modems and every problem meter
        try { const t = nightFieldTargets(); const j = JSON.parse(fs.readFileSync(t.file, 'utf8'));
          return json(res, 200, { ok: true, day: t.day, gateways: t.gateways, meters: t.meters, priority: t.priority,
            window_start_ms: j.window_start_ms, deadline_ms: j.deadline_ms, file: t.file }); }
        catch (e) { return json(res, 500, { error: e.message }); }
      }
      if (p === '/api/night/check' && method === 'POST') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 5000);
        return json(res, 200, await nightCheck(b.gateway));
      }
      if (p === '/api/night/reset' && method === 'POST') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        return json(res, 200, nightReset());
      }
      if (p === '/api/night/stop' && method === 'POST') {
        // stop the run that is live now: the job gets SIGTERM and its state is closed out
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        if (!nightState.running || !nightState.child) return json(res, 409, { error: 'not_running' });
        const stoppedId = nightState.runId; const stoppedMode = nightState.mode;
        try { nightState.child.kill('SIGTERM'); } catch {}
        try { db.prepare("UPDATE night_runs SET status='stopped', finished_at=CURRENT_TIMESTAMP, note=? WHERE id=?").run('stopped by ' + (user.name || user.email || 'admin'), stoppedId); } catch {}
        return json(res, 200, { ok: true, id: stoppedId, mode: stoppedMode, message: 'الرن اتوقف' });
      }
      if (p === '/api/night/run' && method === 'POST') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 20_000);
        const rawMode = String(b.mode || 'daily');
        const mode = ['full', 'field', 'pull', 'discover', 'scan', 'survey', 'nightly'].indexOf(rawMode) >= 0 ? rawMode : 'daily';
        const r = nightStart(mode, user.name || user.email || '');
        if (r.error === 'busy') return json(res, 409, { error: 'busy', running: r.running, started_at: r.started_at, message: 'في مسح شغال دلوقتي، استنى يخلص' });
        if (r.error) return json(res, 400, { error: r.error, note: r.note || '' });
        return json(res, 200, r);
      }
      if (p === '/api/night/readout' && method === 'GET') {
        // the readout file a run wrote, read back from the file it left beside its log; admin only, nothing changes
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        nightTable();
        const wantId = Number(url.searchParams.get('id') || 0);
        const row = wantId
          ? db.prepare('SELECT * FROM night_runs WHERE id=?').get(wantId)
          : db.prepare('SELECT * FROM night_runs WHERE mode=? ORDER BY id DESC LIMIT 1').get(String(url.searchParams.get('mode') || 'daily'));
        if (!row) return json(res, 404, { error: 'not found' });
        const base = row.log ? path.basename(row.log).replace(/\.log$/, '') : '';
        let text = '';
        try { text = fs.readFileSync(path.join(NIGHT_DIR, 'readout-' + base + '.json'), 'utf8'); } catch {}
        if (!text) return json(res, 404, { error: 'no readout file for run ' + row.id });
        return json(res, 200, { run_id: row.id, mode: row.mode, readout: JSON.parse(text) });
      }
      if (p === '/api/night/fleet-ids' && method === 'GET') {
        // read-only: the fleet list the job actually polls, one id per line
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const fp = path.join(NIGHT_DIR, 'fleet-ids.txt');
        let text = '';
        try { text = fs.readFileSync(fp, 'utf8'); } catch (e) { return json(res, 404, { error: 'no fleet list', detail: e.message }); }
        // a comment line is not a modem: skip it so the count is the real number of ids
        const ids = text.split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.startsWith('#'));
        return json(res, 200, { count: ids.length, bytes: text.length, ids });
      }
      if (p === '/api/night/run-report' && method === 'GET') {
        // read-only: what one run ended as, modems and meters, with the reasons grouped by kind
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const wantId = String(new URL(req.url, 'http://x').searchParams.get('run') || '').replace(/[^0-9]/g, '');
        let jdb = null;
        try {
          jdb = new DatabaseSync(path.join(NIGHT_DIR, 'xlabs_night_job_state.db'));
          const run = wantId
            ? jdb.prepare('SELECT id, mode, status, started_ms, ended_ms FROM runs WHERE id=?').get(Number(wantId))
            : jdb.prepare('SELECT id, mode, status, started_ms, ended_ms FROM runs ORDER BY id DESC LIMIT 1').get();
          if (!run) return json(res, 404, { error: 'no such run' });
          const gateways = jdb.prepare('SELECT result, count(*) c FROM gateway_checks WHERE run_id=? GROUP BY result ORDER BY 2 DESC').all(run.id);
          // every reason, no cap: a capped list silently dropped categories and the list stopped adding up
          const greasons = jdb.prepare("SELECT result, substr(coalesce(detail,''),1,80) AS reason, count(*) c FROM gateway_checks WHERE run_id=? GROUP BY 1,2 ORDER BY 3 DESC").all(run.id);
          const meters = jdb.prepare('SELECT result, count(*) c FROM meter_checks WHERE run_id=? GROUP BY result ORDER BY 2 DESC').all(run.id);
          // the reason is what this run's own check row recorded, the same source the run read uses, never the
          // meter's stored last error: a meter that answered could still carry an old error and be counted wrong
          const mreasons = jdb.prepare("SELECT COALESCE(NULLIF(TRIM(mc.detail),''), mc.result) AS reason, count(*) c FROM meter_checks mc WHERE mc.run_id=? GROUP BY 1 ORDER BY 2 DESC").all(run.id);
          const mtotal = jdb.prepare('SELECT count(*) c, count(DISTINCT gwid) g FROM meter_checks WHERE run_id=?').get(run.id);
          return json(res, 200, { run, gateways_by_result: gateways, gateway_reasons: greasons, meters_by_result: meters, meter_reasons: mreasons, meters_asked: mtotal.c, meter_gateways: mtotal.g });
        } catch (e) { return json(res, 500, { error: e.message }); }
        finally { try { if (jdb) jdb.close(); } catch {} }
      }
      if (p === '/api/night/gateway-history' && method === 'GET') {
        // read-only: every attempt the job ever recorded for one device, newest run first, next to the state
        // the job holds for it. Nothing is written and no table is created: a missing table is reported, not made.
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const qs = new URL(req.url, 'http://x').searchParams;
        const gw = String(qs.get('gw') || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 40).toUpperCase();
        if (!gw) return json(res, 400, { error: 'gw required', note: 'one gateway id, for example XL00002_4GR4' });
        const lim = Math.min(200, Math.max(1, Number(qs.get('limit')) || 60));
        const fp = path.join(NIGHT_DIR, 'xlabs_night_job_state.db');
        if (!fs.existsSync(fp)) return json(res, 200, { gateway: gw, known: false, attempts: 0, note: 'no job state database yet', runs: [] });
        let jdb = null;
        try {
          try { jdb = new DatabaseSync(fp, { readOnly: true }); } catch { jdb = new DatabaseSync(fp); }
          const has = (t) => !!jdb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
          if (!has('gateway_checks')) return json(res, 200, { gateway: gw, known: false, attempts: 0, note: 'no gateway_checks table yet: no run has written one', runs: [] });
          const rows = has('runs')
            ? jdb.prepare('SELECT gc.*, r.mode AS run_mode, r.status AS run_status, r.started_ms AS run_started_ms, r.ended_ms AS run_ended_ms FROM gateway_checks gc LEFT JOIN runs r ON r.id = gc.run_id WHERE gc.gwid=? ORDER BY gc.run_id DESC LIMIT ?').all(gw, lim)
            : jdb.prepare('SELECT gc.* FROM gateway_checks gc WHERE gc.gwid=? ORDER BY gc.run_id DESC LIMIT ?').all(gw, lim);
          const state = has('gateways') ? (jdb.prepare('SELECT * FROM gateways WHERE gwid=?').get(gw) || null) : null;
          const meters = has('meter_checks') ? jdb.prepare('SELECT * FROM meter_checks WHERE gwid=? ORDER BY run_id DESC, serial LIMIT ?').all(gw, lim) : [];
          const deviceMeters = has('device_meters') ? jdb.prepare('SELECT * FROM device_meters WHERE gwid=? ORDER BY serial').all(gw) : [];
          const byResult = {};
          for (const r of rows) { const k = String(r.result || 'unknown'); byResult[k] = (byResult[k] || 0) + 1; }
          return json(res, 200, { gateway: gw, known: rows.length > 0 || !!state, attempts: rows.length,
            first_run: rows.length ? rows[rows.length - 1].run_id : null, last_run: rows.length ? rows[0].run_id : null,
            by_result: byResult, state, runs: rows, meters, device_meters: deviceMeters });
        } catch (e) { return json(res, 500, { error: e.message }); }
        finally { try { if (jdb) jdb.close(); } catch {} }
      }
      if (p === '/api/night/new-modems' && method === 'GET') {
        // a report for the modems added today only: who answered, what was read, and what is still a problem
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        // the day can be asked for: ?day=YYYY-MM-DD, otherwise today
        const wantDay = String(new URL(req.url, 'http://x').searchParams.get('day') || '').replace(/[^0-9-]/g, '');
        const day = /^\d{4}-\d{2}-\d{2}$/.test(wantDay) ? wantDay : nightCairoDay();
        const fp = path.join(LEGACY_DIR, day, 'new-modems.csv');
        const ids = []; const seen = new Set(); let meterRows = 0;
        try {
          const rows = parseCsv(fs.readFileSync(fp, 'utf8'));
          const head = (rows[0] || []).map((h) => String(h).trim().toLowerCase());
          const gi = Math.max(0, head.indexOf('gateway name'));
          for (const r of rows.slice(1)) {
            const g = String(r[gi] || '').trim().toUpperCase(); if (!g) continue;
            if (!seen.has(g)) { seen.add(g); ids.push(g); }
            meterRows++;
          }
        } catch (e) {
          // a missing file for one day is not a dead end: say which days do have one
          let have = [];
          try {
            have = fs.readdirSync(LEGACY_DIR)
              .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && fs.existsSync(path.join(LEGACY_DIR, d, 'new-modems.csv')))
              .sort().reverse().slice(0, 5);
          } catch {}
          return json(res, 404, { error: 'no new-modems.csv for ' + day, days_with_file: have, detail: e.message });
        }
        const out = { day, new_modems: ids.length, meters_in_file: meterRows };
        let jdb = null;
        try {
          if (!ids.length) return json(res, 200, Object.assign(out, { note: 'the file lists no gateway' }));
          jdb = new DatabaseSync(path.join(NIGHT_DIR, 'xlabs_night_job_state.db'));
          const ph = ids.map(() => '?').join(',');
          const q = (sql, ...a) => jdb.prepare(sql).get(...a);
          // the run that actually covered these modems: a newer field run that never touched them says nothing
          const covered = jdb.prepare("SELECT r.id, r.started_ms, r.ended_ms, r.status FROM runs r WHERE r.mode='field' "
            + "AND EXISTS (SELECT 1 FROM gateway_checks g WHERE g.run_id=r.id AND g.gwid IN (" + ph + ")) "
            + "ORDER BY r.id DESC LIMIT 1").get(...ids);
          const run = covered || jdb.prepare("SELECT id, started_ms, ended_ms, status FROM runs WHERE mode='field' ORDER BY id DESC LIMIT 1").get();
          if (!run) return json(res, 200, Object.assign(out, { note: 'no field run yet' }));
          out.run = run;
          out.covered = !!covered;
          out.answered = q("SELECT count(*) c FROM gateway_checks WHERE run_id=? AND result='online' AND gwid IN (" + ph + ")", run.id, ...ids).c;
          out.no_reply = q("SELECT count(*) c FROM gateway_checks WHERE run_id=? AND result<>'online' AND gwid IN (" + ph + ")", run.id, ...ids).c;
          out.not_checked = ids.length - (out.answered + out.no_reply);
          out.meters_read = q("SELECT count(*) c FROM meter_checks WHERE run_id=? AND result='answered' AND gwid IN (" + ph + ")", run.id, ...ids).c;
          out.meters_asked = q("SELECT count(*) c FROM meter_checks WHERE run_id=? AND gwid IN (" + ph + ")", run.id, ...ids).c;
          out.problems = jdb.prepare("SELECT COALESCE(NULLIF(TRIM(m.last_err), ''), c.result) AS reason, count(*) AS meters "
            + "FROM meter_checks c LEFT JOIN meters m ON m.gwid=c.gwid AND m.serial=c.serial "
            + "WHERE c.run_id=? AND c.result<>'answered' AND c.gwid IN (" + ph + ") GROUP BY 1 ORDER BY 2 DESC").all(run.id, ...ids);
          out.sample_answered = jdb.prepare("SELECT gwid FROM gateway_checks WHERE run_id=? AND result='online' AND gwid IN (" + ph + ") ORDER BY gwid LIMIT 10").all(run.id, ...ids).map((r) => r.gwid);
          // why a new modem's meters are not read: what the file asks for next to what the modem itself lists
          const targetSerials = {};
          try {
            const rows = parseCsv(fs.readFileSync(fp, 'utf8'));
            const head = (rows[0] || []).map((h) => String(h).trim().toLowerCase());
            const gi = Math.max(0, head.indexOf('gateway name')); const si = head.indexOf('meter id');
            for (const r of rows.slice(1)) {
              const g = String(r[gi] || '').trim().toUpperCase(); const se = si >= 0 ? String(r[si] || '').trim() : '';
              if (g && se) { (targetSerials[g] = targetSerials[g] || []).push(se); }
            }
          } catch {}
          out.diag = out.sample_answered.slice(0, 5).map((g) => ({
            gwid: g,
            file_serials: (targetSerials[g] || []).slice(0, 4),
            device_serials: jdb.prepare("SELECT serial FROM device_meters WHERE gwid=? ORDER BY serial LIMIT 4").all(g).map((r) => r.serial),
            device_rows: jdb.prepare("SELECT count(*) c FROM device_meters WHERE gwid=?").get(g).c,
            meter_states: jdb.prepare("SELECT serial, model, state FROM meters WHERE gwid=? LIMIT 4").all(g)
          }));
        } catch (e) { out.error = e.message; }
        finally { try { if (jdb) jdb.close(); } catch {} }
        return json(res, 200, out);
      }
      if (p === '/api/night/summary' && method === 'GET') {
        // read-only tally of one run: what each modem and meter ended as, reasons grouped
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const runId = String(new URL(req.url, 'http://x').searchParams.get('run') || '').replace(/[^0-9]/g, '');
        return json(res, 200, await new Promise((resolve) => {
          const child = require('child_process').spawn('python3', ['xlabs_night_job.py', 'summary'], { cwd: NIGHT_DIR, env: Object.assign({}, process.env, { SUMMARY_RUN: runId }) });
          let out = '';
          const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 30_000);
          child.stdout.on('data', (x) => { out += x.toString(); });
          child.stderr.on('data', (x) => { out += x.toString(); });
          child.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, raw: out.slice(0, 4000) }); });
        }));
      }
      if (p === '/api/broker-read' && method === 'POST') {
        // a measured read of a slice of the fleet, run live on the server where the broker credentials are:
        // the runner prints every step and this hands its output back verbatim
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 5000);
        const limit = Math.max(0, Math.min(2000, Number(b.limit == null ? 6 : b.limit) || 0));
        const workers = Math.max(1, Math.min(500, Number(b.workers) || 6));
        const attempts = Math.max(1, Math.min(5, Number(b.attempts) || 3));
        const only = String(b.only || '').replace(/[^A-Za-z0-9_,\-]/g, '').slice(0, 3000);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const reportPath = path.join(NIGHT_DIR, 'broker-read-' + stamp + '.json');
        const jobArgs = ['broker_read.py', '--limit', String(limit), '--workers', String(workers),
          '--attempts', String(attempts), '--report', reportPath];
        if (only) jobArgs.push('--only', only);
        if (b.plan) jobArgs.push('--plan');
        return json(res, 200, await new Promise((resolve) => {
          const child = require('child_process').spawn('python3', jobArgs, { cwd: NIGHT_DIR, env: Object.assign({}, process.env) });
          let out = '';
          const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 900_000);
          child.stdout.on('data', (x) => { out += x.toString(); });
          child.stderr.on('data', (x) => { out += x.toString(); });
          child.on('close', (code) => {
            clearTimeout(t);
            let report = null;
            try { report = JSON.parse(fs.readFileSync(reportPath, 'utf8')); } catch {}
            resolve({ ok: code === 0, code, out: out, report: report, report_path: reportPath });
          });
        }));
      }
      // the whole pipeline in one run: wait for anything running, take the chat's modems, scan the range, read
      // every modem, leave one state file. Read-only on the devices: info, read, and read/config with an empty
      // meter list, nothing else. Admin only.
      if (p === '/api/night/pipeline' && method === 'POST') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        let live = null;
        try {
          const jdb = new DatabaseSync(path.join(NIGHT_DIR, 'xlabs_night_job_state.db'), { readOnly: true });
          live = jdb.prepare("SELECT id, mode FROM runs WHERE status='running' ORDER BY id DESC LIMIT 1").get();
          jdb.close();
        } catch {}
        if (live) return json(res, 409, { error: 'a run is live: the pipeline waits for it to finish', run: live.id, mode: live.mode });
        const b = await readBody(req, 5000);
        const workers = Math.max(1, Math.min(500, Number(b.workers) || 40));
        const from = Math.max(1, Math.min(20000, Number(b.scan_from) || 1));
        const to = Math.max(from, Math.min(20000, Number(b.scan_to) || 2000));
        const outDir = path.join(NIGHT_DIR, 'out');
        const inbox = path.join(NIGHT_DIR, 'chat-inbox');
        const jobArgs = ['pipeline.py', '--fleet', path.join(NIGHT_DIR, 'fleet-ids.txt'),
          '--config', path.join(NIGHT_DIR, 'xlabs_night_job_config.json'), '--out-dir', outDir,
          '--lock', path.join(outDir, 'pipeline.lock'), '--workers', String(workers),
          '--scan-workers', String(workers), '--scan-from', String(from), '--scan-to', String(to)];
        if (b.scan !== false) jobArgs.push('--scan');
        if (fs.existsSync(inbox)) jobArgs.push('--inbox', inbox);
        if (b.apply_fleet === true) jobArgs.push('--apply-fleet');
        if (b.plan) jobArgs.push('--plan');
        return json(res, 200, await new Promise((resolve) => {
          const child = require('child_process').spawn('python3', jobArgs, { cwd: NIGHT_DIR, env: Object.assign({}, process.env) });
          let out = '';
          const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 3_600_000);
          child.stdout.on('data', (x) => { out += x.toString(); });
          child.stderr.on('data', (x) => { out += x.toString(); });
          child.on('close', (code) => {
            clearTimeout(t);
            let state = null; let statePath = null;
            try {
              const files = fs.readdirSync(outDir).filter((f) => /^fleet-state-.*\.json$/.test(f)).sort();
              if (files.length) { statePath = path.join(outDir, files[files.length - 1]); state = JSON.parse(fs.readFileSync(statePath, 'utf8')); }
            } catch {}
            try { audit(user.email || 'admin', 'pipeline', 'nightjob', 'fleet', null, { code: code, modems: state && state.modems_asked }); } catch {}
            resolve({ ok: code === 0, code, out: out.split('\n').filter(Boolean).slice(-60), state: statePath,
              counts: (state && state.counts) || null, scan: (state && state.scan) || null,
              no_meters_export: (state && state.no_meters_export) || null });
          });
        }));
      }
      // the chat's modems, the moment they reach us: the text lands in the chat inbox and the fleet list takes
      // the ids out of it at once. This adds a modem to our own list, never a write to a device. Admin only.
      if (p === '/api/night/fleet-ingest' && method === 'POST') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 200000);
        const text = String(b.text || (Array.isArray(b.ids) ? b.ids.join('\n') : '')).trim();
        if (!text) return json(res, 400, { error: 'need text (the chat message) or ids[]' });
        const inbox = path.join(NIGHT_DIR, 'chat-inbox'); fs.mkdirSync(inbox, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const fp = path.join(inbox, 'chat-' + stamp + '.txt');
        fs.writeFileSync(fp + '.part', text + '\n'); fs.renameSync(fp + '.part', fp);
        return json(res, 200, await new Promise((resolve) => {
          const child = require('child_process').spawn('python3', ['fleet_sync.py', '--fleet',
            path.join(NIGHT_DIR, 'fleet-ids.txt'), '--inbox', fp, '--apply', '--json'],
            { cwd: NIGHT_DIR, env: Object.assign({}, process.env) });
          let out = '';
          const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 60_000);
          child.stdout.on('data', (x) => { out += x.toString(); });
          child.stderr.on('data', (x) => { out += x.toString(); });
          child.on('close', (code) => {
            clearTimeout(t);
            let r = null; try { r = JSON.parse(out.slice(out.indexOf('{'))); } catch {}
            if (r) { try { audit(user.email || 'admin', 'fleet-ingest', 'nightjob', 'fleet-ids.txt', { count: r.before }, { count: r.after, added: r.added }); } catch {} }
            resolve({ ok: code === 0, code, file: fp, before: (r && r.before) || null, after: (r && r.after) || null,
              added: (r && r.added) || [], skipped: (r && r.skipped) || 0,
              out: r ? null : out.split('\n').filter(Boolean).slice(-20) });
          });
        }));
      }
      if (p === '/api/night/probe' && method === 'POST') {
        // one gateway, one meter-list read, with the device's own reply printed back
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 5000);
        const gw = String(b.gateway || '').replace(/[^A-Za-z0-9_\-]/g, '').slice(0, 40);
        if (!gw) return json(res, 400, { error: 'gateway required' });
        return json(res, 200, await new Promise((resolve) => {
          const child = require('child_process').spawn('python3', ['xlabs_night_job.py', 'probe', '--only-gateways', gw], { cwd: NIGHT_DIR, env: Object.assign({}, process.env, { PROBE_SERIAL: String(b.serial || '').replace(/[^0-9]/g, '').slice(0, 12), PROBE_MT: String(b.mt || '').replace(/[^A-Za-z0-9\-]/g, '').slice(0, 24) }) });
          let out = '';
          const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 100_000);
          child.stdout.on('data', (x) => { out += x.toString(); });
          child.stderr.on('data', (x) => { out += x.toString(); });
          child.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, code, gateway: gw, out: out.split('\n').filter(Boolean).slice(-25) }); });
        }));
      }
      if (p === '/api/night/fleet-from-scan' && method === 'POST') {
        // the fleet is what the broker answered: take the scan result, add today's new modems, write both the
        // list the runs read and the fleet-sheet record of it
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const dir = path.join(NIGHT_DIR, 'fleet'); fs.mkdirSync(dir, { recursive: true });
        const scanFile = path.join(NIGHT_DIR, 'fleet-scanned.txt');
        let scanned = [];
        try { scanned = fs.readFileSync(scanFile, 'utf8').split('\n').map((x) => x.trim().toUpperCase()).filter(Boolean); } catch {}
        if (!scanned.length) return json(res, 409, { error: 'no scan result yet', file: scanFile });
        const day = nightCairoDay(); const news = [];
        try {
          const rows = parseCsv(fs.readFileSync(path.join(LEGACY_DIR, day, 'new-modems.csv'), 'utf8'));
          const head = (rows[0] || []).map((h) => String(h).trim().toLowerCase());
          const gi = Math.max(0, head.indexOf('gateway name'));
          for (const r of rows.slice(1)) { const g = String(r[gi] || '').trim().toUpperCase(); if (g) news.push(g); }
        } catch {}
        const set = new Set([...scanned, ...news]);
        const ids = [...set].sort((a, b) => (Number((a.split('_')[0].replace(/[^0-9]/g, '') || 0)) - Number((b.split('_')[0].replace(/[^0-9]/g, '') || 0))) || a.localeCompare(b));
        const listPath = path.join(NIGHT_DIR, 'fleet-ids.txt');
        const body = '# xLabs fleet ids: what the broker answered, plus the modems added on ' + day + '.\n' + ids.join('\n') + '\n';
        fs.writeFileSync(listPath + '.part', body); fs.renameSync(listPath + '.part', listPath);
        const sheetPath = path.join(dir, 'fleet-sheet.csv');
        fs.writeFileSync(sheetPath + '.part', 'Gateway Name\n' + ids.join('\n') + '\n'); fs.renameSync(sheetPath + '.part', sheetPath);
        return json(res, 200, { ok: true, scanned: scanned.length, new_modems: new Set(news).size, added_by_new: ids.length - new Set(scanned).size,
          ids: ids.length, list: listPath, sheet: sheetPath });
      }
      // add modem ids to the fleet as a union: append only, never drop or reorder, with a full backup and a record
      // that names it, so the change can be put back. Admin only. POST {ids:[...]} of bare numbers or XLxxxxx_4GR4.
      if (p === '/api/night/fleet-add' && method === 'POST') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const body = await readBody(req); const raw = Array.isArray(body) ? body : (body && Array.isArray(body.ids) ? body.ids : null);
        if (!raw || !raw.length) return json(res, 400, { error: 'need ids[]' });
        const norm = (v) => { const s = String(v == null ? '' : v).trim(); if (/^XL\d{5}_4GR4$/i.test(s)) return s.toUpperCase(); if (/^\d{1,5}$/.test(s)) return 'XL' + String(Number(s)).padStart(5, '0') + '_4GR4'; return ''; };
        const want = []; const bad = [];
        for (const v of raw) { const id = norm(v); if (!id) { bad.push(String(v)); continue; } if (!want.includes(id)) want.push(id); }
        if (bad.length) return json(res, 400, { error: 'not an id', bad: bad.slice(0, 20) });
        const fp = path.join(NIGHT_DIR, 'fleet-ids.txt');
        let text = ''; try { text = fs.readFileSync(fp, 'utf8'); } catch (e) { return json(res, 404, { error: 'no fleet list yet', detail: e.message }); }
        const count = (t) => t.split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#')).length;
        const have = new Set(text.split('\n').map((x) => x.trim().toUpperCase()).filter((x) => x && !x.startsWith('#')));
        const addIds = want.filter((id) => !have.has(id)); const skip = want.filter((id) => have.has(id));
        if (!addIds.length) return json(res, 200, { ok: true, before: count(text), added: 0, skipped: skip.length, after: count(text), backup: null, record: null, added_ids: [] });
        const stamp = new Date().toISOString().replace(/:/g, '-').replace(/\..*$/, '');
        const dir = path.join(NIGHT_DIR, 'fleet'); fs.mkdirSync(dir, { recursive: true });
        const bak = path.join(dir, 'fleet-ids.before-add-' + stamp + '.txt');
        fs.writeFileSync(bak + '.part', text); fs.renameSync(bak + '.part', bak);
        const next = (text && !text.endsWith('\n') ? text + '\n' : text) + addIds.join('\n') + '\n';
        fs.writeFileSync(fp + '.part', next); fs.renameSync(fp + '.part', fp);
        const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
        const rec = { at: new Date().toISOString(), by: user.email || user.name || 'admin', before: count(text), after: count(next),
          added: addIds, skipped: skip, before_sha256: sha(text), after_sha256: sha(next), backup: bak };
        const recPath = path.join(dir, 'fleet-add-' + stamp + '.json');
        fs.writeFileSync(recPath + '.part', JSON.stringify(rec, null, 1) + '\n'); fs.renameSync(recPath + '.part', recPath);
        audit(user.email || 'admin', 'fleet-add', 'nightjob', 'fleet-ids.txt', { count: rec.before }, { count: rec.after, added: addIds.length });
        return json(res, 200, { ok: true, before: rec.before, added: addIds.length, skipped: skip.length, after: rec.after, backup: bak, record: recPath, added_ids: addIds });
      }
      // put the fleet list back from a backup fleet-add made (or from the record that names it). The file being replaced
      // is backed up first, so the revert is itself reversible. Admin only. POST {backup:"<file name>"} or {record:"..."}.
      if (p === '/api/night/fleet-revert' && method === 'POST') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const body = await readBody(req); const want = path.basename(String((body && (body.backup || body.record)) || '').trim());
        if (!want) return json(res, 400, { error: 'need backup (the file name fleet-add returned)' });
        const dir = path.join(NIGHT_DIR, 'fleet'); let src = path.join(dir, want);
        if (/^fleet-add-[\w.-]+\.json$/.test(want)) { try { const j = JSON.parse(fs.readFileSync(src, 'utf8')); if (j && j.backup) src = j.backup; } catch { return json(res, 400, { error: 'cannot read that record' }); } }
        else if (!/^fleet-ids\.before-add-[\w.-]+\.txt$/.test(want)) return json(res, 400, { error: 'unknown backup name' });
        if (!fs.existsSync(src)) return json(res, 404, { error: 'backup not found', backup: src });
        const count = (t) => t.split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#')).length;
        const fp = path.join(NIGHT_DIR, 'fleet-ids.txt');
        const cur = fs.readFileSync(fp, 'utf8');
        const stamp = new Date().toISOString().replace(/:/g, '-').replace(/\..*$/, '');
        const bak = path.join(dir, 'fleet-ids.before-revert-' + stamp + '.txt');
        fs.writeFileSync(bak + '.part', cur); fs.renameSync(bak + '.part', bak);
        const back = fs.readFileSync(src, 'utf8');
        fs.writeFileSync(fp + '.part', back); fs.renameSync(fp + '.part', fp);
        audit(user.email || 'admin', 'fleet-revert', 'nightjob', 'fleet-ids.txt', { count: count(cur) }, { count: count(back), from: src });
        return json(res, 200, { ok: true, restored_from: src, before: count(cur), after: count(back), backup_of_previous: bak });
      }
      if (p === '/api/night/fleet-sheet' && method === 'GET') {
        // the file the fleet list is built from, kept apart from anything the daily upload writes
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const fp = [path.join(NIGHT_DIR, 'fleet', 'fleet-sheet.xlsx'), path.join(NIGHT_DIR, 'fleet', 'fleet-sheet.csv')].find((x) => fs.existsSync(x)) || path.join(NIGHT_DIR, 'fleet', 'fleet-sheet.xlsx');
        try {
          const st = fs.statSync(fp);
          const sha = crypto.createHash('sha256').update(fs.readFileSync(fp)).digest('hex');
          return json(res, 200, { exists: true, path: fp, bytes: st.size, mtime: st.mtime.toISOString(), sha256: sha });
        } catch { return json(res, 200, { exists: false, path: fp }); }
      }
      if (p === '/api/night/fleet-sheet' && method === 'POST') {
        // set the fleet source from a day's stored sheet, once, by hand: the daily upload can never reach this file
        if (!ingestAuthorized(req)) return json(res, 401, { error: 'unauthorized' });
        const day = legacyDay(url.searchParams.get('day')) || legacyLatest();
        const key = String(url.searchParams.get('file') || 'workbook_all');
        const name = LEGACY_FILES[key];
        if (!day || !name) return json(res, 400, { error: 'bad day or file' });
        const src = path.join(legacyDir(day), name);
        if (!fs.existsSync(src)) return json(res, 404, { error: 'no ' + name + ' for ' + day });
        const dir = path.join(NIGHT_DIR, 'fleet'); fs.mkdirSync(dir, { recursive: true });
        const dest = path.join(dir, 'fleet-sheet.xlsx');
        const buf = fs.readFileSync(src);
        fs.writeFileSync(dest + '.part', buf); fs.renameSync(dest + '.part', dest);
        return json(res, 200, { ok: true, from: src, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16) });
      }
      if (p === '/api/night/fleet' && method === 'GET') {
        // the id list the runs work from, read back as it stands on disk
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const fp = path.join(NIGHT_DIR, 'fleet-ids.txt');
        let ids = [];
        try { ids = fs.readFileSync(fp, 'utf8').split('\n').map((x) => x.trim()).filter((x) => x && !x.startsWith('#')); } catch {}
        const num = (g) => Number((String(g).split('_')[0].replace(/[^0-9]/g, '') || '0')) || 0;
        const above = ids.filter((g) => num(g) > 1450);
        let mtime = null; try { mtime = fs.statSync(fp).mtime.toISOString(); } catch {}
        // the ids the broker answered in the last scan, set against this list
        let scanned = [];
        try { scanned = fs.readFileSync(path.join(NIGHT_DIR, 'fleet-scanned.txt'), 'utf8').split('\n').map((x) => x.trim()).filter(Boolean); } catch {}
        const inList = new Set(ids); const seenSet = new Set(scanned);
        const brokerOnly = scanned.filter((g) => !inList.has(g));
        const listOnly = ids.filter((g) => !seenSet.has(g));
        return json(res, 200, { count: ids.length, above_1450: above.length, first: ids.slice(0, 2), last: ids.slice(-3), mtime,
          scanned: scanned.length, broker_only: brokerOnly.length, broker_only_sample: brokerOnly.slice(0, 40),
          in_list_not_scanned: listOnly.length });
      }
      if (p === '/api/night/scan' && method === 'GET') {
        // how far the id scan got and how many ids answered so far
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        let progress = null;
        try { progress = JSON.parse(fs.readFileSync(path.join(NIGHT_DIR, 'scan-progress.json'), 'utf8')); } catch {}
        return json(res, 200, { run: nightLastRun('scan'), progress });
      }
      if (p === '/api/night/broker-seen' && method === 'GET') {
        // which gateways the broker itself showed us, next to the fleet list we work from
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        let seen = null;
        try { seen = JSON.parse(fs.readFileSync(path.join(NIGHT_DIR, 'broker-seen.json'), 'utf8')); } catch {}
        return json(res, 200, { run: nightLastRun('discover'), seen });
      }
      if (p === '/api/night/pull' && method === 'GET') {
        // what the device pull has read so far: the live progress file plus the last pull run
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        let progress = null;
        try { progress = JSON.parse(fs.readFileSync(path.join(NIGHT_DIR, 'pull-progress.json'), 'utf8')); } catch {}
        return json(res, 200, { run: nightLastRun('pull'), progress });
      }
      if (p === '/api/night/excluded.xlsx' && method === 'GET') {
        // the meters the modems do not list, by what has to happen to them: admin only, read straight off the volume
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const f = path.join(NIGHT_DIR, 'field-excluded.xlsx');
        if (!fs.existsSync(f)) return json(res, 404, { error: 'no excluded list yet' });
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="meters-excluded.xlsx"' });
        return fs.createReadStream(f).pipe(res);
      }
      if (p === '/api/night/excluded' && method === 'GET') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        try { return json(res, 200, JSON.parse(fs.readFileSync(path.join(NIGHT_DIR, 'field-excluded.json'), 'utf8'))); } catch { return json(res, 404, { error: 'no excluded list yet' }); }
      }
      if (p === '/api/night/log' && method === 'GET') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const l = nightLastRun(String(url.searchParams.get('mode') || 'daily'));
        let tail = '';
        try { tail = l && l.log ? fs.readFileSync(l.log, 'utf8').split('\n').slice(-40).join('\n') : ''; } catch {}
        return json(res, 200, { run: l, tail });
      }
      if (p === '/api/legacy/range' && method === 'GET') {
        const day = legacyDay(url.searchParams.get('date'));
        const scope = legacyScope(url.searchParams, day);
        if (!scope) return json(res, 400, { error: 'اختار الفترة صح (من - إلى)' });
        if (!scope.days.length) return json(res, 404, { error: 'مفيش ملفات في الفترة دي' });
        return legacySendWorkbook(res, scope, day);
      }
      if (p === '/api/legacy/download' && method === 'GET') {
        const key = String(url.searchParams.get('file') || 'workbook'); const f = LEGACY_FILES[key]; if (!f) return json(res, 400, { error: 'unknown file' });
        const day = legacyDay(url.searchParams.get('date')) || legacyLatest() || '';
        const fp = path.join(legacyDir(day), f); if (!day || !fs.existsSync(fp)) return json(res, 404, { error: 'مفيش ملف لليوم ده' });
        const allMode = String(url.searchParams.get('all') || '') === '1';
        const wantX = String(url.searchParams.get('format') || '') === 'xlsx';
        const sendSheet = (csv, base) => {
          if (!wantX) { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + base + '.csv"', 'Cache-Control': 'no-store' }); return res.end(csv); }
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="' + base + '.xlsx"', 'Cache-Control': 'no-store' });
          const TITLES = { workbook: 'Full modems workbook', workbook_all: 'Full modems workbook', modified: 'Modified Modems', new: 'New Modems', meter: 'Meter Details', meter_all: 'Meter Details', customer: 'Customer Publish', customer_all: 'Customer Publish', api_pending: 'Create Meter Request' };
          return res.end(csvXlsxBuffer(csv, String(TITLES[key] || key).slice(0, 31)));
        };
        const rfrom = legacyDay(url.searchParams.get('from')); const rto = legacyDay(url.searchParams.get('to')) || rfrom;
        if ((allMode || (rfrom && rto && rfrom <= rto)) && key !== 'workbook') {
          const scope = allMode ? { all: true, days: legacyDays(), from: LEGACY_ALL_FROM, to: LEGACY_ALL_TO } : { all: false, days: legacyPeriodDays(rfrom, rto, day), from: rfrom, to: rto };
          const plan = legacySheetPlan(key, scope, day);
          const csv = plan.days.length ? legacySheetCsv(plan.days, plan.key, plan.from, plan.to) : null; if (!csv) return json(res, 404, { error: 'مفيش ملف في الفترة دي' });
          const nm2 = 'legacy-modems-' + key + '-' + (allMode ? 'all-' + (day || legacyLatest()) : rfrom + '-' + rto).replace(/-/g, '');
          return sendSheet(csv, nm2);
        }
        const stamp = day.replace(/-/g, ''); const ext = path.extname(f);
        const name = 'legacy-modems-' + (key === 'workbook' ? 'all' : key) + '-' + stamp;
        if (ext === '.xlsx') { res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="' + name + '.xlsx"', 'Cache-Control': 'no-store' }); return res.end(fs.readFileSync(fp)); }
        return sendSheet(fs.readFileSync(fp, 'utf8'), name);
      }
      if (p === '/api/legacy-rebuild' && method === 'POST') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const ex = db.prepare("SELECT id FROM legacy_requests WHERE status='pending' LIMIT 1").get(); if (ex) return json(res, 200, { ok: true, id: ex.id, already: true });
        const id = Number(db.prepare('INSERT INTO legacy_requests(by_user) VALUES(?)').run(user.email).lastInsertRowid);
        audit(user.email, 'legacy-rebuild', 'legacy', String(id), null, null); return json(res, 200, { ok: true, id });
      }
      if (p === '/api/me') return json(res, 200, { user: { id: user.id, lang: user.lang === 'en' ? 'en' : 'ar', perms: String(user.perms || '').split(',').filter(Boolean), projects: hasProjects(user) ? 1 : 0, email: user.email, name: user.name, role: user.role, mustChange: !user.pw_set, photo: user.photo || '' } });
      if (p === '/api/me/photo' && method === 'POST') {
        const b = await readBody(req, 400_000); const d = String(b.data || '');
        if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(d) || d.length > 150_000) return json(res, 400, { error: 'الصورة لازم تكون JPG/PNG/WebP وأقل من 100 كيلو' });
        db.prepare('UPDATE users SET photo=? WHERE id=?').run(d, user.id); return json(res, 200, { ok: true, photo: d });
      }
      if (p === '/api/me/photo' && method === 'DELETE') { db.prepare('UPDATE users SET photo=NULL WHERE id=?').run(user.id); return json(res, 200, { ok: true }); }
      if (p === '/api/change-password' && method === 'POST') {
        const b = await readBody(req); const np = normDigits(String(b.password || '')).trim();
        if (np.length < 8) return json(res, 400, { error: 'الباسورد 8 حروف على الأقل' });
        if (pwMatches(np, BOOT_HASH) || pwMatches(np, user.pass0 ?? '')) return json(res, 400, { error: 'اختار باسورد جديد مختلف' });
        db.prepare('UPDATE users SET pass=?, pw_set=1 WHERE id=?').run(hashPass(np), user.id);
        return json(res, 200, { ok: true });
      }
      if (!user.pw_set) return json(res, 403, { error: 'لازم تغيّر الباسورد الأول', mustChange: true });
      if (p === '/api/dashboard' && method === 'GET') {
        const reports = allReports().map(adjustRep); const dates = reports.map((r) => r.date); const date = url.searchParams.get('date') || dates[dates.length - 1];
        const di = dates.indexOf(date); const prevDate = di > 0 ? dates[di - 1] : null;
        const charts = db.prepare('SELECT * FROM charts ORDER BY position,id').all().map((r) => {
          const o = resolveChart(r, reports, date);
          if (prevDate && o.config.source === 'totals') { o.prevValue = resolveChart(r, reports, prevDate).value; o.prevDate = prevDate; }
          return o;
        });
        const rep = reports.find((r) => r.date === date);
        // trend: the 3 problem types with the most shipments across all stored days
        const tot = new Map();
        for (const r of reports) for (const t of (r.types || [])) { const k = t.raw || t.key; if (k === 'N-A') continue; const e = tot.get(k) || { key: k, label: t.label, sum: 0 }; e.sum += t.shipments || 0; tot.set(k, e); }
        const top = [...tot.values()].sort((a, b) => b.sum - a.sum).slice(0, 3);
        const trend = { dates, series: top.map((e) => ({ key: e.key, label: e.label, values: reports.map((r) => { const t = (r.types || []).find((x) => (x.raw || x.key) === e.key); return t ? t.shipments || 0 : 0; }) })) };
        return json(res, 200, { date, dates, charts, types: rep ? rep.types : [], trend });
      }
      if (p === '/api/proj-reasons' && method === 'GET') { const o = {}; for (const k of [...Object.keys(ELEC_REASONS), 'water']) o[k] = reasonsFor(k); return json(res, 200, { reasons: o }); }
      if (p === '/api/proj-building' && method === 'GET') { // read-only: meters/shipments of one building in a project's latest pull
        const pr = String(url.searchParams.get('project') || ''); let b = String(url.searchParams.get('b') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, ''); if (!ELEC_REASONS[pr] || !b) return json(res, 400, { error: 'اكتب رقم المبنى' });
        const d = (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=?').get(pr) || {}).d; if (!d) return json(res, 404, { error: 'مفيش بيانات للمشروع ده' });
        const mnum = b.match(/^(?:GCB)?(\d{1,4})$/); const codes = mnum ? [...new Set(['GCB' + String(+mnum[1]).padStart(3, '0'), 'GCB' + String(+mnum[1])])] : [b]; if (mnum) b = codes[0];
        const rows = db.prepare('SELECT id, serial, unit, amount FROM proj_rows WHERE project=? AND day=? AND (' + codes.map(() => 'instr(unit,?)>0').join(' OR ') + ') ORDER BY serial, id').all(pr, d, ...codes.map((c) => '-' + c + '-'));
        if (!rows.length) return json(res, 404, { error: 'مفيش شحنات للمبنى ' + b + ' في آخر سحب' });
        const stM = new Map(projMeterLists(pr, url.searchParams.get('date')).meters.map((m) => [String(m.serial), m])); const mm = new Map(); for (const x of rows) { const e = mm.get(x.serial) || { serial: x.serial || '', unit: x.unit || '', shipments: 0 }; e.shipments++; mm.set(x.serial, e); }
        for (const e of mm.values()) { const m = stM.get(String(e.serial)); e.group = m ? m.group : 'progress'; e.reason = m ? (m.group === 'success' ? (m.solved_reason || '') : m.group === 'field' ? (m.reason || '') : '') : ''; }
        return json(res, 200, { project: pr, day: d, building: b, meters: [...mm.values()], shipments: rows.length });
      }
      if (p === '/api/proj-meter' && method === 'GET') { // lookup: a meter's charges in the project's latest pull + its current state
        const pr = String(url.searchParams.get('project') || ''); const typed = normDigits(String(url.searchParams.get('serial') || '')).trim(); const hits = ELEC_REASONS[pr] ? serialResolve(pr, typed) : []; const sr = hits[0] || typed; if (!ELEC_REASONS[pr] || !typed) return json(res, 400, { error: 'اختار المشروع ورقم العداد' });
        const d = (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=?').get(pr) || {}).d; const ssm = new Map(db.prepare('SELECT id, state, reason FROM proj_ship_status WHERE project=? AND serial=?').all(pr, sr).map((x) => [x.id, x])); const ships = (d ? db.prepare('SELECT id, unit, amount, tx FROM proj_rows WHERE project=? AND day=? AND serial=? ORDER BY tx DESC').all(pr, d, sr) : []).map((x) => ({ ...x, st: ssm.get(x.id) || null }));
        const st = db.prepare('SELECT reason, reason_raw, resolved, solved_reason, by_user, updated, solved_at FROM proj_problems WHERE project=? AND serial=?').get(pr, sr) || null; return json(res, 200, { project: pr, serial: sr, day: d, shipments: ships, state: st });
      }
      if (p === '/api/proj-meter' && method === 'POST') {
        const b = await readBody(req); const pr = String(b.project || ''); const bTyped = normDigits(String(b.serial || '')).trim(); const sr = (ELEC_REASONS[pr] ? (serialResolve(pr, bTyped)[0] || bTyped) : bTyped); const state = String(b.state || ''); const reason = String(b.reason || '').trim();
        if (!ELEC_REASONS[pr] || !sr) return json(res, 400, { error: 'اختار المشروع ورقم العداد' }); if (!['problem', 'solved'].includes(state)) return json(res, 400, { error: 'اختار الحالة: لم يُحل أو تم الحل' });
        if (!reasonsFor(pr)[state].some((x) => x.label === reason)) return json(res, 400, { error: 'اختار السبب' });
        const d = (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=?').get(pr) || {}).d; if (!d || !db.prepare("SELECT 1 FROM proj_rows WHERE project=? AND day=? AND serial=?").get(pr, d, sr)) return json(res, 404, { error: 'العداد ده مش في آخر سحب للمشروع' });
        const cur = db.prepare('SELECT reason, resolved, solved_reason FROM proj_problems WHERE project=? AND serial=?').get(pr, sr) || null; const old = cur ? { state: cur.resolved ? 'solved' : 'problem', reason: cur.resolved ? cur.solved_reason : cur.reason } : null;
        if (state === 'problem') db.prepare("INSERT INTO proj_problems(project,serial,reason,resolved,by_user,updated,solved_reason,solved_at) VALUES(?,?,?,0,?,CURRENT_TIMESTAMP,NULL,NULL) ON CONFLICT(project,serial) DO UPDATE SET reason=excluded.reason, resolved=0, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP, solved_reason=NULL, solved_at=NULL").run(pr, sr, reason, user.email);
        else db.prepare("INSERT INTO proj_problems(project,serial,reason,resolved,by_user,updated,solved_reason,solved_at) VALUES(?,?,?,1,?,CURRENT_TIMESTAMP,?,CURRENT_TIMESTAMP) ON CONFLICT(project,serial) DO UPDATE SET resolved=1, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP, solved_reason=excluded.solved_reason, solved_at=CURRENT_TIMESTAMP").run(pr, sr, cur ? cur.reason : '', user.email, reason);
        { const up2 = db.prepare("INSERT INTO proj_ship_status(project,id,serial,state,reason,by_user,updated) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(project,id) DO UPDATE SET state=excluded.state, reason=excluded.reason, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP"); // same as water's meter-set: the meter's state + reason apply to all its shipments
          for (const x of db.prepare('SELECT id FROM proj_rows WHERE project=? AND day=? AND serial=?').all(pr, d, sr)) up2.run(pr, x.id, sr, state, reason, user.email); }
        audit(user.email, 'proj-meter-' + state, 'proj-meter', pr + ':' + sr, old, { state, reason }); return json(res, 200, { ok: true, totals: projTotals(pr).totals });
      }
      if (p === '/api/proj-shipment' && method === 'POST') { // status on ONE shipment; the meter's state is derived from its shipments
        const b = await readBody(req); const pr = String(b.project || ''); const bTyped = normDigits(String(b.serial || '')).trim(); const sr = (ELEC_REASONS[pr] ? (serialResolve(pr, bTyped)[0] || bTyped) : bTyped); const sid = String(b.id || '').trim(); const state = String(b.state || ''); const reason = String(b.reason || '').trim();
        if (!ELEC_REASONS[pr] || !sr || !sid) return json(res, 400, { error: 'اختار الشحنة' }); if (!['problem', 'solved'].includes(state)) return json(res, 400, { error: 'اختار الحالة: لم يُحل أو تم الحل' });
        if (reason && !reasonsFor(pr)[state].some((x) => x.label === reason)) return json(res, 400, { error: 'اختار السبب' }); // a shipment has a state only; the reason lives on the meter
        const d = (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=?').get(pr) || {}).d; const ships = d ? db.prepare('SELECT id FROM proj_rows WHERE project=? AND day=? AND serial=?').all(pr, d, sr).map((x) => x.id) : [];
        if (!ships.includes(sid)) return json(res, 404, { error: 'الشحنة دي مش في آخر سحب للعداد ده' });
        const cur = db.prepare('SELECT reason, resolved, solved_reason FROM proj_problems WHERE project=? AND serial=?').get(pr, sr) || null; const oldS = db.prepare('SELECT state, reason FROM proj_ship_status WHERE project=? AND id=?').get(pr, sid) || null;
        const up = db.prepare("INSERT INTO proj_ship_status(project,id,serial,state,reason,by_user,updated) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(project,id) DO UPDATE SET state=excluded.state, reason=excluded.reason, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP");
        db.exec('BEGIN'); try {
          if (cur) for (const x of ships) if (x !== sid && !db.prepare('SELECT 1 FROM proj_ship_status WHERE project=? AND id=?').get(pr, x)) up.run(pr, x, sr, cur.resolved ? 'solved' : 'problem', cur.resolved ? cur.solved_reason : cur.reason, 'legacy-meter');
          up.run(pr, sid, sr, state, reason, user.email);
          const st = new Map(db.prepare('SELECT id, state, reason, updated FROM proj_ship_status WHERE project=? AND serial=?').all(pr, sr).map((x) => [x.id, x]));
          const prob = ships.map((x) => st.get(x)).filter((x) => x && x.state === 'problem').sort((a, b2) => String(b2.updated).localeCompare(String(a.updated)))[0];
          const allSolved = ships.every((x) => st.get(x) && st.get(x).state === 'solved');
          if (prob) db.prepare("INSERT INTO proj_problems(project,serial,reason,resolved,by_user,updated,solved_reason,solved_at) VALUES(?,?,?,0,?,CURRENT_TIMESTAMP,NULL,NULL) ON CONFLICT(project,serial) DO UPDATE SET reason=excluded.reason, resolved=0, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP, solved_reason=NULL, solved_at=NULL").run(pr, sr, (cur && cur.reason) || prob.reason || '', user.email);
          else if (allSolved) { const last = ships.map((x) => st.get(x)).sort((a, b2) => String(b2.updated).localeCompare(String(a.updated)))[0]; db.prepare("INSERT INTO proj_problems(project,serial,reason,resolved,by_user,updated,solved_reason,solved_at) VALUES(?,?,?,1,?,CURRENT_TIMESTAMP,?,CURRENT_TIMESTAMP) ON CONFLICT(project,serial) DO UPDATE SET resolved=1, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP, solved_reason=excluded.solved_reason, solved_at=CURRENT_TIMESTAMP").run(pr, sr, cur ? cur.reason : '', user.email, last.reason || (cur && cur.solved_reason) || ''); }
          else db.prepare('DELETE FROM proj_problems WHERE project=? AND serial=?').run(pr, sr);
          db.exec('COMMIT');
        } catch (e) { db.exec('ROLLBACK'); return json(res, 500, { error: 'failed' }); }
        audit(user.email, 'proj-ship-' + state, 'proj-meter', pr + ':' + sr, oldS ? { ...oldS, ship: sid } : null, { state, reason, ship: sid }); const g = db.prepare('SELECT resolved FROM proj_problems WHERE project=? AND serial=?').get(pr, sr);
        const g2 = g ? db.prepare('SELECT reason, solved_reason FROM proj_problems WHERE project=? AND serial=?').get(pr, sr) : null; return json(res, 200, { ok: true, meter: g ? (g.resolved ? 'success' : 'field') : 'progress', need_reason: !!g && !(g.resolved ? g2.solved_reason : g2.reason), totals: projTotals(pr).totals });
      }
      if (p === '/api/meter-card' && method === 'GET') { // one meter, everything we hold, for any project
        const pr = String(url.searchParams.get('project') || 'water'); const typed = normDigits(String(url.searchParams.get('serial') || '')).trim();
        if ((pr !== 'water' && !ELEC_REASONS[pr]) || !typed) return json(res, 400, { error: 'اكتب رقم العداد' });
        const hits = pr === 'water' ? [typed] : serialResolve(pr, typed);
        const sr = hits[0] || typed;
        const out = { project: pr, serial: pr === 'water' ? typed : serialShow(pr, sr), stored: sr, serials: hits, units: [], shipments: [], problem: null, visits: [], history: [], recharges: [], solved: [] };
        if (pr === 'water') {
          const d = latestShipDate(); out.day = d; out.shipments = d ? db.prepare('SELECT id, amount, unit, problem, sdate tx FROM shipments WHERE date=? AND serial=? ORDER BY sdate DESC').all(d, sr) : [];
          const wp = db.prepare('SELECT problem, status, updated FROM water_problems WHERE serial=?').get(sr); out.problem = wp ? { reason: wp.problem, state: wp.status === 'solved' ? 'solved' : 'problem', updated: wp.updated || '' } : null;
          out.visits = db.prepare('SELECT * FROM visits WHERE serial=?').all(sr);
          out.history = db.prepare("SELECT at, actor, action, old, new FROM audit WHERE entity='meter' AND key=? ORDER BY id DESC LIMIT 100").all(sr);
          out.recharges = db.prepare('SELECT id, tx, amount, recharged, docstatus, gone FROM recharges WHERE serial=? ORDER BY tx DESC LIMIT 100').all(sr);
        } else {
          const d = (db.prepare('SELECT MAX(day) d FROM proj_rows WHERE project=?').get(pr) || {}).d; out.day = d; out.shipments = d ? db.prepare('SELECT id, amount, unit, recharged, docstatus, tx FROM proj_rows WHERE project=? AND day=? AND serial=? ORDER BY tx DESC').all(pr, d, sr) : [];
          const q = db.prepare('SELECT reason, reason_raw, resolved, solved_reason, by_user, updated, solved_at FROM proj_problems WHERE project=? AND serial=?').get(pr, sr); out.problem = q ? { state: q.resolved ? 'solved' : 'problem', reason: q.reason, reason_raw: q.reason_raw || '', solved_reason: q.solved_reason, by: q.by_user, updated: q.updated } : null;
          out.history = db.prepare("SELECT at, actor, action, old, new FROM audit WHERE entity='proj-meter' AND key=? ORDER BY id DESC LIMIT 100").all(pr + ':' + sr);
        }
        out.units = [...new Set(out.shipments.map((x) => x.unit).filter(Boolean))];
        out.solved = db.prepare('SELECT id, solved_at, reopened_at FROM solved_shipments WHERE project=? AND serial=? ORDER BY solved_at DESC LIMIT 100').all(pr, sr);
        out.found = !!(out.shipments.length || out.problem || out.visits.length || out.history.length || out.solved.length); return json(res, 200, out);
      }
      if (p === '/api/proj-solved' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || ''); if (!ELEC_REASONS[pr]) return json(res, 400, { error: 'مشروع غلط' });
        return json(res, 200, { list: db.prepare('SELECT id, serial, unit, amount, tx, solved_at, reopened_at FROM solved_shipments WHERE project=? ORDER BY solved_at DESC LIMIT 500').all(pr) });
      }
      if (p === '/api/proj-history' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || ''); if (!ELEC_REASONS[pr]) return json(res, 400, { error: 'مشروع غلط' });
        return json(res, 200, { list: db.prepare("SELECT at, actor, action, key, old, new FROM audit WHERE entity='proj-meter' AND key LIKE ? ORDER BY id DESC LIMIT 200").all(pr + ':%') });
      }
      if (p === '/api/proj-meters' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || ''); if (!ELEC_REASONS[pr]) return json(res, 400, { error: 'مشروع غلط' });
        return json(res, 200, { list: db.prepare('SELECT serial, reason, reason_raw, resolved, solved_reason, by_user, updated, solved_at, src_upload FROM proj_problems WHERE project=? ORDER BY resolved, updated DESC LIMIT 500').all(pr) });
      }
      // ---- uploaded meter/problem lists (additive: nothing here reads or writes the ERP rows, proj_problems or the numbers) ----
      if (p === '/api/proj-upload' && method === 'POST') {
        const pr = String(url.searchParams.get('project') || '');
        if (!UPLOAD_PROJECTS.includes(pr)) return json(res, 400, { error: 'مشروع غلط' });
        let buf; try { buf = await readRawBody(req, 20_000_000); } catch { return json(res, 413, { error: 'الملف كبير قوي (الحد 20 ميجا)' }); }
        if (!buf || !buf.length) return json(res, 400, { error: 'الملف فاضي' });
        const name = String(url.searchParams.get('filename') || 'upload').slice(0, 120);
        const isXlsx = /\.xlsx$/i.test(name) || (buf[0] === 0x50 && buf[1] === 0x4b);
        let rows;
        try { rows = isXlsx ? xlsxRows(buf) : parseCsv(buf.toString('utf8')); }
        catch (e) { return json(res, 400, { error: 'مش قادر أقرا الملف: ' + e.message }); }
        const parsed = uploadRecords(rows);
        if (!parsed.records.length) return json(res, 400, { error: 'مفيش صفوف فيها بيانات في الملف' });
        const problems = [...new Set(parsed.records.map((r) => r.problem).filter(Boolean))];
        const labels = [...new Set(parsed.records.map((r) => statusLabel(r.problem)).filter(Boolean))];
        db.exec('BEGIN'); let id; let applied = { matched: 0, unmatched: 0, meters: 0 };
        try {
          id = Number(db.prepare('INSERT INTO proj_uploads(project,by_user,filename,fmt,headers,rows,problems) VALUES(?,?,?,?,?,?,?)')
            .run(pr, (user && (user.email || user.name)) || '', name, isXlsx ? 'xlsx' : 'csv', JSON.stringify(parsed.used), parsed.records.length, problems.length).lastInsertRowid);
          const ir = db.prepare('INSERT INTO proj_upload_rows(upload_id,project,serial,modem,problem,problem_label,note,row_no) VALUES(?,?,?,?,?,?,?,?)');
          for (const r of parsed.records) ir.run(id, pr, r.serial, r.modem, r.problem, statusLabel(r.problem), r.note, r.row_no);
          const ap = applyUploadStatus(pr, id, parsed.records, (user && (user.email || user.name)) || '');
          db.prepare('UPDATE proj_uploads SET matched=?, unmatched=? WHERE id=?').run(ap.matched, ap.unmatched, id);
          db.exec('COMMIT');
          applied = ap;
        } catch (e) { try { db.exec('ROLLBACK'); } catch {} return json(res, 400, { error: e.message }); }
        try { audit((user && user.email) || '', 'proj-upload', 'proj-upload', pr + ':' + id, null, { rows: parsed.records.length, problems: problems.length, file: name }); } catch {}
        return json(res, 200, { ok: true, id, project: pr, rows: parsed.records.length, problems, labels, headers: parsed.used, missing: parsed.missing, format: isXlsx ? 'xlsx' : 'csv', matched: applied.matched, unmatched: applied.unmatched, matched_meters: applied.meters });
      }
      if (p === '/api/proj-uploads' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || '');
        if (!UPLOAD_PROJECTS.includes(pr)) return json(res, 400, { error: 'مشروع غلط' });
        const batches = db.prepare('SELECT id, at, by_user, filename, fmt, rows, problems, matched, unmatched FROM proj_uploads WHERE project=? ORDER BY id DESC LIMIT 200').all(pr);
        const counts = db.prepare("SELECT COALESCE(NULLIF(TRIM(problem_label),''),NULLIF(TRIM(problem),''),'') AS problem, count(*) AS c FROM proj_upload_rows WHERE project=? GROUP BY 1 ORDER BY 2 DESC").all(pr);
        const total = db.prepare('SELECT count(*) AS c FROM proj_upload_rows WHERE project=?').get(pr).c;
        const distinct = db.prepare("SELECT COUNT(DISTINCT LTRIM(TRIM(serial),'0')) AS c FROM proj_upload_rows WHERE project=?").get(pr).c;
        return json(res, 200, { project: pr, batches, counts, total, distinct, labels: { serial: PROJ_UPLOAD_COLS.serial.label, modem: PROJ_UPLOAD_COLS.modem.label, problem: PROJ_UPLOAD_COLS.problem.label, note: PROJ_UPLOAD_COLS.note.label } });
      }
      if (p === '/api/proj-upload-rows' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || '');
        if (!UPLOAD_PROJECTS.includes(pr)) return json(res, 400, { error: 'مشروع غلط' });
        const up = Number(url.searchParams.get('upload') || 0) || 0;
        const pb = url.searchParams.get('problem'); const lim = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 300));
        let where = 'project=?'; const args = [pr];
        if (up) { where += ' AND upload_id=?'; args.push(up); }
        if (pb !== null && pb !== '' && pb !== '*') { where += " AND COALESCE(NULLIF(TRIM(problem_label),''),NULLIF(TRIM(problem),''),'')=?"; args.push(pb); }
        const total = db.prepare('SELECT count(*) AS c FROM proj_upload_rows WHERE ' + where).get(...args).c;
        const rows = db.prepare('SELECT id, upload_id, serial, modem, problem, problem_label, note, row_no FROM proj_upload_rows WHERE ' + where + ' ORDER BY upload_id DESC, row_no LIMIT ?').all(...args, lim);
        return json(res, 200, { project: pr, total, shown: rows.length, rows });
      }
      if (p === '/api/proj-upload-batch' && method === 'DELETE') {
        if (user.role !== 'admin') return json(res, 403, { error: 'admin only' });
        const id = Number(url.searchParams.get('id') || 0);
        const b = id ? db.prepare('SELECT id, project, filename, rows FROM proj_uploads WHERE id=?').get(id) : null;
        if (!b) return json(res, 404, { error: 'الدفعة مش موجودة' });
        let restored = 0;
        try { db.exec('BEGIN'); restored = undoUploadStatus(id); db.prepare('DELETE FROM proj_upload_rows WHERE upload_id=?').run(id); db.prepare('DELETE FROM proj_uploads WHERE id=?').run(id); db.exec('COMMIT'); }
        catch (e) { try { db.exec('ROLLBACK'); } catch {} return json(res, 400, { error: e.message }); }
        try { audit(user.email || '', 'proj-upload-delete', 'proj-upload', b.project + ':' + id, { rows: b.rows, file: b.filename, meters_restored: restored }, null); } catch {}
        return json(res, 200, { ok: true, id, deleted: b.rows, meters_restored: restored });
      }
      if (p === '/api/proj-dashboard' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || ''); if (!ELEC_REASONS[pr]) return json(res, 400, { error: 'مشروع غلط' });
        const reports = projReports(pr); const dates = reports.map((r) => r.date); const q = url.searchParams.get('date'); const date = dates.includes(q) ? q : dates[dates.length - 1] || '';
        const di = dates.indexOf(date); const prevDate = di > 0 ? dates[di - 1] : null;
        // Failed tab: headline cards and the summary's total row exclude Success - totals are Failed + In Progress only (owner request 2026-12-01). Water dashboard and the Total page keep the all-inclusive totals (different endpoints).
        const openOf = (rp) => { const t = rp && rp.totals; return t ? { m: (t.problemMeters || 0) + (t.naMeters || 0), s: (t.problemShipments || 0) + (t.naShipments || 0) } : null; };
        const oc = openOf(reports.find((r) => r.date === date)); const op = prevDate ? openOf(reports.find((r) => r.date === prevDate)) : null;
        const charts = reports.length ? db.prepare('SELECT * FROM charts ORDER BY position,id').all().map((r) => { const o = resolveChart(r, reports, date); if (prevDate && o.config.source === 'totals') { o.prevValue = resolveChart(r, reports, prevDate).value; o.prevDate = prevDate; }
          if (oc && o.meta) o.meta = { ...o.meta, openMeters: oc.m, openShipments: oc.s };
          if (oc && o.config.source === 'totals') { if (o.config.metric === 'shipments') { o.value = oc.s; if (op) o.prevValue = op.s; } else if (o.config.metric === 'meters') { o.value = oc.m; if (op) o.prevValue = op.m; } }
          return o; }) : [];
        const rep = reports.find((r) => r.date === date); const tot = new Map();
        for (const r of reports) for (const t of (r.types || [])) { const k = t.raw || t.key; if (k === 'N-A') continue; const e = tot.get(k) || { key: k, label: t.label, sum: 0 }; e.sum += t.shipments || 0; tot.set(k, e); }
        const top = [...tot.values()].sort((a, b) => b.sum - a.sum).slice(0, 3);
        return json(res, 200, { date, dates, charts, types: rep ? rep.types : [], trend: { dates, series: top.map((e) => ({ key: e.key, label: e.label, values: reports.map((r) => { const t = (r.types || []).find((x) => (x.raw || x.key) === e.key); return t ? t.shipments || 0 : 0; }) })) } });
      }
      if (p === '/api/proj-status-counter' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || ''); if (!ELEC_REASONS[pr]) return json(res, 400, { error: 'مشروع غلط' });
        const L = projMeterLists(pr, url.searchParams.get('date'));
        // read-only: the last shipment time already stored for that project's day, so the Charts card can show a real clock time
        const lastTx = L.day ? ((db.prepare('SELECT MAX(tx) m FROM proj_rows WHERE project=? AND day=?').get(pr, L.day) || {}).m || '') : '';
        const out = { date: L.day || '', last_tx: lastTx, groups: { success: { meters: 0, shipments: 0, types: [] }, field: { meters: 0, shipments: 0, types: [] }, progress: { meters: 0, shipments: 0, types: [] } } };
        const acc = { success: new Map(), field: new Map(), progress: new Map() };
        for (const m of L.meters) { const g = m.group; const key = g === 'success' ? (m.solved_reason || 'غير محدد') : g === 'field' ? (m.reason || 'غير محدد') : 'بدون حالة'; const G = out.groups[g]; G.meters++; G.shipments += m.shipments; const e = acc[g].get(key) || { label: key, meters: 0, shipments: 0 }; e.meters++; e.shipments += m.shipments; acc[g].set(key, e); }
        for (const g of Object.keys(acc)) out.groups[g].types = [...acc[g].values()].sort((a, b) => b.meters - a.meters);
        return json(res, 200, out);
      }
      // One project, one day: the recharge rows behind a number on the Charts card, as a sheet. Read-only.
      // scope picks the meter group; unit only names the file (the rows are always recharges, one row per recharge).
      if (p === '/api/proj-day-sheet' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || ''); if (!ELEC_REASONS[pr]) return json(res, 400, { error: 'مشروع غلط' });
        const L = projMeterLists(pr, url.searchParams.get('date')); if (!L.day) return json(res, 404, { error: 'مفيش بيانات للمشروع ده' });
        const scope = String(url.searchParams.get('scope') || 'total');
        const GROUPS = { total: ['success', 'field', 'progress'], remaining: ['field', 'progress'], success: ['success'], field: ['field'], progress: ['progress'] };
        if (!GROUPS[scope]) return json(res, 400, { error: 'scope غلط' });
        const unit = url.searchParams.get('unit') === 'meters' ? 'meters' : 'recharges';
        const NM = { station: 'Gardenia Station', sherouk: 'West Sherouk City', narges: 'Narges & Yasmin', taj: 'Taj City' };
        const key = (x) => x.serial || ('u:' + (x.unit || ''));
        const byKey = new Map(L.meters.map((m) => [key(m), m])); const keep = new Set(L.meters.filter((m) => GROUPS[scope].includes(m.group)).map(key));
        const GL = { success: 'Success', field: 'Failed', progress: 'No status' };
        const cols = ['ID', 'Meter Serial Number', 'Customer Units', 'Meter', 'Project', 'Day', 'Transaction Time', 'Status', 'Problem', 'Solved by', 'Recharge Amount', 'Docstatus', 'Meter Recharged'];
        const rows = db.prepare('SELECT id, serial, unit, amount, docstatus, recharged, tx, meter FROM proj_rows WHERE project=? AND day=? ORDER BY tx, serial, id').all(pr, L.day).filter((r) => keep.has(key(r)))
          .map((r) => { const m = byKey.get(key(r)) || {}; return { 'ID': r.id, 'Meter Serial Number': r.serial || '', 'Customer Units': r.unit || '', 'Meter': r.meter || '', 'Project': NM[pr] || pr, 'Day': L.day, 'Transaction Time': r.tx || '', 'Status': GL[m.group] || '', 'Problem': m.group === 'success' ? '' : (m.reason || ''), 'Solved by': m.group === 'success' ? (m.solved_reason || '') : '', 'Recharge Amount': r.amount == null ? '' : r.amount, 'Docstatus': r.docstatus == null ? '' : r.docstatus, 'Meter Recharged': r.recharged || '' }; });
        const label = { total: 'total', remaining: 'remaining', success: 'success', field: 'failed', progress: 'no-status' }[scope];
        const fname = pr + '-' + unit + '-' + label + '-' + String(L.day).replace(/[^0-9-]/g, '') + '.xlsx';
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="' + fname + '"', 'Cache-Control': 'no-store' });
        return res.end(xlsxBuffer([{ name: label.slice(0, 31), cols, rows }]));
      }
      if (p === '/api/proj-pending' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || ''); if (!ELEC_REASONS[pr]) return json(res, 400, { error: 'مشروع غلط' });
        const L = projMeterLists(pr, url.searchParams.get('date')); const rows = L.meters.filter((m) => m.group === 'progress'); return json(res, 200, { date: L.day || '', meters: rows.length, shipments: rows.reduce((a, x) => a + x.shipments, 0), rows: (() => { const ids = new Map(), dts = new Map(); for (const r of db.prepare('SELECT serial, unit, id, tx FROM proj_rows WHERE project=? AND day=? ORDER BY tx').all(pr, L.day)) { const k = r.serial || ('u:' + (r.unit || '')); (ids.get(k) || ids.set(k, []).get(k)).push(r.id); (dts.get(k) || dts.set(k, []).get(k)).push(r.tx || ''); } return rows.map((m) => { const k = m.serial || ('u:' + m.unit); return { serial: m.serial, unit: m.unit, shipments: m.shipments, amount: m.amount, ids: ids.get(k) || [], dates: dts.get(k) || [] }; }); })() });
      }
      if (p === '/api/proj-export' && method === 'GET') {
        const pr = String(url.searchParams.get('project') || ''); if (!ELEC_REASONS[pr]) return json(res, 400, { error: 'مشروع غلط' });
        const scope = url.searchParams.get('scope') || 'total', unit = url.searchParams.get('unit') === 'meters' ? 'meters' : 'shipments', reasonQ = url.searchParams.get('reason') || '';
        const L = projMeterLists(pr, url.searchParams.get('date')); if (!L.day) return json(res, 404, { error: 'مفيش بيانات للمشروع ده' });
        const want = (m) => scope === 'total' ? true : scope === 'open' ? m.group !== 'success' : scope === 'problem' ? m.group === 'field' : scope === 'progress' ? m.group === 'progress' : scope === 'success' ? m.group === 'success' && (!reasonQ || m.solved_reason === reasonQ) : false; // 'open' = Failed + In Progress, matches the Failed tab totals (owner request 2026-12-01)
        const ms = L.meters.filter(want); const GL = { progress: 'In Progress', field: 'Failed', success: 'Success' }; let lines;
        if (unit === 'meters') lines = [['Meter Serial Number', 'Customer Units', 'Charges', 'Status', 'Problem', 'Solved by'], ...ms.map((m) => [m.serial, m.unit, m.shipments, GL[m.group], m.reason || '', m.solved_reason || ''])];
        else { const mk = (x) => x.serial || ('u:' + (x.unit || '')); const by = new Map(ms.map((m) => [mk(m), m])); lines = [['ID', 'Amount', 'Meter Serial Number', 'Customer Units', 'Status', 'Problem', 'Solved by', 'Time'], ...db.prepare('SELECT id, amount, serial, unit, tx FROM proj_rows WHERE project=? AND day=? ORDER BY serial, unit, id').all(pr, L.day).filter((r) => by.has(mk(r))).map((r) => { const m = by.get(mk(r)); return [r.id, r.amount, r.serial, r.unit, GL[m.group], m.reason || '', m.solved_reason || '', r.tx || '']; })]; }
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="' + pr + '-' + scope + '-' + (unit === 'meters' ? 'meters' : 'charges') + '-' + String(L.day || '').replace(/[^0-9-]/g, '') + '.csv"', 'Cache-Control': 'no-store' });
        return res.end('\ufeff' + lines.map((r2) => r2.map(csvCell).join(',')).join('\r\n'));
      }
      if (p === '/api/projects' && method === 'GET') { const o = {}; for (const k of PROJ_KEYS) o[k] = projTotals(k); return json(res, 200, { projects: o }); }
      if (p === '/api/pulls' && method === 'GET') { if (user.role !== 'admin') return json(res, 403, { error: 'admin only' }); const list = db.prepare('SELECT id, at, date, rows, meters, added, removed, source, status, note FROM pulls ' + (url.searchParams.get('scope') === 'water' ? "WHERE source NOT LIKE 'erp-puller:%' " : '') + 'ORDER BY id DESC LIMIT ' + Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 24))).all().map((x) => ({ ...x, at_cairo: new Date(String(x.at).replace(' ', 'T') + 'Z').toLocaleString('en-GB', { timeZone: 'Africa/Cairo', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) })); return json(res, 200, { last: list[0] || null, list }); }
      if (p === '/api/history' && method === 'GET') return json(res, 200, historyInfo());
      // problem meter serials sheet for one project or all of them: one row per meter, same rules as each project's Failed list
      if (p === '/api/problem-sheet' && method === 'GET') {
        const pk = String(url.searchParams.get('project') || 'water'); const keys = pk === 'all' ? ['water', ...PROJ_KEYS] : [pk];
        if (keys.some((k) => k !== 'water' && !PROJ_KEYS.includes(k))) return json(res, 400, { error: 'مشروع غلط' });
        const NM = { water: 'Gardenia Water', station: 'Gardenia Station', sherouk: 'West Sherouk City', narges: 'Narges & Yasmin', taj: 'Taj City' };
        let date = ''; const rows = [];
        for (const k of keys) {
          if (k === 'water') { const d = latestShipDate() || ''; if (d) { date = d; for (const x of problemMeters(d)) rows.push({ project: NM[k], serial: x.serial, unit: x.unit, problem: x.problem, problem_raw: x.problem_raw || '', shipments: x.shipments }); } }
          else { const L = projMeterLists(k, url.searchParams.get('date')); if (L.day && !date) date = L.day; for (const m of L.meters.filter((x) => x.group === 'field')) rows.push({ project: NM[k], serial: m.serial, unit: m.unit, problem: m.reason || '', problem_raw: m.reason_raw || '', shipments: m.shipments }); }
        }
        if (url.searchParams.get('format') === 'csv') {
          const withP = pk === 'all'; const lines = [[...(withP ? ['Project'] : []), 'Meter Serial Number', 'Customer Units', 'Problem', 'Charges'], ...rows.map((x) => [...(withP ? [x.project] : []), x.serial, x.unit, x.problem, x.shipments])];
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="problem-meters-${pk}-${String(date).replace(/[^0-9-]/g, '')}.csv"`, 'Cache-Control': 'no-store' });
          return res.end('\ufeff' + lines.map((r2) => r2.map(csvCell).join(',')).join('\r\n'));
        }
        return json(res, 200, { project: pk, date, meters: rows.length, shipments: rows.reduce((x, r) => x + r.shipments, 0), rows });
      }
      if (p === '/api/meters' && method === 'GET') {
        const d = url.searchParams.get('date') || latestShipDate() || ''; const rows = d ? problemMeters(d) : [];
        if (url.searchParams.get('format') === 'csv') {
          const lines = [['Meter Serial Number', 'Customer Units', 'Problem', 'Charges'], ...rows.map((x) => [x.serial, x.unit, x.problem, x.shipments])];
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="problem-meters-${d.replace(/[^0-9-]/g, '')}.csv"`, 'Cache-Control': 'no-store' });
          return res.end('\ufeff' + lines.map((r2) => r2.map(csvCell).join(',')).join('\r\n'));
        }
        return json(res, 200, { date: d, available: rows.length > 0, meters: rows.length, shipments: rows.reduce((a, x) => a + x.shipments, 0), rows });
      }
      if (p === '/api/pending' && method === 'GET') { const d = latestShipDate() || ''; const rows = d ? pendingMeters(d) : []; if (d) { const q = db.prepare("SELECT COALESCE(t.state,'progress') st FROM shipments s LEFT JOIN shipment_status t ON t.date=s.date AND t.id=s.id WHERE s.date=? AND s.serial=?"); for (const r of rows) { const sts = q.all(d, r.serial).map((x) => x.st); r.status = sts.includes('field') ? 'field' : (sts.length && sts.every((x) => x === 'success') ? 'success' : ''); } } return json(res, 200, { date: d, available: rows.length > 0, meters: rows.length, shipments: rows.reduce((a, x) => a + x.shipments, 0), rows }); }
      if (p === '/api/meter-lookup' && method === 'GET') {
        const serial = normDigits(String(url.searchParams.get('serial') || '')).trim(); const d = latestShipDate(); if (!serial || !d) return json(res, 400, { error: 'اكتب رقم العداد' });
        const rows = db.prepare('SELECT id,amount,unit,problem,sdate FROM shipments WHERE date=? AND serial=? ORDER BY id').all(d, serial);
        if (!rows.length) return json(res, 404, { error: 'العداد ده مش موجود في تقرير ' + d });
        const v = db.prepare('SELECT resolved, reason, note, manual FROM visits WHERE serial=?').get(serial);
        const na = (x) => !x.problem || x.problem === 'N-A' || x.problem === 'بدون حالة'; const solvedIds = new Set(db.prepare("SELECT id FROM shipment_status WHERE date=? AND state='success'").all(d).map((x) => String(x.id)));
        return json(res, 200, { date: d, serial, unit: rows.find((x) => x.unit)?.unit || '', shipments: rows.length, amount: rows.reduce((a, x) => a + (Number(x.amount) || 0), 0), group: v && v.manual ? (v.resolved ? 'success' : 'field') : rows.filter((x) => !solvedIds.has(String(x.id))).some((x) => !na(x)) ? 'field' : 'progress', visit: v ? { resolved: v.resolved === null ? null : !!v.resolved, reason: v.reason || '', note: v.note || '', manual: !!v.manual } : null, rows: rows.map((x) => { const st = db.prepare('SELECT state, note, extra, resolved_at, closed FROM shipment_status WHERE date=? AND id=?').get(d, String(x.id)); return { closed: !!(st && st.closed), locked: !!(st && (st.closed || (st.state === 'success' && st.resolved_at && st.resolved_at < cairoDay()))), state: st ? st.state : '', note: st ? st.note || '' : '', extra: st ? st.extra || '' : '', id: x.id, amount: x.amount, unit: x.unit || '', problem: na(x) ? '' : canonProblem(x.problem), sdate: x.sdate || '' }; }) });
      }
      if (p === '/api/shipment-status' && method === 'POST') {
        const b = await readBody(req); const d = latestShipDate(); const id = String(b.id ?? '').trim(); const state = String(b.state || ''); if (!d || !id) return json(res, 400, { error: 'رقم الشحنة مطلوب' });
        if (!['field', 'success'].includes(state)) return json(res, 400, { error: 'اختار حالة الشحنة: تم الحل أو لم يُحل' });
        const note = ''; const extra = '';
        // the problem type lives on the METER (/api/meter-set); a shipment only has solved / not solved
        if (!db.prepare('SELECT 1 FROM shipments WHERE date=? AND id=?').get(d, id)) return json(res, 404, { error: 'الشحنة دي مش في التقرير' });
        { const old = db.prepare("SELECT resolved_at, closed, state FROM shipment_status WHERE date=? AND id=?").get(d, id); if (old && (old.closed || (old.state === 'success' && old.resolved_at && old.resolved_at < cairoDay()))) return json(res, 409, { error: 'الشحنة دي اتحلت قبل كده ومقفولة' }); }
        db.prepare("INSERT INTO shipment_status(date,id,state,note,extra,by_user,updated,resolved_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP,?) ON CONFLICT(date,id) DO UPDATE SET resolved_at=CASE WHEN excluded.state='success' THEN COALESCE(CASE WHEN shipment_status.state='success' THEN shipment_status.resolved_at END, excluded.resolved_at) ELSE NULL END, state=excluded.state, note=excluded.note, extra=excluded.extra, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP").run(d, id, state, note, null, user.email, state === 'success' ? cairoDay() : null);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/status-counter' && method === 'GET') {
        // Meters by status with the problem type chosen on the meter, FOR THE SELECTED REPORT DATE (?date=, default latest).
        // An edit belongs to the report that was current on the day it was made: report D owns edits from day D up to (not including) the next report's day
        // (edits before the first report belong to the first). Solved = its solve day, not solved = the day it was saved. In progress = meters with no status at all.
        const dates = db.prepare('SELECT date FROM reports UNION SELECT DISTINCT date FROM shipments ORDER BY date').all().map((x) => x.date);
        const want = url.searchParams.get('date'); const d = dates.includes(want) ? want : latestShipDate();
        const out = { date: d || '', groups: { success: { meters: 0, shipments: 0, types: [] }, field: { meters: 0, shipments: 0, types: [] }, progress: { meters: 0, shipments: 0, types: [] } } };
        if (d) { const next = dates.find((x) => x > d) || '9999-12-31'; const first = dates[0] === d;
          const inBucket = (day) => day && (day < next) && (first || day >= d);
          const cnt = db.prepare('SELECT COUNT(*) n FROM shipments s WHERE s.date=? AND s.serial=?');
          const v = db.prepare("SELECT v.serial, v.resolved, v.visited, v.updated, COALESCE(NULLIF(TRIM(CASE WHEN v.resolved=1 THEN v.reason ELSE v.note END),''),'بدون نوع') k FROM visits v WHERE v.manual=1").all()
            .filter((r) => inBucket(r.resolved === 1 ? (r.visited || cairoDay(r.updated)) : cairoDay(r.updated))).map((r) => ({ ...r, n: cnt.get(d, r.serial).n })).filter((r) => r.n > 0);
          const acc = { success: new Map(), field: new Map() };
          for (const r of v) { const g = r.resolved === 1 ? 'success' : 'field'; const G = out.groups[g]; G.meters++; G.shipments += r.n; const e = acc[g].get(r.k) || { label: r.k, meters: 0, shipments: 0 }; e.meters++; e.shipments += r.n; acc[g].set(r.k, e); }
          for (const g of ['success', 'field']) out.groups[g].types = [...acc[g].values()].sort((a, b) => b.meters - a.meters);
          const pm = pendingMeters(d); out.groups.progress = { meters: pm.length, shipments: pm.reduce((a, x) => a + x.shipments, 0), types: pm.length ? [{ label: 'بدون حالة', meters: pm.length, shipments: pm.reduce((a, x) => a + x.shipments, 0) }] : [] }; }
        return json(res, 200, out);
      }
      if (p === '/api/meter-set' && method === 'POST') {
        // Status of a whole METER: solved / not solved + its problem type. Applies to all its open shipments and moves it to Success Water / Field Water.
        const b = await readBody(req); const serial = normDigits(String(b.serial || '')).trim(); const d = latestShipDate(); const state = String(b.state || ''); const note = String(b.note || '').trim();
        if (!serial || !d) return json(res, 400, { error: 'رقم العداد مطلوب' });
        if (!['field', 'success'].includes(state)) return json(res, 400, { error: 'اختار الحالة: تم الحل أو لم يُحل' });
        if (!(state === 'success' ? waterReasons().solved : waterReasons().field).includes(note)) return json(res, 400, { error: 'اختار نوع المشكلة' });
        const ships = db.prepare("SELECT s.id, t.state ost, t.closed, t.resolved_at FROM shipments s LEFT JOIN shipment_status t ON t.date=s.date AND t.id=s.id WHERE s.date=? AND s.serial=?").all(d, serial);
        if (!ships.length) return json(res, 404, { error: 'العداد ده مش في تقرير النهارده' });
        const locked = (x) => x.closed || (x.ost === 'success' && x.resolved_at && x.resolved_at < cairoDay());
        if (ships.every(locked)) return json(res, 409, { error: 'العداد ده اتحل قبل كده ومقفول' });
        const up = db.prepare("INSERT INTO shipment_status(date,id,state,note,extra,by_user,updated,resolved_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP,?) ON CONFLICT(date,id) DO UPDATE SET resolved_at=CASE WHEN excluded.state='success' THEN COALESCE(CASE WHEN shipment_status.state='success' THEN shipment_status.resolved_at END, excluded.resolved_at) ELSE NULL END, state=excluded.state, note=excluded.note, extra=excluded.extra, by_user=excluded.by_user, updated=CURRENT_TIMESTAMP");
        for (const x of ships) if (!locked(x)) up.run(d, String(x.id), state, note, null, user.email, state === 'success' ? cairoDay() : null);
        try { setManual(serial, state === 'success', note, user.email, state === 'field' ? note : null); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
        return json(res, 200, { ok: true, group: state });
      }
      if (p === '/api/meter-apply' && method === 'POST') {
        // Only when ALL of the meter's shipments are resolved (each with its own note) does it move to Success Water. Otherwise it stays In Progress.
        const b = await readBody(req); const serial = normDigits(String(b.serial || '')).trim(); const d = latestShipDate();
        const sh = d ? db.prepare("SELECT s.id, COALESCE(t.state,'progress') state, COALESCE(t.note,'') note, COALESCE(t.closed,0) closed FROM shipments s LEFT JOIN shipment_status t ON t.date=s.date AND t.id=s.id WHERE s.date=? AND s.serial=?").all(d, serial) : [];
        if (!sh.length) return json(res, 404, { error: 'العداد ده مش في تقرير النهارده' });
        const open = sh.filter((x) => !x.closed); const all = open.length > 0 && open.every((x) => x.state === 'success'); let group = 'progress';
        try { if (all) { if (open.some((x) => !x.note.trim())) return json(res, 400, { error: 'اكتب "تم الحل بواسطة" جنب كل شحنة' }); setManual(serial, true, [...new Set(open.map((x) => x.note.trim()))].join(' + '), user.email, null); group = 'success'; }
          else if (sh.some((x) => x.state === 'field')) { const fr = sh.filter((x) => x.state === 'field'); if (fr.some((x) => !x.note.trim())) return json(res, 400, { error: 'اختار نوع المشكلة جنب كل شحنة لم يتم حلها' }); setManual(serial, false, [...new Set(fr.map((x) => x.note.trim()))].join(' + '), user.email, null); group = 'field'; }
          else if (db.prepare('SELECT 1 FROM visits WHERE serial=? AND manual=1').get(serial)) undoManual(serial); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
        return json(res, 200, { ok: true, group, resolved: sh.filter((x) => x.state === 'success').length, total: sh.length });
      }
      if (p === '/api/export' && method === 'GET') {
        // CSV of the exact list behind a number. scope: total | problem | progress | success ; unit: meters | shipments ; reason (success only)
        const dayQ = url.searchParams.get('day') || '', scope = url.searchParams.get('scope') || 'total', unit = url.searchParams.get('unit') === 'meters' ? 'meters' : 'shipments', reasonQ = url.searchParams.get('reason') || '';
        const d = url.searchParams.get('date') || latestShipDate() || ''; const rows = d ? db.prepare('SELECT id,amount,serial,unit,problem FROM shipments WHERE date=?').all(d) : [];
        if (!rows.length || !['total', 'problem', 'progress', 'success'].includes(scope)) return json(res, 404, { error: 'تفاصيل الشحنات مش موجودة للتاريخ ده' });
        const isNA = (x) => !x.problem || x.problem === 'N-A' || x.problem === 'بدون حالة'; const live = d === latestShipDate();
        const man = new Map(live ? db.prepare('SELECT serial, resolved FROM visits WHERE manual=1').all().map((x) => [x.serial, x.resolved]) : []);
        const ing = new Map(live ? db.prepare('SELECT serial, resolved, reason, note FROM visits WHERE manual=0 AND resolved=1').all().map((x) => [x.serial, x.reason || x.note || 'غير محدد']) : []);
        const notes = new Map(live ? db.prepare("SELECT id, note, extra FROM shipment_status WHERE date=? AND state='success'").all(d).map((x) => [String(x.id), x.note ? (x.extra ? x.note + ' - ' + x.extra : x.note) : '']) : []);
        const vday = new Map(live ? db.prepare('SELECT serial, visited FROM visits WHERE resolved=1').all().map((x) => [x.serial, x.visited || '']) : []);
        const sday = new Map(live ? db.prepare("SELECT id, resolved_at FROM shipment_status WHERE date=? AND state='success'").all(d).map((x) => [String(x.id), x.resolved_at || '']) : []);
        const dayOf = (x) => (man.get(x.serial) === 1 ? sday.get(String(x.id)) || vday.get(x.serial) || '' : vday.get(x.serial) || '');
        const reasonOf = (x) => man.get(x.serial) === 1 ? (notes.get(String(x.id)) || 'غير محدد') : (ing.get(x.serial) || '');
        const isSucc = (x) => man.get(x.serial) === 1 || ing.has(x.serial); let list;
        if (scope === 'success') { list = rows.filter(isSucc); if (dayQ) list = list.filter((x) => dayOf(x) === dayQ); if (reasonQ) list = list.filter((x) => (man.get(x.serial) === 1 ? (notes.get(String(x.id)) ? notes.get(String(x.id)).split(' - ')[0] : 'غير محدد') : reasonOf(x)) === reasonQ); }
        else { const rest = rows.filter((x) => man.get(x.serial) !== 1); const isPr = (x) => !isNA(x) || man.get(x.serial) === 0; list = scope === 'total' ? rest : scope === 'problem' ? rest.filter(isPr) : rest.filter((x) => !isPr(x)); }
        // ONE sheet: every meter with all of its shipments and every field (meter columns repeat on each shipment row)
        const sst = new Map(live ? db.prepare('SELECT id, state, note, extra FROM shipment_status WHERE date=?').all(d).map((x) => [String(x.id), x]) : []);
        const SL = { progress: 'لسه جاري العمل', field: 'لم يتم حلها', success: 'تم الحل' };
        const mm = new Map(); for (const x of list) { const k = x.serial || ''; const e = mm.get(k) || { n: 0, amt: 0 }; e.n++; e.amt += Number(x.amount) || 0; mm.set(k, e); }
        const grp = (x) => (isSucc(x) ? 'Success Water' : isNA(x) && man.get(x.serial) !== 0 ? 'In Progress' : 'Field Water');
        if (unit === 'meters') { // meters list: meter number + problem + status only (no shipments)
          const ms = new Map(); for (const x of list) { const k = x.serial || ''; const e = ms.get(k) || { serial: k, probs: new Set(), succ: false, field: false, any: false }; if (!isNA(x)) e.probs.add(canonProblem(x.problem)); const t = sst.get(String(x.id)); if (isSucc(x) || (t && t.state === 'success')) e.succ = true; if ((t && t.state === 'field') || man.get(x.serial) === 0) e.field = true; ms.set(k, e); }
          const st = (e) => (scope === 'success' ? 'تم الحل' : e.field ? 'لم يُحل' : 'جاري العمل');
          const ml = [...ms.values()].sort((a, b) => String(a.serial).localeCompare(String(b.serial))).map((e) => [e.serial, [...e.probs].join(' + '), st(e)]);
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${scope}-meters-${d.replace(/[^0-9-]/g, '')}.csv"`, 'Cache-Control': 'no-store' });
          return res.end('\ufeff' + [['Meter Serial Number', 'Problem', 'Status'], ...ml].map((r2) => r2.map(csvCell).join(',')).join('\r\n')); }
        const head = ['Meter Serial Number', 'Customer Units', 'Building', 'Meter Charges', 'Meter Amount', 'Meter Group', 'Charge ID', 'Original Problem', 'Charge Amount', 'Report Date', 'Charge Status', 'Solved by', 'Other problem details', 'Solved on', 'Not solved type'];
        const lines = list.slice().sort((a, b) => (mm.get(b.serial || '').n - mm.get(a.serial || '').n) || String(a.serial).localeCompare(String(b.serial)) || String(a.id).localeCompare(String(b.id))).map((x) => { const m = mm.get(x.serial || ''); const t = sst.get(String(x.id)); const succ = isSucc(x);
          return [x.serial || '', x.unit || '', (String(x.unit || '').match(/(GC[A-Z]\d+)/) || [])[1] || '', m.n, m.amt, grp(x), x.id || '', isNA(x) ? 'بدون حالة' : canonProblem(x.problem), x.amount == null ? '' : x.amount, d, t ? SL[t.state] || '' : (ing.has(x.serial) ? 'تم الحل' : ''), succ ? (t && t.note ? t.note : reasonOf(x)) : '', t && t.extra ? t.extra : '', succ ? dayOf(x) : '', t && t.state === 'field' ? t.note || '' : '']; });
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${scope}-meters-with-charges-${d.replace(/[^0-9-]/g, '')}.csv"`, 'Cache-Control': 'no-store' });
        return res.end('\ufeff' + [head, ...lines].map((r2) => r2.map(csvCell).join(',')).join('\r\n'));
      }
      if (p === '/api/building-lookup' && method === 'GET') {
        let b = String(url.searchParams.get('b') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, ''); const d = latestShipDate(); if (!b || !d) return json(res, 400, { error: 'اكتب رقم المبنى' });
        // exact building number: "1" = GCB001 (also GCB1), never 10 / 11 / 100. Typing GCB1 works the same.
        const mnum = b.match(/^(?:GCB)?(\d{1,4})$/); const codes = mnum ? [...new Set(['GCB' + String(+mnum[1]).padStart(3, '0'), 'GCB' + String(+mnum[1])])] : [b]; if (mnum) b = codes[0];
        const rows = db.prepare("SELECT id,amount,serial,unit,problem,sdate FROM shipments WHERE date=? AND (" + codes.map(() => 'instr(unit,?)>0').join(' OR ') + ") ORDER BY serial, id").all(d, ...codes.map((c) => '-' + c + '-'));
        if (!rows.length) return json(res, 404, { error: 'مفيش شحنات للمبنى ' + b + ' في تقرير ' + d });
        // Same meter rules as /api/meter-lookup (read-only): a manual meter state wins; otherwise Field when an unsolved shipment has a problem type; otherwise In Progress.
        const na = (x) => !x.problem || x.problem === 'N-A' || x.problem === 'بدون حالة';
        const vis = new Map(db.prepare('SELECT serial, resolved, reason, note, manual FROM visits').all().map((x) => [x.serial, x]));
        const sst = new Map(db.prepare("SELECT id, state, note FROM shipment_status WHERE date=?").all(d).map((x) => [String(x.id), x]));
        const mm = new Map(); for (const x of rows) { const e = mm.get(x.serial) || { serial: x.serial || '', unit: x.unit || '', shipments: 0, amount: 0, problem: false }; e.shipments++; e.amount += Number(x.amount) || 0; const sv = sst.get(String(x.id)); if (!na(x) && !(sv && sv.state === 'success')) e.problem = true; mm.set(x.serial, e); }
        const metaOf = (e) => { const v = vis.get(e.serial); const group = v && v.manual ? (v.resolved ? 'success' : 'field') : e.problem ? 'field' : 'progress'; return { group, reason: v && v.manual ? (v.resolved ? v.reason : v.note) || '' : '' }; };
        const meters = [...mm.values()].map((e) => { const g = metaOf(e); return { serial: e.serial, unit: e.unit, shipments: e.shipments, amount: e.amount, group: g.group, reason: g.reason }; });
        const gm = new Map(meters.map((m) => [m.serial, m]));
        return json(res, 200, { date: d, building: b, meters, shipments: rows.length, amount: rows.reduce((a, x) => a + (Number(x.amount) || 0), 0), rows: rows.map((x) => {
          const m = gm.get(x.serial || '') || {}; const sv = sst.get(String(x.id)); const prob = na(x) ? '' : canonProblem(x.problem);
          const status = m.group === 'success' || (sv && sv.state === 'success') ? 'success' : m.group === 'field' || prob ? 'field' : 'progress';
          const reason = status === 'success' ? ((sv && sv.state === 'success' && sv.note) || (m.group === 'success' ? m.reason : '') || '') : status === 'field' ? (m.group === 'field' && m.reason) || prob || '' : '';
          return { id: x.id || '', serial: x.serial || '', unit: x.unit || '', amount: x.amount, problem: prob, status, reason, sdate: x.sdate || '' }; }) });
      }
      if (p === '/api/reasons' && method === 'GET') { const used = db.prepare("SELECT r, SUM(c) c FROM (SELECT reason r, COUNT(*) c FROM visits WHERE manual=0 AND reason IS NOT NULL AND reason<>'' GROUP BY reason UNION ALL SELECT note r, COUNT(*) c FROM shipment_status WHERE note IS NOT NULL AND note<>'' GROUP BY note) GROUP BY r ORDER BY c DESC").all().map((x) => x.r); return json(res, 200, { reasons: waterReasons().solved, field: waterReasons().field, all: reasonsFor('water'), legacy: [...new Set([...used, ...DEFAULT_REASONS])].slice(0, 30) }); }
      if (p === '/api/visit-set' && method === 'POST') {
        const b = await readBody(req); const serial = normDigits(String(b.serial || '')).trim(); if (!serial) return json(res, 400, { error: 'رقم العداد مطلوب' });
        const resolved = b.resolved === true || b.resolved === 'resolved'; if (resolved && !String(b.reason || '').trim()) return json(res, 400, { error: 'اختار سبب الحل' });
        try { setManual(serial, resolved, b.reason, user.email, b.note); } catch (e) { return json(res, e.code || 400, { error: e.message }); } return json(res, 200, { ok: true });
      }
      if (p === '/api/visit-undo' && method === 'POST') { const b = await readBody(req); try { undoManual(normDigits(String(b.serial || '')).trim()); } catch (e) { return json(res, e.code || 400, { error: e.message }); } return json(res, 200, { ok: true }); }
      if (p === '/api/visits' && method === 'GET') {
        const rows = visitsList();
        if (url.searchParams.get('format') === 'csv') {
          const lines = [['Meter Serial Number', 'Customer Units', 'Problem', 'Charges', 'Resolved', 'Visit date'], ...rows.map((x) => [x.serial, x.unit, x.problem, x.shipments, x.resolved === null ? '' : x.resolved ? 'resolved' : 'not resolved', x.visited])];
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="technician-visits.csv"', 'Cache-Control': 'no-store' });
          return res.end('\ufeff' + lines.map((r2) => r2.map(csvCell).join(',')).join('\r\n'));
        }
        const res_ = rows.filter((x) => x.resolved === true).length, un = rows.filter((x) => x.resolved === false).length;
        const dayQ = url.searchParams.get('day') || '';
        const rs = new Map(); const bump = (k, ser, n) => { const e = rs.get(k) || { reason: k, meters: 0, shipments: 0, _s: new Set() }; if (!e._s.has(ser)) { e._s.add(ser); e.meters++; } e.shipments += n; rs.set(k, e); };
        const dd = latestShipDate();
        for (const x of rows.filter((x) => x.resolved === true)) {
          if (x.manual && dd) { for (const t of db.prepare("SELECT COALESCE(NULLIF(TRIM(t.note),''),'غير محدد') k, COUNT(*) n FROM shipments s JOIN shipment_status t ON t.date=s.date AND t.id=s.id WHERE s.date=? AND s.serial=? AND t.state='success' AND (?='' OR COALESCE(t.resolved_at,?)=?) GROUP BY k").all(dd, x.serial, dayQ, x.visited, dayQ)) bump(t.k, x.serial, t.n); }
          else if (!dayQ || x.visited === dayQ) bump(x.reason || 'غير محدد', x.serial, x.shipments); }
        for (const e of rs.values()) delete e._s;
        const dm = new Map(); const dbump = (day, k, n) => { if (!day) return; const e = dm.get(day) || { day, meters: 0, shipments: 0 }; e[k] += n; dm.set(day, e); };
        for (const x of rows.filter((x) => x.resolved === true)) {
          if (x.manual && dd) { for (const t of db.prepare("SELECT COALESCE(t.resolved_at,?) day, COUNT(*) n FROM shipments s JOIN shipment_status t ON t.date=s.date AND t.id=s.id WHERE s.date=? AND s.serial=? AND t.state='success' GROUP BY day").all(x.visited, dd, x.serial)) { dbump(t.day, 'meters', 1); dbump(t.day, 'shipments', t.n); } }
          else { dbump(x.visited, 'meters', 1); dbump(x.visited, 'shipments', x.shipments); } }
        const days = [...dm.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
        return json(res, 200, { days, today: cairoDay(), reasons: [...rs.values()].sort((a, b) => b.shipments - a.shipments), total: rows.length, resolved: res_, unresolved: un, unknown: rows.length - res_ - un, shipments: rows.reduce((a, x) => a + x.shipments, 0), rows });
      }
      if (p === '/api/report.csv' && method === 'GET') {
        const d = url.searchParams.get('date') || ''; const row = db.prepare('SELECT json FROM reports WHERE date=?').get(d);
        if (!row) return json(res, 404, { error: 'مفيش تقرير بالتاريخ ده' });
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="report-${d.replace(/[^0-9-]/g, '')}.csv"`, 'Cache-Control': 'no-store' });
        return res.end(reportCsv(mergeTypes(JSON.parse(row.json))));
      }
      // the same daily report as a workbook, next to the CSV: one sheet per block
      if (p === '/api/report.xlsx' && method === 'GET') {
        const d = url.searchParams.get('date') || ''; const row = db.prepare('SELECT json FROM reports WHERE date=?').get(d);
        if (!row) return json(res, 404, { error: 'مفيش تقرير بالتاريخ ده' });
        const r = mergeTypes(JSON.parse(row.json));
        const LBL = { shipments: 'عدد الشحنات', meters: 'عدد العدادات', problemShipments: 'شحنات فيها مشكلة', problemMeters: 'عدادات فيها مشكلة', naShipments: 'بدون حالة (شحنات)', naMeters: 'بدون حالة (عدادات)', amount: 'إجمالي المبلغ', problemAmount: 'مبلغ الشحنات اللي فيها مشكلة' };
        const sum = Object.entries(r.totals || {}).map(([k, v]) => ({ 'البند': LBL[k] || k, 'القيمة': v }));
        sum.unshift({ 'البند': 'التاريخ', 'القيمة': r.date });
        const sheets = [
          { name: 'الإجمالي', cols: ['البند', 'القيمة'], rows: sum },
          { name: 'المشاكل', cols: ['المشكلة', 'عدادات', 'شحنات'], rows: (r.types || []).map((t) => ({ 'المشكلة': enProblem(t.raw || t.key), 'عدادات': t.meters, 'شحنات': t.shipments })) },
          { name: 'العمارات', cols: ['العمارة', 'شحنات', 'عدادات', 'شحنات فيها مشكلة'], rows: (r.buildings || []).map((b) => ({ 'العمارة': b.code, 'شحنات': b.shipments, 'عدادات': b.meters, 'شحنات فيها مشكلة': b.problem })) },
          { name: 'الساعات', cols: ['الساعة', 'شحنات', 'شحنات فيها مشكلة'], rows: (r.hours || []).map((x) => ({ 'الساعة': x.h, 'شحنات': x.shipments, 'شحنات فيها مشكلة': x.problem })) },
        ];
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="report-${d.replace(/[^0-9-]/g, '')}.xlsx"`, 'Cache-Control': 'no-store' });
        return res.end(xlsxBuffer(sheets));
      }
      if (p === '/api/problem-rows' && method === 'GET') {
        const d = url.searchParams.get('date') || ''; const pr = url.searchParams.get('problem') || '';
        const all = pr === '*'; const bld = url.searchParams.get('building') || '';
        let where = 'date=?'; const args = [d];
        if (bld) { where += ' AND instr(unit,?)>0'; args.push('-' + bld + '-'); } else if (!all) { where += ' AND problem=?'; args.push(pr); }
        const rows = db.prepare(`SELECT id,amount,serial,unit,problem,sdate FROM shipments WHERE ${where} ORDER BY (serial IS NULL OR serial=''), serial, id`).all(...args);
        const total = db.prepare('SELECT COUNT(*) c FROM shipments WHERE date=?').get(d).c;
        if (url.searchParams.get('format') === 'csv') {
          const lines = [['ID', 'Amount', 'Meter Serial Number', 'Customer Units', 'Problem', 'Date'], ...rows.map((r) => [r.id, r.amount, r.serial, r.unit, enProblem(r.problem), r.sdate])];
          res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${bld ? 'building-' + bld.replace(/[^A-Za-z0-9]/g, '') : all ? 'all-shipments' : 'problem'}-${d.replace(/[^0-9-]/g, '')}.csv"`, 'Cache-Control': 'no-store' });
          return res.end('\ufeff' + lines.map((r2) => r2.map(csvCell).join(',')).join('\r\n'));
        }
        return json(res, 200, { date: d, problem: pr, count: rows.length, meters: new Set(rows.map((r) => r.serial).filter(Boolean)).size, available: total > 0, rows });
      }
      // ---------- modem report: the meter-chat processor moved over from the Streamlit app, unchanged ----------
      // The processor file itself is copied as it was; it runs with the same five arguments the Streamlit page used and
      // keeps its own state in the same three workbooks (legacy reference, Meter reference, last report). Its saved
      // data lives under DATA_DIR so it survives a redeploy, and the page is gated by the per-person 'modem' section.
      const MODEM_DIR = path.join(DATA_DIR, 'modem'); fs.mkdirSync(MODEM_DIR, { recursive: true });
      const MODEM_LEGACY = path.join(MODEM_DIR, 'legacy_reference.xlsx');
      const MODEM_METER = path.join(MODEM_DIR, 'meter_reference.xlsx');
      const MODEM_LATEST = path.join(MODEM_DIR, 'latest_report.xlsx');
      const MODEM_PREV = path.join(MODEM_DIR, 'previous_upload.xlsx');
      const MODEM_WORK = path.join(MODEM_DIR, 'work'); fs.mkdirSync(MODEM_WORK, { recursive: true });
      const modemInfo = (f) => { try { const s = fs.statSync(f); return { bytes: s.size, at: new Date(s.mtimeMs).toISOString().slice(0, 16).replace('T', ' ') }; } catch { return null; } };
      if (p.startsWith('/api/modem')) {
        if (!hasSection(user, 'modem')) return json(res, 403, { error: 'الصفحة دي مش مفتوحة لحسابك. كلّم الأدمن.' });
        if (p === '/api/modem' && method === 'GET') return json(res, 200, { legacy: modemInfo(MODEM_LEGACY), meter: modemInfo(MODEM_METER), latest: modemInfo(MODEM_LATEST), previous: modemInfo(MODEM_PREV), running: !!(modemJobGlobal && !modemJobGlobal.done) });
        if (p === '/api/modem/upload' && method === 'POST') {
          const kind = String(url.searchParams.get('kind') || '');
          if (!['legacy', 'meter', 'previous', 'latest'].includes(kind)) return json(res, 400, { error: 'نوع ملف غلط' });
          const b = await readBody(req, 20_000_000); const buf = Buffer.from(String((b && b.b64) || '').replace(/^data:[^,]*,/, ''), 'base64');
          if (!buf.length) return json(res, 400, { error: 'الملف فاضي' });
          if (buf.slice(0, 2).toString('hex') !== '504b') return json(res, 400, { error: 'الملف لازم يكون Excel (xlsx)' });
          const dest = kind === 'legacy' ? MODEM_LEGACY : kind === 'meter' ? MODEM_METER : kind === 'latest' ? MODEM_LATEST : MODEM_PREV;
          fs.writeFileSync(dest, buf); audit(user.email, 'modem-upload', 'modem', kind, null, { bytes: buf.length, name: String((b && b.name) || '').slice(0, 120) });
          return json(res, 200, { ok: true, kind, info: modemInfo(dest) });
        }
        if (p === '/api/modem/run' && method === 'POST') {
          if (modemJobGlobal && !modemJobGlobal.done) return json(res, 429, { error: 'في تشغيل شغال دلوقتي، استنى يخلص' });
          const b = await readBody(req, 40_000_000); const chatText = String((b && b.chat) || '');
          if (!chatText.trim()) return json(res, 400, { error: 'ارفع تصدير الشات الأول' });
          if (!fs.existsSync(MODEM_LEGACY) || !fs.existsSync(MODEM_METER)) return json(res, 400, { error: 'ارفع ملفات المرجع الأول (legacy و Meter)' });
          const usePrevious = !!(b && b.use_previous) && fs.existsSync(MODEM_PREV);
          const useLatest = !(b && b.use_latest === false) && fs.existsSync(MODEM_LATEST);
          const previous = usePrevious ? MODEM_PREV : (useLatest ? MODEM_LATEST : null);
          const stamp = Date.now(); const inPath = path.join(MODEM_WORK, 'chat-' + stamp + '.txt'); const outPath = path.join(MODEM_WORK, 'Meter_Details_' + stamp + '.xlsx');
          fs.writeFileSync(inPath, chatText);
          const args = [path.join(__dirname, 'modem', 'modem_text_processor.py'), '--input', inPath, '--legacy', MODEM_LEGACY, '--meter', MODEM_METER, '--output', outPath];
          if (previous) args.push('--previous', previous);
          // Runs in the background: the processor takes a while on the 60k-row reference and the app must keep serving.
          modemJobGlobal = { started: new Date().toISOString().slice(0, 19).replace('T', ' '), done: false, ok: false, summary: null, error: null, previous: previous ? path.basename(previous) : null };
          const child = spawn('python3', args, { cwd: path.join(__dirname, 'modem'), env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }) });
          let outBuf = '', errBuf = '';
          child.stdout.on('data', (d) => { outBuf += d; if (outBuf.length > 4_000_000) outBuf = outBuf.slice(-2_000_000); });
          child.stderr.on('data', (d) => { errBuf += d; if (errBuf.length > 200_000) errBuf = errBuf.slice(-100_000); });
          const killT = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 900_000);
          child.on('error', (e) => { clearTimeout(killT); modemJobGlobal.done = true; modemJobGlobal.error = 'تعذر تشغيل المعالج: ' + e.message; });
          child.on('close', (code) => {
            clearTimeout(killT);
            try {
              if (code !== 0 || !fs.existsSync(outPath)) { modemJobGlobal.done = true; modemJobGlobal.error = 'المعالج رجع خطأ'; modemJobGlobal.detail = String(errBuf || outBuf || '').slice(-800); return; }
              fs.copyFileSync(outPath, MODEM_LATEST);
              const pick = (re) => { const m = re.exec(String(outBuf || '')); return m ? Number(m[1]) : null; };
              modemJobGlobal.summary = { meters: pick(/^Meter rows: (\d+)/m), new: pick(/^New daily meter rows: (\d+)/m), legacy_models: pick(/^New legacy models: (\d+)/m), legacy_rows: pick(/^New legacy meter rows: (\d+)/m), matched_ids: pick(/^Update Daily Report ID matches: (\d+)/m), missing_ids: pick(/^Update Daily Report IDs missing: (\d+)/m) };
              modemJobGlobal.ok = true; modemJobGlobal.done = true; modemJobGlobal.at = modemInfo(MODEM_LATEST) && modemInfo(MODEM_LATEST).at;
              audit(user.email, 'modem-run', 'modem', path.basename(outPath), null, Object.assign({ previous: modemJobGlobal.previous }, modemJobGlobal.summary));
            } catch (e) { modemJobGlobal.done = true; modemJobGlobal.error = 'تعذر حفظ التقرير: ' + e.message; }
            finally { try { fs.unlinkSync(inPath); } catch {} }
          });
          return json(res, 202, { started: true, previous: modemJobGlobal.previous });
        }
        if (p === '/api/modem/status' && method === 'GET') return json(res, 200, { job: modemJobGlobal, latest: modemInfo(MODEM_LATEST), running: !!(modemJobGlobal && !modemJobGlobal.done) });
        if (p === '/api/modem/download' && method === 'GET') {
          if (!fs.existsSync(MODEM_LATEST)) return json(res, 404, { error: 'مفيش تقرير جاهز بعد' });
          const buf = fs.readFileSync(MODEM_LATEST); const info = modemInfo(MODEM_LATEST) || {};
          res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Meter_Details_' + String(info.at || '').slice(0, 10) + '.xlsx"', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
          return res.end(buf);
        }
        return json(res, 404, { error: 'not found' });
      }
      // ----- admin only below -----
      if (user.role !== 'admin' && !(p.startsWith('/api/db/') && hasPerm(user, 'db'))) return json(res, 403, { error: 'admin only' });
      if (p === '/api/pull-requests' && method === 'GET') { db.exec("UPDATE pull_requests SET status='expired', done_at=CURRENT_TIMESTAMP WHERE status='pending' AND at < datetime('now','-30 minutes')"); return json(res, 200, { last: db.prepare('SELECT id, at, by_user, status, done_at, note FROM pull_requests ORDER BY id DESC LIMIT 1').get() || null }); }
      if (p === '/api/pull-requests' && method === 'POST') {
        db.exec("UPDATE pull_requests SET status='expired', done_at=CURRENT_TIMESTAMP WHERE status='pending' AND at < datetime('now','-30 minutes')");
        const ex = db.prepare("SELECT id FROM pull_requests WHERE status='pending' LIMIT 1").get(); if (ex) return json(res, 200, { ok: true, id: ex.id, already: true });
        const id = Number(db.prepare('INSERT INTO pull_requests(by_user) VALUES(?)').run(user.email).lastInsertRowid); audit(user.email, 'pull-request', 'pull', String(id), null, null); return json(res, 200, { ok: true, id });
      }
      if (p === '/api/proj-reason-add' && method === 'POST') {
        const b = await readBody(req); const pk = String(b.project || ''), kind = String(b.kind || ''), label = String(b.label || '').trim().slice(0, 80);
        if ((!ELEC_REASONS[pk] && pk !== 'water') || !['problem', 'solved'].includes(kind) || !label) return json(res, 400, { error: 'اكتب السبب' }); if (pk !== 'water' && /[\u0600-\u06FF]/.test(label)) return json(res, 400, { error: 'اكتب اسم السبب بالإنجليزي' });
        const ex = db.prepare('SELECT id, active FROM proj_reasons WHERE project=? AND kind=? AND label=?').get(pk, kind, label);
        if (ex) { if (ex.active) return json(res, 409, { error: 'السبب ده موجود' }); db.prepare('UPDATE proj_reasons SET active=1 WHERE id=?').run(ex.id); } else db.prepare('INSERT INTO proj_reasons(project,kind,label,sort) VALUES(?,?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM proj_reasons WHERE project=? AND kind=?))').run(pk, kind, label, pk, kind);
        audit(user.email, 'reason-add', 'proj-reason', pk + ':' + kind, null, { label }); return json(res, 200, { ok: true });
      }
      if (p === '/api/proj-reason-rename' && method === 'POST') {
        const b = await readBody(req); const id = Number(b.id), label = String(b.label || '').trim().slice(0, 80); const r = db.prepare('SELECT * FROM proj_reasons WHERE id=?').get(id);
        if (!r || !label) return json(res, 400, { error: 'اكتب الاسم الجديد' }); if (r.project !== 'water' && /[\u0600-\u06FF]/.test(label)) return json(res, 400, { error: 'اكتب اسم السبب بالإنجليزي' }); if (db.prepare('SELECT 1 FROM proj_reasons WHERE project=? AND kind=? AND label=? AND id<>?').get(r.project, r.kind, label, id)) return json(res, 409, { error: 'الاسم ده موجود' });
        db.prepare('UPDATE proj_reasons SET label=? WHERE id=?').run(label, id);
        if (r.project === 'water') db.prepare('UPDATE shipment_status SET note=? WHERE note=? AND state=?').run(label, r.label, r.kind === 'solved' ? 'success' : 'field'); else
        db.prepare(r.kind === 'problem' ? 'UPDATE proj_problems SET reason=? WHERE project=? AND reason=?' : 'UPDATE proj_problems SET solved_reason=? WHERE project=? AND solved_reason=?').run(label, r.project, r.label);
        audit(user.email, 'reason-rename', 'proj-reason', r.project + ':' + r.kind, { label: r.label }, { label }); return json(res, 200, { ok: true });
      }
      if (p === '/api/proj-reason-del' && method === 'POST') { // hides it from the lists; meters already using it keep their text
        const b = await readBody(req); const id = Number(b.id); const r = db.prepare('SELECT * FROM proj_reasons WHERE id=?').get(id); if (!r) return json(res, 404, { error: 'مش موجود' });
        db.prepare('UPDATE proj_reasons SET active=0 WHERE id=?').run(id); audit(user.email, 'reason-hide', 'proj-reason', r.project + ':' + r.kind, { label: r.label }, null); return json(res, 200, { ok: true });
      }
      if (p === '/api/db/tables' && method === 'GET') return json(res, 200, { tables: Object.keys(EXPORTS).map((k) => ({ name: k, rows: db.prepare('SELECT COUNT(*) c FROM (' + EXPORTS[k] + ')').get().c })), size: fs.statSync(path.join(DATA_DIR, 'app.db')).size });
      if (p === '/api/db/export' && method === 'GET') {
        const t = url.searchParams.get('table') || ''; if (!EXPORTS[t]) return json(res, 400, { error: 'unknown table' }); const rows = db.prepare(EXPORTS[t]).all(); const cols = rows.length ? Object.keys(rows[0]) : [];
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="xlabs-${t}.csv"`, 'Cache-Control': 'no-store' }); return res.end(csvOf(cols, rows));
      }
      if (p === '/api/db/xlsx' && method === 'GET') {
        const sheets = Object.keys(EXPORTS).map((k) => { const rows = db.prepare(EXPORTS[k]).all(); return { name: k, cols: rows.length ? Object.keys(rows[0]) : [], rows }; });
        res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="xlabs-database-${cairoDay()}.xlsx"`, 'Cache-Control': 'no-store' }); return res.end(xlsxBuffer(sheets));
      }
      if (p === '/api/db/backup-status' && method === 'GET') { const r = db.prepare("SELECT v FROM settings WHERE k='last_backup'").get(); return json(res, 200, { schema: db.prepare('SELECT MAX(version) v FROM schema_version').get().v, last: r ? JSON.parse(r.v) : null, files: fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).sort() : [] }); }
      if (p === '/api/db/backup-now' && method === 'POST') { try { return json(res, 200, runBackup()); } catch (e) { console.error('backup failed', e.message); return json(res, 500, { error: 'backup failed' }); } }
      // legacy wipe: the Legacy Modem data only (its modems and meters, the readings, the daily pull results and the
      // problem rows tied to them). Users, settings, config, the fleet id list and every project table stay untouched.
      // Without confirm it only reports the counts (dry run). It takes a fresh verified backup right before deleting.
      if (p === '/api/admin/legacy-wipe' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 2000);
        const TABLES = ['shipments', 'visits', 'water_problems', 'problem_map', 'shipment_status', 'reports', 'pulls'];
        const countOf = () => Object.fromEntries(TABLES.map((t) => { try { return [t, db.prepare('SELECT COUNT(*) n FROM "' + t + '"').get().n]; } catch { return [t, null]; } }));
        const before = countOf();
        if (!b || b.confirm !== 'wipe-legacy') return json(res, 200, { dry: true, tables: TABLES, before });
        let backup = null;
        try { backup = runBackup(); } catch (e) { return json(res, 500, { error: 'backup failed, nothing deleted', message: e.message, before }); }
        if (!backup || !backup.ok) return json(res, 500, { error: 'backup self-test failed, nothing deleted', backup, before });
        db.exec('BEGIN');
        try { for (const t of TABLES) db.exec('DELETE FROM "' + t + '"'); db.exec('COMMIT'); }
        catch (e) { db.exec('ROLLBACK'); return json(res, 500, { error: 'wipe failed and rolled back', message: e.message, before }); }
        const after = countOf();
        audit((currentUser(req) || {}).email || 'admin', 'legacy-wipe', 'db', TABLES.join(','), before, after);
        return json(res, 200, { ok: true, backup: { day: backup.day, bytes: backup.bytes, integrity: backup.integrity, mismatched: backup.mismatched }, before, after });
      }
      // put the seven project tables back from a verified backup that still holds rows, table by table, in one
      // transaction. The legacy fleet/night tables are never touched and stay empty. The source file is copied first.
      if (p === '/api/admin/project-restore' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 2000);
        const TABLES = ['shipments', 'visits', 'water_problems', 'problem_map', 'shipment_status', 'reports', 'pulls'];
        const countOf = () => Object.fromEntries(TABLES.map((t) => { try { return [t, db.prepare('SELECT COUNT(*) n FROM main."' + t + '"').get().n]; } catch { return [t, null]; } }));
        const before = countOf();
        const files = fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).map((f) => path.join(BACKUP_DIR, f)).sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs) : [];
        if (!files.length) return json(res, 500, { error: 'no backup file', before });
        let src = null, srcCount = 0;
        for (const f of files) {
          try { db.prepare('ATTACH DATABASE ? AS probe').run(f); const n = db.prepare('SELECT COUNT(*) n FROM probe.shipments').get().n; db.exec('DETACH DATABASE probe'); if (n > 0) { src = f; srcCount = n; break; } }
          catch (e) { try { db.exec('DETACH DATABASE probe'); } catch {} }
        }
        if (!src) return json(res, 500, { error: 'no backup holds project rows', files, before });
        if (!b || b.confirm !== 'restore-projects') return json(res, 200, { dry: true, source: src, source_shipments: srcCount, tables: TABLES, before });
        const keep = src.replace(/\.db$/, '') + '.kept-' + Date.now() + '.db';
        try { fs.copyFileSync(src, keep); } catch (e) { return json(res, 500, { error: 'could not copy the backup, nothing changed', message: e.message }); }
        db.prepare('ATTACH DATABASE ? AS bak').run(src);
        try {
          db.exec('BEGIN');
          for (const t of TABLES) { db.exec('DELETE FROM main."' + t + '"'); db.exec('INSERT INTO main."' + t + '" SELECT * FROM bak."' + t + '"'); }
          db.exec('COMMIT');
        } catch (e) { try { db.exec('ROLLBACK'); } catch {} try { db.exec('DETACH DATABASE bak'); } catch {} return json(res, 500, { error: 'restore failed and rolled back', message: e.message, before }); }
        try { db.exec('DETACH DATABASE bak'); } catch {}
        const after = countOf();
        audit((currentUser(req) || {}).email || 'admin', 'project-restore', 'db', path.basename(src), before, after);
        return json(res, 200, { ok: true, source: src, copy: keep, before, after });
      }
      // one-time download ticket for a backup file, so the file can be pulled off the volume from outside the browser.
      if (p === '/api/admin/download-ticket' && method === 'POST') {
        if ((currentUser(req) || {}).role !== 'admin') return json(res, 403, { error: 'admin only' });
        const b = await readBody(req, 2000);
        if (b && b.list) return json(res, 200, { dir: BACKUP_DIR, files: fs.existsSync(BACKUP_DIR) ? fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).map((f) => ({ f, bytes: fs.statSync(path.join(BACKUP_DIR, f)).size })) : [] });
        const name = String((b && b.name) || '');
        if (!/^[A-Za-z0-9._-]+\.db$/.test(name)) return json(res, 400, { error: 'bad name' });
        const fp = path.join(BACKUP_DIR, name);
        if (!fs.existsSync(fp)) return json(res, 404, { error: 'not found' });
        const t = crypto.randomBytes(24).toString('hex');
        DL_TICKETS.set(t, { fp, exp: Date.now() + 15 * 60_000 });
        return json(res, 200, { ticket: t, name, bytes: fs.statSync(fp).size, expires_in: 900 });
      }
      if (p === '/api/db/backup' && method === 'GET') { const buf = cleanBackup(); res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="xlabs-charts-${cairoDay()}.db"`, 'Cache-Control': 'no-store' }); return res.end(buf); }
      if (p === '/api/meter-history' && method === 'GET') {
        const sr = normDigits(String(url.searchParams.get('serial') || '')).trim(); if (!sr) return json(res, 400, { error: 'رقم العداد مطلوب' });
        const au = db.prepare("SELECT id, at, actor, action, old, new FROM audit WHERE entity='meter' AND key=? ORDER BY id DESC").all(sr); const rc = db.prepare('SELECT id, tx, amount, recharged, docstatus, first_seen, last_seen, gone FROM recharges WHERE serial=? ORDER BY tx DESC').all(sr);
        const ev = db.prepare('SELECT at, rid, event, old, new FROM recharge_events WHERE serial=? ORDER BY id DESC').all(sr); return json(res, 200, { serial: sr, state: meterState(sr), edits: au, recharges: rc, recharge_events: ev });
      }
      if (p === '/api/job-key' && method === 'GET') return json(res, 200, { set: !!db.prepare("SELECT 1 FROM settings WHERE k='job_key_hash'").get() });
      if (p === '/api/job-key' && method === 'POST') {
        const key = crypto.randomBytes(24).toString('hex'); db.prepare("INSERT INTO settings(k,v) VALUES('job_key_hash',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(crypto.createHash('sha256').update(key).digest('hex'));
        return json(res, 200, { key });
      }
      if (p === '/api/ingest-key' && method === 'GET') return json(res, 200, { set: !!db.prepare("SELECT 1 FROM settings WHERE k='ingest_key_hash'").get() });
      if (p === '/api/ingest-key' && method === 'POST') {
        const key = crypto.randomBytes(24).toString('hex'); db.prepare("INSERT INTO settings(k,v) VALUES('ingest_key_hash',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(crypto.createHash('sha256').update(key).digest('hex'));
        return json(res, 200, { key });
      }
      if (p === '/api/users' && method === 'GET') return json(res, 200, { users: db.prepare('SELECT id,email,name,role,created,photo,lang,perms,projects FROM users ORDER BY id').all() });
      if (p === '/api/users' && method === 'POST') {
        const b = await readBody(req); const nm = String(b.name || '').trim().slice(0, 80); const pw = normDigits(String(b.password || '')).trim();
        if (nm.length < 2 || pw.length < 8) return json(res, 400, { error: 'الاسم (حرفين على الأقل) وباسورد 8 حروف على الأقل' });
        const role = b.role === 'admin' ? 'admin' : 'viewer';
        // viewers need no email: store a unique internal placeholder; they log in by name
        let email = String(b.email || '').toLowerCase().trim();
        if (email && !/^\S+@\S+\.\S+$/.test(email)) return json(res, 400, { error: 'الإيميل مش صحيح (أو سيبه فاضي)' });
        const all = db.prepare('SELECT email,name FROM users').all();
        if (all.some((x) => (x.name && normName(x.name) === normName(nm)) || x.email === nm.toLowerCase() || (email && x.email === email))) return json(res, 400, { error: 'الاسم ده مستخدم' });
        if (!email) email = 'u' + crypto.randomBytes(6).toString('hex') + '@users.local';
        const pv = b.projects === 0 || b.projects === false ? 0 : 1;
        try { db.prepare('INSERT INTO users(email,name,role,pass,pw_set,lang,projects) VALUES(?,?,?,?,1,\'en\',?)').run(email, nm, role, hashPass(pw), pv); } catch { return json(res, 400, { error: 'الاسم ده مستخدم' }); }
        audit(user.email, 'user-create', 'user', String(nm), null, { name: nm, role, projects: pv }); // never the password
        return json(res, 200, { ok: true });
      }
      const m = p.match(/^\/api\/users\/(\d+)$/);
      if (m && method === 'PUT') {
        const b = await readBody(req); const id = Number(m[1]); const tgt0 = db.prepare('SELECT name, email, role, perms, lang FROM users WHERE id=?').get(id) || {}; const tlabel = String(tgt0.name || tgt0.email || id);
        if (b.password) { if (String(b.password).length < 8) return json(res, 400, { error: 'الباسورد 8 حروف على الأقل' }); db.prepare('UPDATE users SET pass=? WHERE id=?').run(hashPass(String(b.password)), id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); audit(user.email, 'user-password-change', 'user', tlabel, null, { changed: true }); }
        if (b.name !== undefined) {
          const nm = String(b.name || '').trim().slice(0, 80); if (nm.length < 2) return json(res, 400, { error: 'الاسم حرفين على الأقل' });
          if (db.prepare('SELECT id,email,name FROM users').all().some((x) => x.id !== id && ((x.name && normName(x.name) === normName(nm)) || x.email === nm.toLowerCase()))) return json(res, 400, { error: 'الاسم ده مستخدم' });
          db.prepare('UPDATE users SET name=? WHERE id=?').run(nm, id);
          audit(user.email, 'user-rename', 'user', tlabel, { name: tgt0.name }, { name: nm });
        }
        if (b.lang !== undefined) { if (!['ar', 'en'].includes(b.lang)) return json(res, 400, { error: 'لغة غلط' }); db.prepare('UPDATE users SET lang=? WHERE id=?').run(b.lang, id); }
        if (b.perms !== undefined) { const ok = SECTIONS; const v = (Array.isArray(b.perms) ? b.perms : []).filter((x) => ok.includes(x)); db.prepare('UPDATE users SET perms=? WHERE id=?').run(v.join(','), id); audit(user.email, 'user-perms', 'user', tlabel, { perms: tgt0.perms || '' }, { perms: v.join(',') }); }
        if (b.projects !== undefined) { const pv = b.projects === 0 || b.projects === false || b.projects === '0' ? 0 : 1; db.prepare('UPDATE users SET projects=? WHERE id=?').run(pv, id); audit(user.email, 'user-projects', 'user', tlabel, { projects: tgt0.projects == null ? 1 : tgt0.projects }, { projects: pv }); }
        if (b.role) { if (id === user.id && b.role !== 'admin') return json(res, 400, { error: 'مينفعش تشيل الأدمن من نفسك' }); db.prepare('UPDATE users SET role=? WHERE id=?').run(b.role === 'admin' ? 'admin' : 'viewer', id); audit(user.email, 'user-role', 'user', tlabel, { role: tgt0.role }, { role: b.role === 'admin' ? 'admin' : 'viewer' }); }
        return json(res, 200, { ok: true });
      }
      if (m && method === 'DELETE') { const id = Number(m[1]); if (id === user.id) return json(res, 400, { error: 'مينفعش تمسح نفسك' }); const tg = db.prepare('SELECT name, email, role FROM users WHERE id=?').get(id); db.prepare('DELETE FROM sessions WHERE user_id=?').run(id); db.prepare('DELETE FROM users WHERE id=?').run(id); if (tg) audit(user.email, 'user-delete', 'user', String(tg.name || tg.email), { name: tg.name, role: tg.role }, null); return json(res, 200, { ok: true }); }
      return json(res, 404, { error: 'not found' });
    } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
  }
  // static
  const file = p === '/' ? '/index.html' : p; const full = path.join(__dirname, 'public', path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
  if (!full.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  const ext = path.extname(full); const st = fs.statSync(full); let ent = STATIC.get(full);
  if (!ent || ent.mtime !== st.mtimeMs) {
    let raw = fs.readFileSync(full); if (path.basename(full) === 'index.html') raw = Buffer.from(raw.toString('utf8').replace(/(\/(?:app|theme|i18n)\.(?:js|css))"/g, '$1?v=' + BUILD + '"'));
    const comp = ['.html', '.js', '.css', '.svg'].includes(ext) && raw.length > 800;
    ent = { mtime: st.mtimeMs, raw, gz: comp ? zlib.gzipSync(raw, { level: 9 }) : null, br: comp ? zlib.brotliCompressSync(raw) : null, etag: '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) + '"' }; STATIC.set(full, ent);
  }
  // app.js/app.css/theme.css are requested with ?v=<build> (index.html adds it), so they can be cached for a long time safely
  const cc = ext === '.woff2' ? 'public, max-age=2592000, immutable' : url.searchParams.has('v') && ['.js', '.css'].includes(ext) ? 'public, max-age=31536000, immutable' : ext === '.png' ? 'public, max-age=86400' : 'no-cache';
  const hdr = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Cache-Control': cc, ETag: ent.etag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === ent.etag) { res.writeHead(304, hdr); return res.end(); }
  const ae = String(req.headers['accept-encoding'] || ''); let body = ent.raw;
  if (ent.br && /\bbr\b/.test(ae)) { hdr['Content-Encoding'] = 'br'; body = ent.br; } else if (ent.gz && /\bgzip\b/.test(ae)) { hdr['Content-Encoding'] = 'gzip'; body = ent.gz; }
  hdr['Content-Length'] = body.length; res.writeHead(200, hdr); return res.end(body);
}
runMigrations();
bootstrap();
loadDetailSeeds();
purgeOld();
setInterval(purgeOld, 3600_000).unref();
backupIfDue();
setInterval(backupIfDue, 3600_000).unref();
setInterval(() => { try { db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now()); } catch (e) { console.error('session purge failed', e.message); } }, 3600_000).unref();
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
function securityHeaders(req, res) {
  res.setHeader('Content-Security-Policy', CSP); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin');
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=15552000');
}
// the modem report run lives for the whole process, so a page reload still sees the run it started
let modemJobGlobal = null;
const server = http.createServer((req, res) => { securityHeaders(req, res); handle(req, res).catch((e) => { console.error(e); if (!res.headersSent) json(res, 500, { error: 'server error' }); }); }).listen(PORT, () => console.log('listening on', PORT));

// Graceful shutdown: stop taking requests, let running ones finish, close the database cleanly (Railway sends SIGTERM on every deploy).
let stopping = false;
function shutdown(sig) {
  if (stopping) return; stopping = true; console.log(sig + ' received, shutting down');
  const force = setTimeout(() => { console.error('forced exit'); process.exit(1); }, 8000); force.unref();
  server.close(() => { try { db.close(); } catch (e) { console.error('db close failed', e.message); } process.exit(0); });
  if (server.closeIdleConnections) server.closeIdleConnections();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e && e.stack || e));
process.on('uncaughtException', (e) => { console.error('uncaughtException', e && e.stack || e); shutdown('uncaughtException'); });
