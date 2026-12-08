'use strict';
/*
 * wa_normalize.js - turns a message event from the linked-device client into the same
 * {id, pre, txt} line the browser pull produced, so append_pull.py takes it unchanged.
 * Pure functions, no network. Read-only: nothing here sends anything.
 *
 * kinds written to the spool:
 *   msg     a new text message                 {kind, id, ts, who, pre, txt}
 *   edit    the sender edited message `id`     {kind, id, ts, txt}
 *   revoke  the sender deleted message `id`    {kind, id, ts}
 */
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'documentWithCaptionMessage', 'editedMessage'];
const DELETED_TEXT = 'تم حذف هذه الرسالة';

function unwrap(m) {
  let cur = m;
  for (let i = 0; i < 6 && cur; i++) {
    let next = null;
    for (const w of WRAPPERS) if (cur[w] && cur[w].message) { next = cur[w].message; break; }
    if (!next) break;
    cur = next;
  }
  return cur;
}

function textOf(c) {
  if (!c) return '';
  return c.conversation || (c.extendedTextMessage && c.extendedTextMessage.text) ||
    (c.imageMessage && c.imageMessage.caption) || (c.videoMessage && c.videoMessage.caption) ||
    (c.documentMessage && c.documentMessage.caption) || '';
}

function seconds(ts) {
  if (ts && typeof ts === 'object' && typeof ts.toNumber === 'function') return ts.toNumber();
  return Number(ts) || 0;
}

const FMT = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: '2-digit', hour12: true });
function cairoPre(tsSeconds, who) {
  const p = {};
  for (const x of FMT.formatToParts(new Date(tsSeconds * 1000))) p[x.type] = x.value;
  return '[' + p.month + '/' + p.day + '/' + p.year + ', ' + p.hour + ':' + p.minute + ' ' + String(p.dayPeriod).toUpperCase() + '] ' + who + ': ';
}

function senderName(msg, names) {
  const phone = String((msg.key && msg.key.participant) || '').split('@')[0].split(':')[0];
  const n = (names && phone && names[phone]) || msg.pushName || phone || 'Unknown';
  return String(n).replace(/:/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Unknown';
}

const isType = (t, num, name) => t === num || t === name;

function toRecords(msg, ctx) {
  if (!msg || !msg.key || !msg.message) return [];
  if (ctx.groupJid && msg.key.remoteJid !== ctx.groupJid) return [];
  const ts = seconds(msg.messageTimestamp);
  const c = unwrap(msg.message);
  if (!c) return [];
  const proto = c.protocolMessage;
  if (proto) {
    const target = proto.key && proto.key.id;
    if (!target) return [];
    if (isType(proto.type, 0, 'REVOKE')) return [{ kind: 'revoke', id: target, ts }];
    if (isType(proto.type, 14, 'MESSAGE_EDIT')) {
      const txt = textOf(unwrap(proto.editedMessage));
      return txt ? [{ kind: 'edit', id: target, ts, txt }] : [];
    }
    return [];
  }
  const txt = textOf(c);
  if (!txt || !msg.key.id) return [];
  const who = senderName(msg, ctx.names);
  return [{ kind: 'msg', id: msg.key.id, ts, who, pre: cairoPre(ts, who), txt }];
}

module.exports = { toRecords, cairoPre, unwrap, textOf, seconds, DELETED_TEXT };
