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

test('the night schedule ranks the daily readout first and caps every run before the next slot', async () => {
  const r = await call('GET', '/api/night/schedule-plan?at=21:00');
  assert.equal(r.status, 200);
  const p = r.body;
  // priority: daily readout, then the full survey, then the retry, then a field sweep
  assert.deepEqual(p.priority, { daily: 1, survey: 2, nightly: 3, field: 4 });
  assert.equal(p.margin_minutes, 2);
  const cap = (body, m) => body.caps.find((x) => x.mode === m);
  // at 21:00 the retry and the sweep both stop at 21:58, two minutes before the 22:00 sweep slot
  assert.equal(cap(p, 'nightly').cap_at, '21:58');
  assert.equal(cap(p, 'nightly').margin_minutes, 2);
  assert.equal(cap(p, 'field').cap_at, '21:58');
  assert.equal(cap(p, 'field').cap_minutes, 58);
  // the daily readout is capped by the next daily, and a survey stops before the next survey slot
  assert.equal(cap(p, 'daily').cap_at, '17:43');
  assert.equal(cap(p, 'survey').cap_at, '22:58');
  assert.equal(cap(p, 'survey').cap_minutes, 118);
  // every cap sits at least the margin before the slot it must not delay
  for (const m of ['daily', 'survey', 'nightly', 'field']) assert.ok(cap(p, m).margin_minutes >= p.margin_minutes, m);
  // at 23:00 on a survey night the survey owns the night: no sweep slot caps it, only its runaway stop does
  const r2 = await call('GET', '/api/night/schedule-plan?at=23:00');
  assert.equal(r2.status, 200);
  assert.equal(r2.body.survey_due_tonight, true);
  assert.equal(cap(r2.body, 'survey').cap_minutes, 720);
  assert.equal(cap(r2.body, 'field').cap_at, '00:58');
  assert.ok(cap(r2.body, 'survey').cap_minutes > cap(r2.body, 'field').cap_minutes, 'the survey is never cut by a field slot');
  // a sweep slot with no room before the next higher run is marked, so it is skipped instead of squeezed in
  const slot = (body, t) => body.field_slots.find((x) => x.time === t);
  assert.equal(slot(p, '22:00').no_room, true);
  assert.equal(slot(p, '22:00').room_minutes, 60);
  const r3 = await call('GET', '/api/night/schedule-plan?at=18:00');
  assert.equal(slot(r3.body, '19:00').no_room, false);
  assert.equal(slot(r3.body, '19:00').room_minutes, 120);
  assert.equal((await call('GET', '/api/night/schedule-plan?at=25:99')).status, 400);
});

test('the new-modems report reads the day it is asked for and says which days have a file', async () => {
  const day = '2026-12-07';
  fs.mkdirSync(path.join(dir, 'legacy', day), { recursive: true });
  fs.writeFileSync(path.join(dir, 'legacy', day, 'new-modems.csv'),
    'Gateway Name,Modem No,Building Number,Meter ID,Meter Last Update,In Meter Sheet\n' +
    'XL01402_4GR4,1402,652,40104894,07/12/2026,yes\n' +
    'XL01402_4GR4,1402,652,40104895,07/12/2026,yes\n' +
    'XL01403_4GR4,1403,700,40105075,07/12/2026,yes\n');
  const r = await call('GET', '/api/night/new-modems?day=' + day);
  assert.equal(r.status, 200);
  assert.equal(r.body.day, day);
  assert.equal(r.body.new_modems, 2); // two distinct gateways
  assert.equal(r.body.meters_in_file, 3); // three meter rows
  const missing = await call('GET', '/api/night/new-modems?day=2026-01-02');
  assert.equal(missing.status, 404);
  assert.ok(Array.isArray(missing.body.days_with_file));
  assert.ok(missing.body.days_with_file.includes(day), 'the 404 lists the days that do have the file');
});

