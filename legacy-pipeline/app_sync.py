#!/usr/bin/env python3
"""Push the built meters files to the X-Labs Charts app, and poll its rebuild queue.

The upload key is read from the file named by --key-file (default: $LEGACY_KEY_FILE).
It is never printed, logged, or written anywhere by this script.

Subcommands
  split   build the four per-sheet xlsx files from meters_workbook.xlsx
  upload  POST the five files, then POST the meta
  poll    GET /api/legacy-rebuild
  done    POST /api/legacy-rebuild/done
"""
import config as C
import argparse, datetime, json, os, sys, urllib.error, urllib.request
from zoneinfo import ZoneInfo

BASE = C.APP_BASE
CAIRO = ZoneInfo("Africa/Cairo")
WORKBOOK = C._p("WORKBOOK", "/downloads/meters_workbook.xlsx")
UPLOAD_DIR = C._p("APP_UPLOAD_DIR", "/downloads/app_upload")
SHEETS = [  # (upload key, sheet name in the workbook, file stem)
    ("modified", "Modified Modems", "modified"),
    ("new", "New Modems", "new"),
    ("meter", "Meter Details", "meter"),
    ("customer", "customer PUBLISH", "customer"),
]


def read_key(path):
    with open(path, "rb") as fh:
        return fh.read().strip().decode("utf-8")


def call(method, path, key, data=None, ctype=None, timeout=600):
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Authorization", "Bearer " + key)
    if ctype:
        req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", "replace")
    except urllib.error.URLError as exc:
        return 0, "network error: %s" % exc


def cmd_split(args):
    """Write one CSV per sheet (UTF-8, no BOM) for the four data files.

    The workbook key is the full xlsx and is uploaded as-is; the app converts to CSV
    itself when someone downloads, so we never send an xlsx under a CSV key.
    """
    import csv, openpyxl
    wb = openpyxl.load_workbook(args.workbook, read_only=True)
    os.makedirs(args.dir, exist_ok=True)
    counts = {}
    for key, sheet, stem in SHEETS:
        if sheet not in wb.sheetnames:
            sys.exit("sheet not found: %r (have %r)" % (sheet, wb.sheetnames))
        src = wb[sheet]
        path = os.path.join(args.dir, stem + ".csv")
        n = 0
        with open(path, "w", encoding="utf-8", newline="") as fh:
            w = csv.writer(fh)
            for row in src.iter_rows(values_only=True):
                w.writerow(["" if v is None else v for v in row])
                n += 1
        counts[key] = {"file": path, "rows": n - 1, "bytes": os.path.getsize(path)}
        print("%-9s %-16s %6d data rows  %7.1f MB" % (key, stem + ".csv", n - 1, os.path.getsize(path) / 1e6))
    return counts


def cmd_upload(args):
    day = args.date
    plan = [("workbook", args.workbook, None)]
    for k, sheet, stem in SHEETS:
        plan.append((k, os.path.join(args.dir, stem + ".csv"), sheet))

    for k, path, _sheet in plan:
        if not os.path.exists(path):
            sys.exit("missing file for %r: %s" % (k, path))
    if args.dry_run:
        for k, path, _sheet in plan:
            print("would POST /api/legacy-upload?file=%s&date=%s  <- %s (%.1f MB)"
                  % (k, day, path, os.path.getsize(path) / 1e6))
        print("would POST /api/legacy-meta")
        return 0

    key = read_key(args.key_file)
    failures = []
    for k, path, _sheet in plan:
        with open(path, "rb") as fh:
            body = fh.read()
        status, text = call("POST", "/api/legacy-upload?file=%s&date=%s" % (k, day), key,
                            data=body, ctype="application/octet-stream")
        print("upload %-9s HTTP %s %s" % (k, status, text[:200]))
        if status not in (200, 201):
            failures.append((k, status, text[:300]))
    if failures:
        print("UPLOAD FAILED for: " + ", ".join(k for k, _s, _t in failures))
        return 1

    if not args.no_meta:
        import openpyxl
        wb = openpyxl.load_workbook(args.workbook, read_only=True)
        built = datetime.datetime.fromtimestamp(os.path.getmtime(args.workbook), CAIRO)
        meta = {
            "date": day,
            "built_at": built.strftime("%Y-%m-%dT%H:%M:%S"),
            "sheets": [{"key": k, "name": sheet, "rows": wb[sheet].max_row - 1}
                       for k, sheet, _stem in SHEETS],
        }
        status, text = call("POST", "/api/legacy-meta", key,
                            data=json.dumps(meta).encode("utf-8"), ctype="application/json")
        print("meta HTTP %s %s" % (status, text[:300]))
        print(json.dumps(meta, ensure_ascii=False))
        if status not in (200, 201):
            return 1
    return 0


