'use strict';
/* The edit/delete event file: one JSON line per event, exactly five fields, append-only. */
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-events-'));
process.env.PIPELINE_TMP = tmp; // before the listener is loaded: it reads the path at require time

const E = require('./wa_events');
const N = require('./wa_normalize');
const L = require('./wa_listener');

const G = '120363000000000000@g.us';
const ctx = { groupJid: G, names: {} };
const P = '201001112223@s.whatsapp.net';
const T0 = 1796669040;
const wrap = (id, ts, message) => ({ key: { remoteJid: G, id, participant: P }, messageTimestamp: ts, message });
const msg = (id, ts, text) => wrap(id, ts, { conversation: text });
const edit = (target, ts, text) => wrap('EV' + target, ts, { protocolMessage: { type: 14, key: { id: target }, editedMessage: { conversation: text } } });
const del = (target, ts) => wrap('EV' + target, ts, { protocolMessage: { type: 0, key: { id: target } } });
const recs = (m) => N.toRecords(m, ctx);
const lines = () => (fs.existsSync(L.EVENTS) ? fs.readFileSync(L.EVENTS, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : []);

test('the listener writes the events file next to the spool', () => {
  assert.equal(L.EVENTS, path.join(tmp, 'wa_events.jsonl'));
  assert.equal(path.dirname(L.EVENTS), path.dirname(L.SPOOL));
});

test('a normal message writes no event line, but is remembered for post_time', () => {
  const r = recs(msg('M1', T0, 'مودم 1450 عمارة 508'));
  assert.equal(r.length, 1);
  L.noteEvent(r[0]);
  assert.equal(lines().length, 0);
  assert.equal(L.postedAt.get('M1'), T0);
});

test('an edit writes exactly id, post_time, event_time, kind, text', () => {
  const r = recs(edit('M1', T0 + 600, 'مودم 1450 عمارة 509'));
  assert.deepEqual(r.map((x) => x.kind), ['edit']);
  L.noteEvent(r[0]);
  const all = lines();
  assert.equal(all.length, 1);
  const e = all[0];
  assert.deepEqual(Object.keys(e), ['id', 'post_time', 'event_time', 'kind', 'text']);
  assert.equal(e.id, 'M1');
  assert.equal(e.post_time, T0);          // when the message was posted, not when it was edited
  assert.equal(e.kind, 'edit');
  assert.equal(e.text, 'مودم 1450 عمارة 509');
  assert.ok(Math.abs(e.event_time - Math.floor(Date.now() / 1000)) <= 5);
});

test('a delete is kind "delete" with empty text, and still carries post_time', () => {
  L.noteEvent(recs(del('M1', T0 + 900))[0]);
  const e = lines()[1];
  assert.equal(e.id, 'M1'); assert.equal(e.kind, 'delete'); assert.equal(e.text, '');
  assert.equal(e.post_time, T0);
});

test('post_time is null when the listener never saw the original message', () => {
  L.noteEvent(recs(del('NEVER-SEEN', T0 + 60))[0]);
  const e = lines()[2];
  assert.equal(e.id, 'NEVER-SEEN'); assert.equal(e.post_time, null); assert.equal(e.kind, 'delete');
});

test('append-only: each event adds one line and never rewrites an earlier one', () => {
  const before = fs.readFileSync(L.EVENTS, 'utf8');
  L.noteEvent(recs(edit('NEVER-SEEN', T0 + 120, 'x'))[0]);
  const after = fs.readFileSync(L.EVENTS, 'utf8');
  assert.ok(after.startsWith(before));
  assert.equal(lines().length, 4);
  assert.equal(lines()[3].post_time, null);
});

test('an unrelated protocol message writes nothing', () => {
  const r = recs(wrap('X', T0, { protocolMessage: { type: 5, key: { id: 'M1' } } }));
  assert.deepEqual(r, []);
  assert.equal(lines().length, 4);
});

test('eventLine refuses anything that is not an edit or a delete', () => {
  assert.equal(E.eventLine({ kind: 'msg', id: 'M1' }, T0), null);
  assert.equal(E.eventLine(null, T0), null);
});

test('the spool is written exactly as before, and seeding reads it back', () => {
  L.spool({ kind: 'msg', id: 'S1', ts: T0, who: 'A', pre: '[12/7/2026, 9:24 PM] A: ', txt: 'hi' });
  const s = JSON.parse(fs.readFileSync(L.SPOOL, 'utf8').split('\n')[0]);
  assert.deepEqual(Object.keys(s), ['kind', 'id', 'ts', 'who', 'pre', 'txt']);
  L.postedAt.delete('S1');
  L.seedPosted();
  assert.equal(L.postedAt.get('S1'), T0);
});