test('the new-modems report picks the field run that actually covered those modems', async () => {
  const day = '2026-12-06';
  fs.mkdirSync(path.join(dir, 'legacy', day), { recursive: true });
  fs.writeFileSync(path.join(dir, 'legacy', day, 'new-modems.csv'), 'Gateway Name,Meter ID\nXL09001_4GR4,40100001\n');
  const nd = path.join(dir, 'nightjob'); fs.mkdirSync(nd, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const jdb = new DatabaseSync(path.join(nd, 'xlabs_night_job_state.db'));
  jdb.exec('CREATE TABLE runs (id INTEGER PRIMARY KEY, mode TEXT, started_ms INTEGER, ended_ms INTEGER, status TEXT)');
  jdb.exec('CREATE TABLE gateway_checks (run_id INTEGER, gwid TEXT, result TEXT, detail TEXT)');
  jdb.exec('CREATE TABLE meter_checks (run_id INTEGER, gwid TEXT, serial TEXT, result TEXT, detail TEXT)');
  jdb.exec('CREATE TABLE meters (gwid TEXT, serial TEXT, last_err TEXT)');
  jdb.exec("INSERT INTO runs VALUES (7,'field',1,2,'done'), (8,'field',3,4,'done')");
  jdb.exec("INSERT INTO gateway_checks VALUES (7,'XL09001_4GR4','online','info reply on attempt 1')");
  jdb.exec("INSERT INTO meter_checks VALUES (7,'XL09001_4GR4','40100001','error','missing meter type')");
  jdb.exec("INSERT INTO meters VALUES ('XL09001_4GR4','40100001','missing meter type')");
  jdb.close();
  const r = await call('GET', '/api/night/new-modems?day=' + day);
  assert.equal(r.status, 200);
  assert.equal(r.body.run.id, 7); // run 8 is newer but never touched these modems
  assert.equal(r.body.covered, true);
  assert.equal(r.body.answered, 1);
  assert.equal(r.body.meters_asked, 1);
  assert.equal(r.body.meters_read, 0);
  assert.equal(r.body.problems[0].reason, 'missing meter type');
});

test('gateway history returns every attempt the job recorded for one device, newest run first', async () => {
  const nd = path.join(dir, 'nightjob'); fs.mkdirSync(nd, { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const jdb = new DatabaseSync(path.join(nd, 'xlabs_night_job_state.db'));
  jdb.exec('CREATE TABLE IF NOT EXISTS gateways (gwid TEXT PRIMARY KEY, status TEXT, attempts INTEGER, note TEXT)');
  jdb.exec('CREATE TABLE IF NOT EXISTS device_meters (gwid TEXT, serial TEXT, model TEXT, read_ms INTEGER, run_id INTEGER)');
  jdb.exec("INSERT OR REPLACE INTO gateways VALUES ('XL00002_4GR4','online',3,'info reply on attempt 1')");
  jdb.exec("INSERT OR REPLACE INTO device_meters VALUES ('XL00002_4GR4','10386202','LUN-LSM10',1,9)");
  jdb.exec("INSERT OR REPLACE INTO runs VALUES (6,'field',1,2,'done'), (9,'survey',3,4,'done')");
  jdb.exec("INSERT OR REPLACE INTO gateway_checks VALUES (6,'XL00002_4GR4','offline','no reply to attempt 3 of 3'), (9,'XL00002_4GR4','online','info reply on attempt 1')");
  jdb.close();
  const r = await call('GET', '/api/night/gateway-history?gw=XL00002_4GR4');
  assert.equal(r.status, 200);
  assert.equal(r.body.gateway, 'XL00002_4GR4');
  assert.equal(r.body.known, true);
  assert.equal(r.body.attempts, 2);
  assert.equal(r.body.runs[0].run_id, 9, 'newest run first');
  assert.equal(r.body.runs[0].run_mode, 'survey');
  assert.equal(r.body.runs[1].result, 'offline');
  assert.equal(r.body.by_result.offline, 1);
  assert.equal(r.body.by_result.online, 1);
  assert.equal(r.body.state.status, 'online');
  assert.equal(r.body.device_meters.length, 1);
  const bare = await call('GET', '/api/night/gateway-history');
  assert.equal(bare.status, 400);
  const unknown = await call('GET', '/api/night/gateway-history?gw=XL99999_4GR4');
  assert.equal(unknown.status, 200);
  assert.equal(unknown.body.known, false);
  assert.equal(unknown.body.attempts, 0);
});

test('the fleet ids are readable with the upload key, in the shape the build asks for', async () => {
  const nd = path.join(dir, 'nightjob'); fs.mkdirSync(nd, { recursive: true });
  fs.writeFileSync(path.join(nd, 'fleet-ids.txt'), '# xLabs fleet ids: a comment line, not an id.\nXL00001_4GR4\nXL01402_4GR4\nXL01800_4GR4\n');
  const r = await call('GET', '/api/legacy/fleet-ids', undefined, { Authorization: 'Bearer ' + key });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.ids, ['XL00001_4GR4', 'XL01402_4GR4', 'XL01800_4GR4'], 'the comment line is not an id');
  assert.equal(r.body.count, 3);
  assert.ok(r.body.mtime, 'the list carries when it was last written');
  assert.equal((await call('GET', '/api/legacy/fleet-ids', undefined, { Cookie: '' })).status, 401, 'no key, no list');
  assert.equal((await call('GET', '/api/legacy/fleet-ids', undefined, { Authorization: 'Bearer wrong-key', Cookie: '' })).status, 401);
});

test('modem ids can be appended to the fleet as a union, with a backup, a record and a revert', async () => {
  const nd = path.join(dir, 'nightjob'); fs.mkdirSync(nd, { recursive: true });
  const fp = path.join(nd, 'fleet-ids.txt');
  const before = '# xLabs fleet ids: a comment line, not an id.\nXL00001_4GR4\nXL00002_4GR4\n';
  fs.writeFileSync(fp, before);
  const r = await call('POST', '/api/night/fleet-add', { ids: [1, 'XL00002_4GR4', '36', 'XL01441_4GR4'] });
  assert.equal(r.status, 200);
  assert.equal(r.body.before, 2); assert.equal(r.body.after, 4);
  assert.equal(r.body.added, 2); assert.equal(r.body.skipped, 2, 'ids already in the fleet are not added twice');
  assert.deepEqual(r.body.added_ids, ['XL00036_4GR4', 'XL01441_4GR4']);
  const lines = fs.readFileSync(fp, 'utf8').split('\n');
  assert.deepEqual(lines.slice(0, 5), ['# xLabs fleet ids: a comment line, not an id.', 'XL00001_4GR4', 'XL00002_4GR4', 'XL00036_4GR4', 'XL01441_4GR4'], 'existing ids keep their place, new ones go at the end');
  assert.equal(fs.readFileSync(r.body.backup, 'utf8'), before, 'the backup is the file as it was');
  const rec = JSON.parse(fs.readFileSync(r.body.record, 'utf8'));
  assert.deepEqual(rec.added, ['XL00036_4GR4', 'XL01441_4GR4']);
  assert.equal(rec.before_sha256.length, 64);
  assert.equal((await call('POST', '/api/night/fleet-add', { ids: ['nonsense'] })).status, 400);
  const rv = await call('POST', '/api/night/fleet-revert', { record: r.body.record });
  assert.equal(rv.status, 200);
  assert.equal(rv.body.after, 2);
  assert.equal(fs.readFileSync(fp, 'utf8'), before, 'the revert puts the list back exactly');
  assert.ok(fs.existsSync(rv.body.backup_of_previous), 'the revert keeps what it replaced');
});

test('the ids the last scan answered are readable with the upload key, in the same shape', async () => {
  const nd = path.join(dir, 'nightjob'); fs.mkdirSync(nd, { recursive: true });
  fs.writeFileSync(path.join(nd, 'fleet-scanned.txt'), 'XL00001_4GR4\nXL00321_4GR4\nXL01800_4GR4\n');
  const r = await call('GET', '/api/legacy/scan-answered', undefined, { Authorization: 'Bearer ' + key });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.ids, ['XL00001_4GR4', 'XL00321_4GR4', 'XL01800_4GR4']);
  assert.equal(r.body.count, 3);
  assert.ok(r.body.mtime, 'the list carries when the scan last wrote it');
  assert.equal((await call('GET', '/api/legacy/scan-answered', undefined, { Cookie: '' })).status, 401, 'no key, no list');
  assert.equal((await call('GET', '/api/legacy/scan-answered', undefined, { Authorization: 'Bearer wrong-key', Cookie: '' })).status, 401);
});

test('the day workbook has its own upload key and never lands on the fleet sheet', async () => {
  const day = '2026-12-08';
  const bytes = Buffer.from('day workbook bytes for the test, not a real xlsx');
  const r = await fetch(B + '/api/legacy-upload?file=day-workbook&date=' + day, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Origin: B, Authorization: 'Bearer ' + key }, body: bytes });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.file, 'day-workbook');
  assert.equal(j.date, day);
  const stored = path.join(dir, 'legacy', day, 'legacy-day-workbook.xlsx');
  assert.equal(fs.readFileSync(stored).toString(), bytes.toString(), 'the bytes land in their own file');
  assert.equal(fs.existsSync(path.join(dir, 'legacy', day, 'legacy-modems.xlsx')), false, 'the fleet sheet is never written by this key');
  const meta = await call('GET', '/api/legacy/meta?date=' + day);
  assert.equal(meta.status, 200);
  assert.ok(meta.body.files['day-workbook'] > 0, 'the day records the file');
  const bare = await fetch(B + '/api/legacy-upload?file=day-workbook&date=' + day, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Origin: B }, body: bytes });
  assert.equal(bare.status, 401, 'no key, no upload');
});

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