ALL_FILES = [("meter_all", "meter_all.csv"),
             ("customer_all", "customer_all.csv"),
             ("workbook_all", "workbook_all.xlsx")]


def cmd_upload_all(args):
    """Upload the full ("all") files: meter_all, customer_all, workbook_all. No meta."""
    day = args.date
    d = args.dir
    plan = [(k, os.path.join(d, f)) for k, f in ALL_FILES]
    for k, path in plan:
        if not os.path.exists(path):
            sys.exit("missing file for %r: %s" % (k, path))
    if args.dry_run:
        for k, path in plan:
            print("would POST /api/legacy-upload?file=%s&date=%s  <- %s (%.1f MB)"
                  % (k, day, path, os.path.getsize(path) / 1e6))
        return 0
    key = read_key(args.key_file)
    fails = []
    for k, path in plan:
        body = open(path, "rb").read()
        st, txt = call("POST", "/api/legacy-upload?file=%s&date=%s" % (k, day), key,
                       data=body, ctype="application/octet-stream")
        print("upload %-13s HTTP %s %s" % (k, st, txt[:200]))
        if st not in (200, 201):
            fails.append((k, st, txt[:300]))
    if fails:
        print("UPLOAD FAILED for: " + ", ".join(k for k, _s, _t in fails))
        return 1
    return 0


def cmd_poll(args):
    status, text = call("GET", "/api/legacy-rebuild", read_key(args.key_file))
    print("HTTP %s %s" % (status, text[:500]))
    return 0 if status == 200 else 1


def cmd_done(args):
    body = json.dumps({"id": args.id, "ok": args.ok, "note": args.note}).encode("utf-8")
    status, text = call("POST", "/api/legacy-rebuild/done", read_key(args.key_file),
                        data=body, ctype="application/json")
    print("HTTP %s %s" % (status, text[:500]))
    return 0 if status in (200, 201) else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--key-file", default=os.environ.get("LEGACY_KEY_FILE"))
    sub = ap.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("split")
    sp.add_argument("--workbook", default=WORKBOOK)
    sp.add_argument("--dir", default=UPLOAD_DIR)
    sp.set_defaults(func=cmd_split)

    up = sub.add_parser("upload")
    up.add_argument("--date", required=True)
    up.add_argument("--workbook", default=WORKBOOK)
    up.add_argument("--dir", default=UPLOAD_DIR)
    up.add_argument("--dry-run", action="store_true")
    up.add_argument("--no-meta", action="store_true")
    up.set_defaults(func=cmd_upload)

    ua = sub.add_parser("upload-all")
    ua.add_argument("--date", required=True)
    ua.add_argument("--dir", default=os.path.join(C.ALL_DIR, "_all"))
    ua.add_argument("--dry-run", action="store_true")
    ua.set_defaults(func=cmd_upload_all)

    po = sub.add_parser("poll")
    po.set_defaults(func=cmd_poll)

    dn = sub.add_parser("done")
    dn.add_argument("--id", required=True)
    dn.add_argument("--ok", default="true")
    dn.add_argument("--note", default="")
    dn.set_defaults(func=cmd_done)

    args = ap.parse_args()
    needs_key = args.cmd in ("poll", "done") or (args.cmd in ("upload", "upload-all") and not args.dry_run)
    if needs_key and not args.key_file:
        sys.exit("no key file: pass --key-file or set LEGACY_KEY_FILE")
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
