'use strict';
/*
 * wa_events.js - one JSON line per edit or delete of a group message, for the pipeline to read.
 *
 * The listener appends to this file; nothing here sends anything.
 * Append-only, one object per line, exactly five fields:
 *   {"id":"<id of the message that was edited/deleted>","post_time":<epoch seconds or null>,
 *    "event_time":<epoch seconds>,"kind":"edit"|"delete","text":"<new text>"}
 *   text is the new text for an edit, "" for a delete.
 *   post_time is when the edited/deleted message was posted; null when the listener has never
 *   seen that message (it was posted before the listener started and is not in the spool).
 *   event_time is when the listener saw the edit/delete.
 */
const fs = require('fs');

const KIND = { edit: 'edit', revoke: 'delete' };

function eventLine(rec, postTime, nowMs) {
  const kind = rec && KIND[rec.kind];
  if (!kind) return null;
  const ms = nowMs == null ? Date.now() : nowMs;
  const post = postTime == null || postTime === '' ? null : Number(postTime);
  return JSON.stringify({
    id: String((rec && rec.id) || ''),
    post_time: Number.isFinite(post) && post > 0 ? post : null,
    event_time: Math.floor(ms / 1000),
    kind,
    text: kind === 'edit' ? String((rec && rec.txt) || '') : ''
  }) + '\n';
}

function appendEvent(file, rec, postTime, nowMs) {
  const line = eventLine(rec, postTime, nowMs);
  if (!line) return null;
  const fd = fs.openSync(file, 'a');
  try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return line;
}

module.exports = { eventLine, appendEvent };
