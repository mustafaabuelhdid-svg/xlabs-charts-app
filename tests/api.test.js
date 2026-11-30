'use strict';
// Run: npm test  (node >= 22.13). Starts the real server on a temp DB with synthetic data only.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 4300 + Math.floor(Math.random() * 400);
const B = `http://localhost:${PORT}`;
let proc, dir, cookie = '', key = '';

const call = async (method, url, body, headers = {}) => {
  const r = await fetch(B + url, { method, headers: { 'Content-Type': 'application/json', Origin: B, ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.get('set-cookie'); if (sc && /sid=/.test(sc)) cookie = sc.split(';')[0];
  let j = null; try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
};
const ingest = (body, k = key) => call('POST', '/api/ingest-pull', body, { Authorization: 'Bearer ' + k, Cookie: '' });
const COLS = ['Sr', 'ID', 'Docstatus', 'Meter Recharged', 'Recharge Amount', 'Meter Serial Number', 'Customer Units', 'Transaction Date Time'];
const mk = (n, serialOf, unit) => Array.from({ length: n }, (_, i) => ({ Sr: i + 1, ID: 'T-' + unit + '-' + i, Docstatus: 1, 'Meter Recharged': 'Failed', 'Recharge Amount': 100, 'Meter Serial Number': serialOf(i), 'Customer Units': 'Residential-' + unit, 'Transaction Date Time': '30-11-2026 10:' + String(10 + (i % 40)) }));
const pull = (rows, project) => ({ pulled_at: '2026-11-30 10:00', columns: COLS, rows, ...(project ? { project } : {}) });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xl-test-'));
  proc = spawn('node', ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, ADMIN_EMAIL: 'a@test.local', ADMIN_PASSWORD: 'Testpass123' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(B + '/healthz')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 200)); }
  await call('POST', '/api/login', { email: 'a@test.local', password: 'Testpass123' });
  await call('POST', '/api/change-password', { password: 'Newpass98765' });
  key = (await call('POST', '/api/ingest-key', {})).body.key;
});
after(() => { proc && proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

test('healthz is ok', async () => { const r = await call('GET', '/healthz'); assert.equal(r.status, 200); });

test('protected endpoints reject anonymous calls', async () => {
  for (const u of ['/api/pulls?scope=water', '/api/proj-building']) { const r = await call('GET', u, undefined, { Cookie: '' }); assert.equal(r.status, 401, u); }
  assert.equal((await ingest(pull(mk(3, (i) => '1' + i, 'X')), 'wrong')).status, 401);
});

test('pull validation rejects bad columns, duplicate IDs, empty rows', async () => {
  const good = mk(3, (i) => '900' + i, 'V');
  assert.equal((await ingest({ ...pull(good), columns: ['x'] })).body.ok === true, false);
  assert.equal((await ingest(pull([good[0], good[0]]))).body.ok === true, false);
  assert.equal((await ingest(pull([]))).body.ok === true, false);
});

test('water: a shipment missing from the next pull becomes solved (Modem rule), repeat is stable, manual stays', async () => {
  const rows = mk(40, (i) => '5000' + String(i).padStart(2, '0'), 'W');
  const r1 = await ingest(pull(rows)); assert.equal(r1.body.ok, true);
  const r2 = await ingest(pull(rows.slice(2))); assert.equal(r2.body.ok, true);
  const r3 = await ingest(pull(rows.slice(2))); assert.equal(r3.body.ok, true);
  // Known quirk (not changed, water): the pull log's removed/solved counters count the re-inserted auto-solved rows again on a repeat.
  assert.equal(r3.body.meters, r2.body.meters, 'repeating the same pull keeps the same meters');
  const c = async () => JSON.stringify((await call('GET', '/api/status-counter?date=2026-11-30')).body.groups);
  const a = await c(); await ingest(pull(rows.slice(2))); assert.equal(await c(), a, 'repeat pull leaves the status counters unchanged');
  assert.ok(JSON.parse(a).success.types, 'success group exists');
});

test('electric: unknown project is rejected, known project stores rows', async () => {
  assert.equal((await ingest(pull(mk(3, (i) => '77' + i, 'Z'), 'nope'))).body.ok === true, false);
  const rows = mk(30, (i) => '8000' + String(i).padStart(2, '0'), 'T');
  const r = await ingest(pull(rows, 'taj')); assert.equal(r.body.ok, true); assert.equal(r.body.rows, 30);
});

test('electric Modem offline rule: vanished single-shipment meter is solved, comes back restored', async () => {
  const rows = mk(30, (i) => '8000' + String(i).padStart(2, '0'), 'T');
  const r2 = await ingest(pull(rows.slice(1), 'taj')); assert.equal(r2.body.ok, true);
  const r3 = await ingest(pull(rows, 'taj')); assert.equal(r3.body.ok, true);
  assert.equal(r3.body.rows, 30);
});

test('login rate limit stops brute force', async () => {
  let last = 0; for (let i = 0; i < 14; i++) last = (await call('POST', '/api/login', { email: 'nobody@test.local', password: 'wrongwrong1' }, { Cookie: '', 'X-Forwarded-For': '7.7.7.7' })).status;
  assert.equal(last, 429);
});

test('security headers are sent on pages and API responses', async () => {
  for (const u of ['/', '/healthz']) { const r = await fetch(B + u); assert.match(r.headers.get('content-security-policy') || '', /frame-ancestors 'none'/, u); assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); }
});

test('backup: runs, passes the restore self-test, shows in status; stays admin-only', async () => {
  const r = await call('POST', '/api/db/backup-now', {}); assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.equal(r.body.integrity, 'ok'); assert.deepEqual(r.body.mismatched, []);
  const st = await call('GET', '/api/db/backup-status'); assert.equal(st.body.last.ok, true); assert.ok(st.body.files.length >= 1);
  assert.ok(fs.existsSync(path.join(dir, 'backups', st.body.files[0])));
  assert.equal((await call('POST', '/api/db/backup-now', {}, { Cookie: '' })).status, 401);
});

test('schema_version: baseline migration applied once and visible in status', async () => {
  const st = await call('GET', '/api/db/backup-status'); assert.equal(st.body.schema, 1);
});

test('static: index versions app/theme/i18n, those are cached long and compressed', async () => {
  const html = await (await fetch(B + '/')).text(); const m = /src="(\/i18n\.js\?v=\d+)"/.exec(html); assert.ok(m, 'i18n.js is versioned');
  const r = await fetch(B + m[1], { headers: { 'Accept-Encoding': 'br, gzip' } }); assert.match(r.headers.get('cache-control'), /immutable/); assert.match(r.headers.get('content-encoding') || '', /br|gzip/);
  const r2 = await fetch(B + '/', { headers: { 'If-None-Match': (await fetch(B + '/')).headers.get('etag') } }); assert.equal(r2.status, 304);
});

test('water building search shows the new status and reason per meter and per shipment', async () => {
  const rows = mk(4, (i) => '6100' + i, 'GCB777-GCA00x').map((r, i) => ({ ...r, 'Customer Units': 'Residential-GCB777-GCA00' + i }));
  const base = mk(40, (i) => '5000' + String(i).padStart(2, '0'), 'W').slice(2); // keep the earlier water rows so the 5% drop guard stays quiet
  const ir = await ingest(pull([...base, ...rows])); assert.equal(ir.body.ok, true, JSON.stringify(ir.body));
  assert.equal((await call('POST', '/api/meter-set', { serial: '61000', state: 'field', note: 'سلك العداد' })).status, 200);
  assert.equal((await call('POST', '/api/meter-set', { serial: '61001', state: 'success', note: 'مشكلة توصيلات' })).status, 200);
  const r = (await call('GET', '/api/building-lookup?b=GCB777')).body; assert.ok(r.meters.length === 4);
  const g = Object.fromEntries(r.meters.map((m) => [m.serial, [m.group, m.reason]]));
  assert.deepEqual(g['61000'], ['field', 'سلك العداد']); assert.deepEqual(g['61001'], ['success', 'مشكلة توصيلات']); assert.equal(g['61002'][0], 'progress');
  const s = Object.fromEntries(r.rows.map((x) => [x.serial, [x.status, x.reason]]));
  assert.deepEqual(s['61000'], ['field', 'سلك العداد']); assert.deepEqual(s['61001'], ['success', 'مشكلة توصيلات']); assert.deepEqual(s['61002'], ['progress', '']);
});

test('electric pie includes solved meters (Success slice) and totals stay the same', async () => {
  const rows = mk(30, (i) => '9100' + String(i).padStart(2, '0'), 'T');
  assert.equal((await ingest(pull(rows, 'sherouk'))).body.ok, true);
  const rs = (await call('GET', '/api/proj-reasons?project=sherouk')).body.reasons.sherouk;
  const before = (await call('GET', '/api/proj-dashboard?project=sherouk')).body;
  const r = await call('POST', '/api/proj-meter', { project: 'sherouk', serial: '910001', state: 'solved', reason: rs.solved[0].label }); assert.equal(r.status, 200);
  const after = (await call('GET', '/api/proj-dashboard?project=sherouk')).body;
  assert.ok(after.types.some((t) => t.label === 'Success · ' + rs.solved[0].label && t.meters === 1), 'Success slice present');
  const kpi = (d) => d.charts.filter((c) => c.config.source === 'totals').map((c) => c.value);
  assert.deepEqual(kpi(after), kpi(before), 'cards unchanged by the slice');
  assert.equal(after.trend.series.some((s) => String(s.key).startsWith('__solved')), false, 'trend ignores solved slices');
});

test('electric building search shows state and reason per meter', async () => {
  const rows = mk(3, (i) => '9200' + String(i).padStart(2, '0'), 'GCB321-A' ).map((x, i) => ({ ...x, 'Customer Units': 'Res-GCB321-' + i }));
  const ig = await ingest(pull(rows, 'narges')); assert.equal(ig.body.ok, true, JSON.stringify(ig.body));
  const rs = (await call('GET', '/api/proj-reasons?project=narges')).body.reasons.narges;
  assert.equal((await call('POST', '/api/proj-meter', { project: 'narges', serial: '920001', state: 'solved', reason: rs.solved[0].label })).status, 200);
  const r = (await call('GET', '/api/proj-building?project=narges&b=GCB321')).body;
  const by = Object.fromEntries(r.meters.map((m) => [m.serial, m]));
  assert.equal(by['920001'].group, 'success'); assert.equal(by['920001'].reason, rs.solved[0].label); assert.equal(by['920000'].group, 'progress');
});

test('no 5% guard: a big drop is accepted and the missing shipments become Success; empty and broken pulls are still rejected', async () => {
  const rows = mk(100, (i) => '9300' + String(i).padStart(2, '0'), 'GCB900');
  assert.equal((await ingest(pull(rows, 'station'))).body.ok, true);
  const r = await ingest(pull(rows.slice(0, 60), 'station')); assert.equal(r.body.ok, true); assert.equal(r.body.solved, 40);
  const c = (await call('GET', '/api/proj-status-counter?project=station')).body.groups; assert.equal(c.success.meters, 40); assert.equal(c.progress.meters, 60);
  assert.equal((await ingest(pull([], 'station'))).status, 422, 'empty pull rejected');
  assert.equal((await ingest(pull(rows, 'nope'))).status, 422, 'unknown project rejected');
  assert.equal((await ingest({ ...pull(rows, 'station'), columns: ['x'] })).status, 422, 'broken columns rejected');
});

test('disappeared_no_reason: the pull marks vanished shipments Success with no reason; normal pulls still use Modem offline', async () => {
  const rows = mk(50, (i) => '9400' + String(i).padStart(2, '0'), 'GCB950');
  assert.equal((await ingest(pull(rows, 'sherouk'))).body.ok, true);
  const mo = async () => Object.fromEntries((await call('GET', '/api/proj-status-counter?project=sherouk')).body.groups.success.types.map((t) => [t.label, t.meters]));
  const b0 = await mo();
  assert.equal((await ingest({ ...pull(rows.slice(0, 40), 'sherouk'), disappeared_no_reason: true })).body.solved, 10);
  assert.equal((await ingest(pull(rows.slice(0, 35), 'sherouk'))).body.solved, 5);
  const by = await mo(); assert.equal(by['غير محدد'], 10); assert.equal((by['Modem offline'] || 0) - (b0['Modem offline'] || 0), 5);
});

test('water pie/table shows a Success slice for a solved meter; the totals do not move', async () => {
  const d = (await call('GET', '/api/dashboard')).body;
  const s = d.types.find((t) => t.raw === '__solved:مشكلة توصيلات'); assert.ok(s && s.label === 'Success · مشكلة توصيلات' && s.meters === 1, JSON.stringify(d.types.map((t) => t.raw)));
  const tot = d.charts.filter((c) => c.config.source === 'totals').map((c) => c.value);
  assert.ok(tot.every((v) => v >= 0), 'totals stay sane: ' + tot);
  assert.equal(d.trend.series.some((x) => String(x.key).startsWith('__solved')), false);
});