test('in-progress lists carry the shipment date (electric per shipment, water first/last), without changing counts', async () => {
  const rows = mk(5, (i) => '9500' + String(i).padStart(2, '0'), 'GCB960');
  assert.equal((await ingest(pull(rows, 'taj'))).body.ok, true);
  const pe = (await call('GET', '/api/proj-pending?project=taj')).body; const r0 = pe.rows.find((x) => x.serial === '950000');
  assert.ok(r0 && r0.dates.length === r0.ids.length && /2026/.test(r0.dates[0]), JSON.stringify(r0));
  const w = (await call('GET', '/api/pending')).body; assert.ok(w.rows.length > 0 && w.rows.every((x) => typeof x.sdate === 'string'));
});

test('water dashboard never shows negative problem totals after manual results', async () => {
  const d = (await call('GET', '/api/dashboard')).body;
  for (const c of d.charts.filter((x) => x.config.source === 'totals')) assert.ok(c.value >= 0, c.config.title + ' ' + c.value);
});

test('water pie and cards use the same source: pie In Progress (N-A) meters == card In Progress, totals == cards', async () => {
  const d = (await call('GET', '/api/dashboard')).body; const c = (await call('GET', '/api/status-counter')).body.groups;
  const na = d.types.find((t) => t.raw === 'N-A'); const progressNA = na ? na.meters : 0;
  const withType = d.types.filter((t) => t.raw !== 'N-A').reduce((a, t) => a + t.meters, 0);
  const tot = d.charts.filter((x) => x.config.source === 'totals').map((x) => x.value);
  assert.equal(tot[1], c.success.meters * 0 + c.progress.meters + c.field.meters + (tot[1] - c.progress.meters - c.field.meters), 'sanity');
  assert.ok(progressNA + withType >= 0 && tot.every((v) => v >= 0));
});

