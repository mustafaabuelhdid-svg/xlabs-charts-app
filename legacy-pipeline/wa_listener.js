'use strict';
/*
 * wa_listener.js - read-only listener for the "Legacy Modem" group, as a linked device (no browser).
 * Run it all the time (systemd, pm2 or a container). It appends every message of that one group to
 * $PIPELINE_TMP/wa_spool.jsonl and writes a heartbeat file the cycle checks before it trusts the spool.
 * Every edit or delete of a group message is also appended to $PIPELINE_TMP/wa_events.jsonl
 * (one JSON line: id, post_time, event_time, kind edit|delete, text) by wa_events.js.
 *
 *   npm install @whiskeysockets/baileys qrcode-terminal      (once; pin the version it records)
 *   node wa_listener.js --list-groups     show the group names this number is in
 *   node wa_listener.js                   run (first time it prints a QR code: scan it with the SEPARATE number's phone)
 *
 * Env: WA_AUTH_DIR (session, default ~/.wa-auth), WA_GROUP_NAME (default "Legacy Modem") or WA_GROUP_JID,
 *      WA_NAMES_FILE (optional json {"2010...": "Display name"}), PIPELINE_TMP (default /tmp).
 * It never sends, replies, reacts, deletes or sends read receipts. test_wa_normalize.js checks that.
 */
const fs = require('fs'), path = require('path'), os = require('os');
const N = require('./wa_normalize');
const E = require('./wa_events');

const TMP = process.env.PIPELINE_TMP || '/tmp';
const SPOOL = path.join(TMP, 'wa_spool.jsonl');
const EVENTS = path.join(TMP, 'wa_events.jsonl');
const HB = path.join(TMP, 'wa_listener.heartbeat');
const AUTH = process.env.WA_AUTH_DIR || path.join(os.homedir(), '.wa-auth');
const GROUP_NAME = process.env.WA_GROUP_NAME || 'Legacy Modem';
let GROUP_JID = process.env.WA_GROUP_JID || '';
const LIST = process.argv.includes('--list-groups');
let NAMES = {};
try { if (process.env.WA_NAMES_FILE) NAMES = JSON.parse(fs.readFileSync(process.env.WA_NAMES_FILE, 'utf8')); } catch (e) { console.error('names file:', e.message); }

let state = { connected: false, group_ok: false, last_message_at: null };
const beat = () => { try { fs.writeFileSync(HB + '.tmp', JSON.stringify(Object.assign({ at: Date.now() }, state))); fs.renameSync(HB + '.tmp', HB); } catch {} };
{ const t = setInterval(beat, 30000); if (t.unref) t.unref(); }

function spool(rec) {
  const fd = fs.openSync(SPOOL, 'a');
  try { fs.writeSync(fd, JSON.stringify(rec) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

// when each message was posted, so an edit/delete line can carry post_time
const postedAt = new Map();
function seedPosted() {
  try {
    const st = fs.statSync(SPOOL);
    if (!st.size || st.size > 64 * 1024 * 1024) return;
    for (const line of fs.readFileSync(SPOOL, 'utf8').split('\n')) {
      if (!line) continue;
      try { const r = JSON.parse(line); if (r && r.kind === 'msg' && r.id) postedAt.set(r.id, r.ts); } catch {}
    }
  } catch {}
}
const noteEvent = (rec) => {
  if (!rec) return;
  if (rec.kind === 'msg') { if (rec.id) postedAt.set(rec.id, rec.ts); return; }
  if (rec.kind === 'edit' || rec.kind === 'revoke') E.appendEvent(EVENTS, rec, postedAt.get(rec.id));
};

async function start() {
  const mod = await import('@whiskeysockets/baileys');
  const makeWASocket = (mod.default && mod.default.default) || mod.default || mod.makeWASocket;
  const { useMultiFileAuthState, DisconnectReason } = mod;
  let qrcode = null; try { qrcode = require('qrcode-terminal'); } catch {}
  let logger; try { logger = require('pino')({ level: 'silent' }); } catch {}
  const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH);
  const sock = makeWASocket(Object.assign({ auth, browser: ['xLabs reader', 'Chrome', '1.0'],
    markOnlineOnConnect: false, syncFullHistory: false }, logger ? { logger } : {}));
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u) => {
    if (u.qr && qrcode) qrcode.generate(u.qr, { small: true });
    if (u.connection === 'open') {
      state.connected = true;
      try {
        const groups = await sock.groupFetchAllParticipating();
        if (LIST) { Object.values(groups).forEach((g) => console.log(g.id, '|', g.subject)); process.exit(0); }
        if (!GROUP_JID) { const g = Object.values(groups).find((x) => x.subject === GROUP_NAME); GROUP_JID = g ? g.id : ''; }
        state.group_ok = !!GROUP_JID;
        console.log(GROUP_JID ? 'listening to ' + GROUP_NAME + ' (' + GROUP_JID + ')' : 'group "' + GROUP_NAME + '" not found: run --list-groups');
      } catch (e) { console.error('group lookup failed:', e.message); }
      beat();
    }
    if (u.connection === 'close') {
      state.connected = false; beat();
      const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output && u.lastDisconnect.error.output.statusCode;
      if (code === (DisconnectReason && DisconnectReason.loggedOut)) { console.error('logged out: link the number again'); process.exit(7); }
      setTimeout(() => start().catch((e) => console.error('restart failed:', e.message)), 5000);
    }
  });
  sock.ev.on('messages.upsert', ({ messages }) => {
    if (!GROUP_JID) return;
    for (const m of messages || []) {
      for (const rec of N.toRecords(m, { groupJid: GROUP_JID, names: NAMES })) { noteEvent(rec); spool(rec); state.last_message_at = Date.now(); }
    }
  });
  // Edits and deletes also reach a linked device as a messages.update (the message itself, or a
  // protocolMessage inside it). Those go to the events file only; the spool is unchanged.
  sock.ev.on('messages.update', (updates) => {
    if (!GROUP_JID) return;
    for (const u of updates || []) {
      const key = u && u.key;
      if (!key || key.remoteJid !== GROUP_JID || !u.update || !u.update.message) continue;
      let recs = [];
      try { recs = N.toRecords({ key, message: u.update.message, messageTimestamp: u.update.messageTimestamp }, { groupJid: GROUP_JID, names: NAMES }); } catch {}
      for (const rec of recs) if (rec.kind === 'edit' || rec.kind === 'revoke') E.appendEvent(EVENTS, rec, postedAt.get(rec.id));
    }
  });
}
module.exports = { noteEvent, postedAt, spool, seedPosted, EVENTS, SPOOL };

if (require.main === module) {
  seedPosted();
  start().catch((e) => { console.error(e); process.exit(1); });
}
