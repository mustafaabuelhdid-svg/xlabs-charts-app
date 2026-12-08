'use strict';
const test = require('node:test'), assert = require('node:assert'), fs = require('fs');
const N = require('./wa_normalize');
const G = '120363000000000000@g.us';
const ctx = { groupJid: G, names: { '201001112223': 'Aboneema' } };
const base = (o) => Object.assign({ key: { remoteJid: G, id: 'ID1', participant: '201001112223@s.whatsapp.net' }, messageTimestamp: 1796669040, pushName: 'push' }, o);

test('plain text becomes a line append_pull understands, in Cairo time, with the saved name', () => {
  const r = N.toRecords(base({ message: { conversation: 'مودم 1450 عمارة 508\n10416016' } }), ctx);
  assert.equal(r.length, 1);
  assert.equal(r[0].kind, 'msg'); assert.equal(r[0].who, 'Aboneema');
  assert.match(r[0].pre, /^\[12\/7\/2026, \d{1,2}:\d{2} (AM|PM)\] Aboneema: $/);
  assert.equal(r[0].txt, 'مودم 1450 عمارة 508\n10416016');
});
test('Cairo time is used, not UTC: 2026-12-07 19:24 UTC is 9:24 PM in Cairo (UTC+2)', () => {
  assert.equal(N.cairoPre(Date.UTC(2026, 11, 7, 19, 24) / 1000, 'A'), '[12/7/2026, 9:24 PM] A: ');
  assert.equal(N.cairoPre(Date.UTC(2026, 11, 7, 22, 30) / 1000, 'A'), '[12/8/2026, 12:30 AM] A: ');
});
test('falls back to the push name, and a colon in a name cannot break the header', () => {
  const m = base({ message: { conversation: 'x' }, pushName: 'Ali: Site', key: { remoteJid: G, id: 'I2', participant: '2099@s.whatsapp.net' } });
  assert.equal(N.toRecords(m, ctx)[0].who, 'Ali Site');
});
test('other groups and chats are ignored', () => {
  assert.deepEqual(N.toRecords(base({ key: { remoteJid: 'other@g.us', id: 'Z' }, message: { conversation: 'x' } }), ctx), []);
});
test('extended text, wrapped (disappearing) and caption messages are read', () => {
  assert.equal(N.toRecords(base({ message: { extendedTextMessage: { text: 'a' } } }), ctx)[0].txt, 'a');
  assert.equal(N.toRecords(base({ message: { ephemeralMessage: { message: { conversation: 'b' } } } }), ctx)[0].txt, 'b');
  assert.equal(N.toRecords(base({ message: { imageMessage: { caption: 'c' } } }), ctx)[0].txt, 'c');
});
test('media without text and system events produce nothing', () => {
  assert.deepEqual(N.toRecords(base({ message: { imageMessage: {} } }), ctx), []);
  assert.deepEqual(N.toRecords(base({ message: { protocolMessage: { type: 5, key: { id: 'X' } } } }), ctx), []);
  assert.deepEqual(N.toRecords({ key: { remoteJid: G, id: 'q' } }, ctx), []);
});
test('an edit points at the original id and carries the new text', () => {
  for (const type of [14, 'MESSAGE_EDIT']) {
    const r = N.toRecords(base({ key: { remoteJid: G, id: 'EDITEVT' }, message: { protocolMessage: { type, key: { id: 'ID1' }, editedMessage: { conversation: 'new text' } } } }), ctx);
    assert.deepEqual(r.map((x) => [x.kind, x.id, x.txt]), [['edit', 'ID1', 'new text']]);
  }
});
test('a delete points at the original id', () => {
  for (const type of [0, 'REVOKE']) {
    const r = N.toRecords(base({ key: { remoteJid: G, id: 'DELEVT' }, message: { protocolMessage: { type, key: { id: 'ID1' } } } }), ctx);
    assert.deepEqual(r.map((x) => [x.kind, x.id]), [['revoke', 'ID1']]);
  }
});
test('Long-like timestamps work', () => {
  assert.equal(N.seconds({ toNumber: () => 5 }), 5); assert.equal(N.seconds('7'), 7);
});
test('the listener can only read: no send, reply, react, delete or read-receipt call exists in it', () => {
  const src = fs.readFileSync(__dirname + '/wa_listener.js', 'utf8');
  for (const bad of ['sendMessage', 'readMessages', 'sendPresenceUpdate', 'relayMessage', 'groupParticipantsUpdate', 'chatModify', 'updateBlockStatus'])
    assert.ok(!src.includes(bad), bad + ' must not appear in wa_listener.js');
});