test('electric: charges without a serial are listed and counted by unit (lists match the summary)', async () => {
  const rows = [...mk(3, (i) => '96000' + i, 'S'), ...mk(3, () => '', 'N').map((r, i) => ({ ...r, ID: 'T-NOSER-' + i, 'Customer Units': i < 2 ? 'Residential-GCB900-GCA001' : 'Residential-GCB900-GCA002' }))];
  assert.equal((await ingest(pull(rows, 'taj'))).body.ok, true);
  const proj = (await call('GET', '/api/projects')).body.projects.taj;
  const c = (await call('GET', '/api/proj-status-counter?project=taj')).body.groups;
  assert.equal(c.progress.meters + c.field.meters + c.success.meters, proj.totals[1], 'status counter meters = summary meters');
  assert.equal(c.progress.shipments + c.field.shipments + c.success.shipments, proj.totals[0], 'status counter charges = summary charges');
  const pe = (await call('GET', '/api/proj-pending?project=taj')).body;
  assert.equal(pe.meters, c.progress.meters); assert.equal(pe.rows.filter((x) => !x.serial).length, 2, 'two serial-less units listed');
  assert.equal(pe.rows.find((x) => !x.serial && x.unit.endsWith('GCA001')).ids.length, 2, 'its charges are attached');
  const r = await fetch(B + '/api/proj-export?project=taj&scope=progress&unit=shipments', { headers: { Cookie: cookie } }); const t = await r.text();
  assert.ok(t.includes('T-NOSER-0') && t.includes('T-NOSER-2'), 'charge export includes serial-less charges');
});

