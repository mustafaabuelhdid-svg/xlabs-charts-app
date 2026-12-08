#!/usr/bin/env python3
"""fleet_sync.py - the fleet list takes the modems the chat sends, without anyone retyping them.

A modem id in this list is our own record. This never writes to a device: it only reads the text the chat
leaves behind and appends the ids that are new to our own fleet list.

What it reads (`--inbox`, repeatable, a file or a folder of .txt/.csv/.md):

  - free text, such as a WhatsApp message pasted into a file. Only a token that carries the XL prefix counts
    (XL00265_4GR4, XL00265, XL 265). A bare number never counts here: in a chat message a bare number can be
    a meter serial, a unit number or a phone number, and a wrong id in the fleet list is work for someone.
  - a csv with a gateway column ("gateway name", "gateway", "gwid"). There a bare number does count, the same
    way the admin route /api/night/fleet-add accepts one.

What it does to the list, and what it never does:

  - union only: an id already there is left exactly where it is, a new id is appended at the end
  - nothing is ever removed and nothing is reordered, so a modem with no meters can never fall out of the list
    by being empty; it stays and is asked again every day
  - without --apply nothing is written at all: the plan is printed and the run may still use it
  - with --apply: a full backup of the list is written first, then the list, then a record naming the backup,
    the counts and the sha256 before and after, so the change can be put back

Usage:
  python3 fleet_sync.py --inbox chat/2026-12-08.txt                 # plan only, writes nothing
  python3 fleet_sync.py --inbox /data/legacy/2026-12-08 --apply      # merge and keep a backup + record
  python3 fleet_sync.py --inbox a.txt --inbox b.csv --fleet fleet-ids.txt --json
"""
import argparse
import csv
import hashlib
import io
import json
import os
import re
import sys
from datetime import datetime, timezone

FLEET_FILE = 'fleet-ids.txt'
TEXT_SUFFIXES = ('.txt', '.csv', '.md')
GATEWAY_HEADERS = ('gateway name', 'gateway', 'gwid', 'gateway id', 'modem', 'modem id')

# XL00265, XL 265, XL00265_4GR4. The prefix is required in free text; see ids_from_text.
XL_TOKEN = re.compile(r'\bXL\s*0*(\d{1,5})(?:\s*_\s*4GR4)?\b', re.I)
BARE_TOKEN = re.compile(r'^0*(\d{1,5})$')


def norm_id(value):
    """One id in the form the fleet list uses, or '' when the value is not a modem id at all."""
    s = str(value if value is not None else '').strip().strip('.,;:()[]"\'')
    if not s:
        return ''
    m = XL_TOKEN.fullmatch(s)
    if m:
        return 'XL%s_4GR4' % str(int(m.group(1))).zfill(5)
    m = BARE_TOKEN.match(s)
    if m:
        return 'XL%s_4GR4' % str(int(m.group(1))).zfill(5)
    return ''


def ids_from_text(text):
    """Every modem id written with its XL prefix, in the order it appears, once each.

    A bare number is deliberately not read from free text: it is far more likely to be a meter serial, a unit
    or a phone number than a modem, and guessing one puts a modem that does not exist into the fleet."""
    out = []
    for m in XL_TOKEN.finditer(text or ''):
        gid = 'XL%s_4GR4' % str(int(m.group(1))).zfill(5)
        if gid not in out:
            out.append(gid)
    return out


def ids_from_csv(text):
    """Ids from a csv that has a gateway column. There a bare number is a modem number, so it is accepted."""
    out = []
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        return out
    head = [str(h).strip().lower() for h in rows[0]]
    gi = next((head.index(h) for h in GATEWAY_HEADERS if h in head), -1)
    if gi < 0:
        return ids_from_text(text)
    for row in rows[1:]:
        if gi >= 0 and gi < len(row):
            gid = norm_id(row[gi])
            if gid and gid not in out:
                out.append(gid)
    return out


def read_inbox(path):
    """(file, ids) for every file in the inbox. A folder is read one level deep, text and csv only."""
    files = []
    if os.path.isdir(path):
        for name in sorted(os.listdir(path)):
            full = os.path.join(path, name)
            if os.path.isfile(full) and name.lower().endswith(TEXT_SUFFIXES):
                files.append(full)
    elif os.path.isfile(path):
        files.append(path)
    out = []
    for f in files:
        try:
            with open(f, encoding='utf-8', errors='replace') as fh:
                text = fh.read()
        except OSError:
            continue
        ids = ids_from_csv(text) if f.lower().endswith('.csv') else ids_from_text(text)
        out.append((f, ids))
    return out


def read_fleet_text(text):
    """The ids in a fleet list as text, in file order. Comment lines start with # and are not ids."""
    return [line.strip() for line in (text or '').split('\n')
            if line.strip() and not line.strip().startswith('#')]