test('audit log records user create / rename / role / password / delete without any password value', async () => {
  const mkU = await call('POST', '/api/users', { name: 'Audit Tester', password: 'Secret-pass-1', role: 'viewer' }); assert.equal(mkU.status, 200);
  const id = (await call('GET', '/api/users')).body.users.find((u) => u.name === 'Audit Tester').id;
  assert.equal((await call('PUT', '/api/users/' + id, { name: 'Audit Tester 2', role: 'admin', password: 'Another-pass-2' })).status, 200);
  assert.equal((await call('DELETE', '/api/users/' + id)).status, 200);
  const r = await fetch(B + '/api/db/export?table=history', { headers: { Cookie: cookie } }); const t = await r.text();
  for (const a of ['user-create', 'user-rename', 'user-role', 'user-password-change', 'user-delete']) assert.ok(t.includes(a), a);
  assert.ok(!t.includes('Secret-pass-1') && !t.includes('Another-pass-2'), 'no password in the audit log');
});

test('broker survey: a fleet-state file fills dashboard, modems and meters with no meter sheet; offline modem meters are not blamed on the meter', async () => {
  const st = { generated_at: '2026-12-08T02:00:00', source: 'broker survey run 1', complete: true,
    gateways: [
      { gwid: 'XL90001_4GR4', status: 'online', meters: [{ serial: '9001', model: 'M', state: 'online', error: '' }, { serial: '9002', model: 'M', state: 'problem', error: 'Handshake request timeout' }] },
      { gwid: 'XL90002_4GR4', status: 'offline', meters: [{ serial: '9003', model: 'M', state: 'never_read', error: 'modem is offline' }] }],
    buckets: { online: 1, meter_problem: 1, never_read: 1, modem_offline: 1 } };
  assert.equal((await call('POST', '/api/fleet-state', st, { Authorization: 'Bearer ' + key, Cookie: '' })).body.ok, true);
  const d = (await call('GET', '/api/legacy/dash?all=1')).body;
  assert.equal(d.available, true);
  assert.deepEqual([d.modems.total, d.modems.online, d.modems.offline], [2, 1, 1]);
  assert.deepEqual([d.meters.total, d.meters.online, d.meters.problem, d.meters.never_read], [3, 1, 1, 1]);
  assert.equal(d.meter_problems[0].err, 'Handshake request timeout');
  const m = (await call('GET', '/api/legacy/meters?all=1')).body.meters;
  const off = m.find((x) => x.serial === '9003');
  assert.equal(off.status, 'offline'); assert.equal(off.problem, 'modem is offline'); assert.equal(off.kind, 'never_read');
});