def read_fleet(path):
    """The ids in a fleet list on disk, in file order."""
    with open(path, encoding='utf-8') as f:
        return read_fleet_text(f.read())


def sha256(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def merge_text(text, ids):
    """The new list text and the ids that were actually added. Append only: nothing is removed or reordered."""
    have = {line.strip().upper() for line in text.split('\n') if line.strip() and not line.strip().startswith('#')}
    added = []
    for gid in ids:
        if gid.upper() in have:
            continue
        have.add(gid.upper())
        added.append(gid)
    if not added:
        return text, []
    body = text if (not text or text.endswith('\n')) else text + '\n'
    return body + '\n'.join(added) + '\n', added


def sync(fleet_path, inbox_paths, apply=False, dir_path=None, now=None):
    """Merge what the inbox carries into the fleet list. Returns the plan, and with apply=True the files written.

    With apply=False the fleet list on disk is not touched. The caller can still use the merged ids it gets
    back, so a modem that arrived this morning is asked in this run and written on the next applied one."""
    stamp = (now or datetime.now(timezone.utc)).strftime('%Y%m%dT%H%M%SZ')
    with open(fleet_path, encoding='utf-8') as f:
        text = f.read()
    before_ids = read_fleet(fleet_path)
    sources = []
    wanted = []
    for path, ids in [(p, ids) for p in inbox_paths for p, ids in read_inbox(p)]:
        sources.append({'file': os.path.abspath(path), 'ids': ids})
        for gid in ids:
            if gid not in wanted:
                wanted.append(gid)
    next_text, added = merge_text(text, wanted)
    result = {'fleet': os.path.abspath(fleet_path), 'inbox': [os.path.abspath(p) for p in inbox_paths],
              'sources': sources, 'found': len(wanted), 'before': len(before_ids),
              'after': len(before_ids) + len(added), 'added': added, 'skipped': len(wanted) - len(added),
              'applied': False, 'backup': None, 'record': None,
              'merged_ids': before_ids + added}
    if not apply or not added:
        return result
    dir_path = dir_path or os.path.dirname(os.path.abspath(fleet_path))
    os.makedirs(dir_path, exist_ok=True)
    backup = os.path.join(dir_path, 'fleet-ids.before-sync-%s.txt' % stamp)
    with open(backup + '.part', 'w', encoding='utf-8') as f:
        f.write(text)
    os.replace(backup + '.part', backup)
    with open(fleet_path + '.part', 'w', encoding='utf-8') as f:
        f.write(next_text)
    os.replace(fleet_path + '.part', fleet_path)
    record = {'at': datetime.now(timezone.utc).isoformat(), 'by': 'fleet_sync',
              'fleet': os.path.abspath(fleet_path), 'before': result['before'], 'after': result['after'],
              'added': added, 'skipped': result['skipped'], 'sources': sources,
              'before_sha256': sha256(text), 'after_sha256': sha256(next_text), 'backup': backup}
    rec_path = os.path.join(dir_path, 'fleet-sync-%s.json' % stamp)
    with open(rec_path + '.part', 'w', encoding='utf-8') as f:
        json.dump(record, f, ensure_ascii=False, indent=1)
        f.write('\n')
    os.replace(rec_path + '.part', rec_path)
    result.update({'applied': True, 'backup': backup, 'record': rec_path})
    return result


def main(argv=None):
    ap = argparse.ArgumentParser(description='Union the fleet list with the modems the chat sends.')
    ap.add_argument('--fleet', default=FLEET_FILE)
    ap.add_argument('--inbox', action='append', default=[], help='a file or a folder the chat left its ids in')
    ap.add_argument('--dir', default='', help='where the backup and the record go (default: next to the fleet list)')
    ap.add_argument('--apply', action='store_true', help='write the merge; without it nothing is written')
    ap.add_argument('--json', action='store_true')
    args = ap.parse_args(argv)
    if not args.inbox:
        ap.error('need at least one --inbox')
    res = sync(args.fleet, args.inbox, apply=args.apply, dir_path=args.dir or None)
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=1))
        return 0
    for s in res['sources']:
        print('%s: %d ids' % (s['file'], len(s['ids'])))
    print('fleet list %s: %d ids before' % (res['fleet'], res['before']))
    print('found %d ids in the inbox, %d already in the list' % (res['found'], res['skipped']))
    if res['added']:
        print('new, appended at the end: %s' % ', '.join(res['added']))
    else:
        print('nothing new: the list is already complete')
    if res['applied']:
        print('written: %d ids now, backup %s, record %s' % (res['after'], res['backup'], res['record']))
    else:
        print('plan only, the list was not written' + (' (--apply to write it)' if res['added'] else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main())
