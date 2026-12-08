#!/usr/bin/env python3
"""by_date.py - one build per chat date.

For a date D:
  MODIFIED(D) = modems whose meter list changed on D: numbers added, removed or replaced
                by a re-sent list, or a correction that landed on D.
  NEW(D)      = modems reported on D with the same list they already had (their first
                ever appearance counts as new).
  The meters of a modem on D are its list as of D: the last block on or before D with
  every correction dated on or before D applied.
  Meter Details(D) and customer PUBLISH(D) carry the full reference rows for exactly the
  meters of that day's modems.

Output: /downloads/legacy-by-date/<YYYY-MM-DD>/{modified,new,meter,customer}.csv and
workbook.xlsx, plus summary.csv over all dates.
"""
import config as C
import re, json, collections, datetime as dt, os, csv, sys
import pandas as pd
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

OUT = C.BY_DATE_DIR
P = json.load(open(C.PARSED_JSON))
m = pd.read_pickle(C.M2_PKL).reset_index(drop=True)
c = pd.read_pickle(C.C2_PKL)
l = pd.read_pickle(C.L2_PKL)


def dk(d):
    a, b, cc = d.split("/")
    return dt.date(int(cc), int(a), int(b))


def gate(n):
    return "XL%05d_4GR4" % int(n)


def bnum(bl):
    mm = re.search(r"(\d+)", str(bl))
    return mm.group(1).lstrip("0") if mm else ""


def later(a, b):
    return a if dk(a) >= dk(b) else b


ser2gate = dict(zip(m["Meter Serial Number"].astype(str).str.strip(), m["Modem"].astype(str).str.strip()))
gate2block = {}
for g, b in zip(m["Modem"].astype(str).str.strip(), m["Block"].astype(str).str.strip()):
    if g.startswith("XL"):
        gate2block.setdefault(g, b)

# ---- offline filter (his rule): messages that say offline are not taken ----
OFFLINE_RE = re.compile(r"offline|\u0627\u0648\u0641\s?\u0644\u0627\u064a\u0646|\u0623\u0648\u0641\s?\u0644\u0627\u064a\u0646", re.I)
ALLWORD = re.compile(r"\u0643\u0644\u0647\u0627|\u0643\u0644\s|\u0627\u0644\u0645\u0648\u062f\u0645\s*offline|modem\s*offline", re.I)
_SERIAL = re.compile(r"(?<!\d)(\d{7,8})(?!\d)")
_hdr = re.compile(r"^\[(\d{1,2}/\d{1,2}/\d{4}), (\d{1,2}:\d{2} [AP]M)\] ([^:]{1,40}?): ?(.*)$")
_msgs, _cur = {}, None
for _i, _ln in enumerate(open(C.EXPORT_FILE,
                              encoding="utf-8").read().split("\n"), 1):
    _m = _hdr.match(_ln)
    if _m:
        _cur = _i
        _msgs[_cur] = _m.group(4)
    elif _cur is not None:
        _msgs[_cur] += "\n" + _ln
OFF_STATS = {"msgs": 0, "blocks_dropped": 0, "meters_dropped": 0, "examples": []}


EXCEPT = "\u0645\u0627\u0639\u062f\u0627"


def offline_action(text, serials=()):
    """None, 'all', or a set of meter serials to drop."""
    if not OFFLINE_RE.search(text):
        return None
    line = [l for l in text.split("\n") if OFFLINE_RE.search(l)][-1]
    if EXCEPT in line:
        seg = line.split(EXCEPT, 1)[1]
        ok = set()
        for run in re.findall(r"\d+", seg):
            for cand in (run, run[:-1], run[:-2]):
                if cand in serials:
                    ok.add(cand)
        return set(serials) - ok
    if ALLWORD.search(line) or ALLWORD.search(text):
        return "all"
    sers = set(_SERIAL.findall(line))
    return sers or "all"


blocks = []
for b in P["blocks"]:
    if not b["serials"]:
        continue
    act = None
    if act is None:
        blocks.append(b)
        continue
    OFF_STATS["msgs"] += 1
    if act == "all":
        keep = []
    else:
        keep = [x for x in b["serials"] if x not in act]
    OFF_STATS["meters_dropped"] += len(b["serials"]) - len(keep)
    if len(OFF_STATS["examples"]) < 8:
        OFF_STATS["examples"].append((b["date"], b["modem"], len(b["serials"]), len(keep),
                                      _msgs.get(b["line"], "")[-40:].replace("\n", " ")))
    if keep:
        b2 = dict(b); b2["serials"] = keep
        blocks.append(b2)
    else:
        OFF_STATS["blocks_dropped"] += 1
print("offline filter:", {k: v for k, v in OFF_STATS.items() if k != "examples"})
corrlist = list(P["corr"])
MANUAL = [{"line": 0, "date": "11/27/2026", "who": "manual", "old": "10385897",
           "new": "10385977", "modem": 1003}]

blockline = {b["line"]: b for b in blocks}
corr = collections.defaultdict(dict)
for x in corrlist + MANUAL:
    if "modem" in x:
        mod = x["modem"]
    else:
        same = blockline.get(x["line"])
        mod = None
        if same is not None and (x["old"] in same["serials"] or x["new"] in same["serials"]):
            mod = same["modem"]
        if mod is None:
            owners = [b for b in blocks if x["old"] in b["serials"] and b["line"] <= x["line"]]
            if owners:
                mod = max(owners, key=lambda b: b["line"])["modem"]
        if mod is None:
            owners = [b for b in blocks if x["old"] in b["serials"]]
            if owners:
                mod = owners[0]["modem"]
        if mod is None:
            g = ser2gate.get(x["new"], "")
            mm = re.match(r"^XL0*(\d+)_4GR4$", g or "")
            mod = int(mm.group(1)) if mm else None
    if mod is not None:
        prev = corr[mod].get(x["old"])
        if prev is None or dk(x["date"]) >= dk(prev[1]):
            corr[mod][x["old"]] = (x["new"], x["date"])

bym = collections.defaultdict(list)
for b in blocks:
    bym[b["modem"]].append(b)
for mod in bym:
    bym[mod].sort(key=lambda b: (dk(b["date"]), b["line"]))


def list_as_of(mod, cut):
    bs = [b for b in bym.get(mod, []) if dk(b["date"]) <= cut]
    cs = sorted([(o, v) for o, v in corr.get(mod, {}).items() if dk(v[1]) <= cut],
                key=lambda kv: dk(kv[1][1]))
    if bs:
        L = bs[-1]
        present = list(dict.fromkeys(L["serials"]))
        date_of = {s: L["date"] for s in present}
        bld = L["building"] or bnum(gate2block.get(gate(mod), ""))
        ldate = L["date"]
    else:
        present, date_of = [], {}
        bld = bnum(gate2block.get(gate(mod), ""))
        ldate = cs[0][1][1] if cs else None
    for old, pair in cs:
        new, cdate = pair
        if old in present:
            present.remove(old)
            date_of.pop(old, None)
            if new not in present:
                present.append(new)
            date_of[new] = later(date_of.get(new, cdate), cdate)
        elif ldate is None or dk(cdate) >= dk(ldate):
            if new not in present:
                present.append(new)
            date_of[new] = later(date_of.get(new, cdate), cdate)
    return present, date_of, bld


alldates = sorted({dk(b["date"]) for b in blocks} |
                  {dk(v[1]) for mod in corr for v in corr[mod].values()})

# ---------- reference side (same enrichment build.py does) ----------
def isnid14(v):
    return bool(re.fullmatch(r"\d{14}", str(v).strip())) if pd.notna(v) else False


lookup = {}
for name, grp in c[c["k_name"] != ""].groupby("k_name"):
    lookup[name] = grp["National ID"].tolist()


def resolve(name):
    vals = lookup.get(name)
    if not vals:
        return ("", "No customer match")
    nn = [v for v in vals if pd.notna(v) and str(v).strip() != ""]
    uniq = []
    for v in nn:
        if str(v).strip() not in [str(u).strip() for u in uniq]:
            uniq.append(v)
    if len(vals) == 1:
        return (("" if not uniq else str(uniq[0]).strip()), "Matched")
    if len(uniq) == 1:
        return (str(uniq[0]).strip(), "Matched (duplicate name, same ID)")
    n14 = [v for v in uniq if isnid14(v)]
    if len(n14) == 1:
        return (str(n14[0]).strip(), "Matched (duplicate name, unique 14-digit ID)")
    return ("", "Ambiguous customer name")


res = m["k_cust"].map(resolve)
m["NID"] = [x[0] for x in res]
m["MATCH"] = [x[1] for x in res]


def bldg(block):
    s = str(block).strip()
    mm = re.search(r"(\d+)$", s)
    return mm.group(1).lstrip("0") if mm else ""


m["BUILDING"] = m["Block"].map(bldg)
lg = l[["k_serial", "Building", "unit", "meter type", "new modem"]].copy()
lg = lg[lg["k_serial"] != ""]
for col in ("Building", "unit", "new modem"):
    lg[col] = lg[col].astype(str).str.strip().replace({"0": "", "nan": ""})
lg = lg.drop_duplicates("k_serial", keep="first")
m = m.merge(lg, on="k_serial", how="left")

MD_COLS = ["Meter NO", "Meter ID", "Customer", "ID (National ID)", "Customer Match", "Customer Application",
           "Utility Type", "Project", "Meter Type", "Area", "Building Number", "Block", "Floor",
           "Apartment Number", "Unit", "Gateway Name (Modem)", "Sim", "Sim Serial", "Sim Ip",
           "Api Status", "Disabled", "Legacy Building", "Legacy Unit", "Legacy Meter Type",
           "Legacy New Modem"]
enr = pd.DataFrame({
    "Meter NO": m["Meter Serial Number"].astype(str),
    "Meter ID": m["ID"].astype(str),
    "Customer": m["Customer"].fillna("").astype(str),
    "ID (National ID)": m["NID"],
    "Customer Match": m["MATCH"],
    "Customer Application": m["Customer Application"].fillna("").astype(str),
    "Utility Type": m["Utility Type"].fillna("").astype(str),
    "Project": m["Project"].fillna("").astype(str),
    "Meter Type": m["Meter Type"].fillna("").astype(str),
    "Area": m["Area"].fillna("").astype(str),
    "Building Number": m["BUILDING"],
    "Block": m["Block"].fillna("").astype(str),
    "Floor": m["Floor"].fillna("").astype(str),
    "Apartment Number": m["Apartment Number"].fillna("").astype(str),
    "Unit": m["Unit"].fillna("").astype(str),
    "Gateway Name (Modem)": m["Modem"].fillna("").astype(str),
    "Sim": m["Sim"].fillna("").astype(str),
    "Sim Serial": m["Sim Serial"].fillna("").astype(str),
    "Sim Ip": m["Sim Ip"].fillna("").astype(str),
    "Api Status": m["Api Status for (create meter request end poient)"].fillna("").astype(str),
    "Disabled": m["Disabled"].astype(str),
    "Legacy Building": m["Building"].fillna("").astype(str),
    "Legacy Unit": m["unit"].fillna("").astype(str),
    "Legacy Meter Type": m["meter type"].fillna("").astype(str),
    "Legacy New Modem": m["new modem"].fillna("").astype(str),
})
enr["_serial"] = enr["Meter NO"].str.strip()
enr = enr.drop_duplicates("_serial", keep="first").set_index("_serial", drop=False)

# ---------- customer PUBLISH: his own Customer sheet shape ----------
# columns come from his sheet (Customer Name, ID); ID is his own ID column, not the national ID.
# his Customer sheet: name -> (Customer Name, National ID). The publish ID is his
# National ID column, resolved by customer name the same way Meter Details resolves it.
cust_rows = collections.defaultdict(list)
for name, nm, nid in zip(c["k_name"], c["Customer Name"], c["National ID"]):
    if name:
        cust_rows[name].append((("" if pd.isna(nm) else str(nm).strip()),
                                ("" if pd.isna(nid) else str(nid).strip())))

pub_rows = []
pub_nomatch = 0
pub_nonid = 0
for serial, cust, kname, nid in zip(m["Meter Serial Number"].astype(str), m["Customer"],
                                    m["k_cust"], m["NID"]):
    cands = cust_rows.get(kname, [])
    if not cands:
        pub_nomatch += 1
        pub_rows.append((serial.strip(), "" if pd.isna(cust) else str(cust), ""))
        continue
    pick = cands[0]
    if len(cands) > 1 and nid:
        same = [x for x in cands if x[1] == nid]
        if same:
            pick = same[0]
    if not nid:
        pub_nonid += 1
    pub_rows.append((serial.strip(), pick[0] or ("" if pd.isna(cust) else str(cust)), nid))
pub_all = pd.DataFrame(pub_rows, columns=["Meter NO", "Customer Name", "ID"])
pub_all = pub_all.drop_duplicates("Meter NO", keep="first").set_index("Meter NO", drop=False)
print("customer reference rows:", len(c), "| meters with no customer row:", pub_nomatch,
      "| matched but no national ID:", pub_nonid)

if "--all-sent" in sys.argv:
    # "all" the other way: every modem ever sent in the group, latest list each, and the
    # meter/customer rows for exactly those meters (not the whole 60,394).
    last = max(alldates)
    sent_meters = set()
    sent_modems = 0
    for mod in sorted(set(bym) | set(corr)):
        present, _date_of, _bld = list_as_of(mod, last)
        if present:
            sent_modems += 1
            sent_meters.update(present)
    outdir = os.path.join(C.ALL_DIR, "_all-sent")
    os.makedirs(outdir, exist_ok=True)
    md_sent = enr[enr.index.isin(sent_meters)][MD_COLS]
    pub_sent = pub_all[pub_all.index.isin(sent_meters)][["Meter NO", "Customer Name", "ID"]]
    md_sent.to_csv(os.path.join(outdir, "meter_all.csv"), index=False, encoding="utf-8")
    pub_sent.to_csv(os.path.join(outdir, "customer_all.csv"), index=False, encoding="utf-8")
    wb = Workbook()
    HDR_FILL = PatternFill("solid", fgColor="1F6F3F")
    HDR_FONT = Font(bold=True, color="FFFFFF", size=11)
    first = True
    for title, frame in (("Meter Details", md_sent), ("customer PUBLISH", pub_sent)):
        ws = wb.active if first else wb.create_sheet()
        ws.title = title
        first = False
        cols = list(frame.columns)
        ws.append(cols)
        for i in range(1, len(cols) + 1):
            cell = ws.cell(row=1, column=i)
            cell.fill = HDR_FILL
            cell.font = HDR_FONT
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            ws.column_dimensions[get_column_letter(i)].width = max(12, min(38, len(cols[i - 1]) + 6))
        ws.freeze_panes = "A2"
        for r in frame.itertuples(index=False):
            ws.append(["" if v is None else v for v in r])
        ws.auto_filter.ref = "A1:%s%d" % (get_column_letter(len(cols)), len(frame) + 1)
    wb.save(os.path.join(outdir, "workbook_all.xlsx"))
    print("ALL-SENT modems", sent_modems, "meter rows", len(md_sent), "customer rows", len(pub_sent),
          "| empty ID", int((pub_sent["ID"] == "").sum()))
    sys.exit(0)

if "--all" in sys.argv:
    alldir = os.path.join(C.ALL_DIR, "_all")
    os.makedirs(alldir, exist_ok=True)
    md_all = enr[MD_COLS]
    pub_full = pub_all[["Meter NO", "Customer Name", "ID"]]
    md_all.to_csv(os.path.join(alldir, "meter_all.csv"), index=False, encoding="utf-8")
    pub_full.to_csv(os.path.join(alldir, "customer_all.csv"), index=False, encoding="utf-8")
    wb = Workbook()
    HDR_FILL = PatternFill("solid", fgColor="1F6F3F")
    HDR_FONT = Font(bold=True, color="FFFFFF", size=11)
    first = True
    for title, frame in (("Meter Details", md_all), ("customer PUBLISH", pub_full)):
        ws = wb.active if first else wb.create_sheet()
        ws.title = title
        first = False
        cols = list(frame.columns)
        ws.append(cols)
        for i in range(1, len(cols) + 1):
            cell = ws.cell(row=1, column=i)
            cell.fill = HDR_FILL
            cell.font = HDR_FONT
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            ws.column_dimensions[get_column_letter(i)].width = max(12, min(38, len(cols[i - 1]) + 6))
        ws.freeze_panes = "A2"
        for r in frame.itertuples(index=False):
            ws.append(["" if v is None else v for v in r])
        ws.auto_filter.ref = "A1:%s%d" % (get_column_letter(len(cols)), len(frame) + 1)
    wb.save(os.path.join(alldir, "workbook_all.xlsx"))
    print("ALL meter rows", len(md_all), "customer rows", len(pub_full))
    print("empty customer ID:", int((pub_full["ID"] == "").sum()))
    sys.exit(0)

# Building Number comes from the Meter sheet, by Meter ID; the chat block is only a fallback
# for meters the Meter sheet does not carry.
bld_by_serial = {}
for _serial, _b in zip(enr["Meter NO"], enr["Building Number"]):
    if _b:
        bld_by_serial[_serial] = _b

HDR_FILL = PatternFill("solid", fgColor="1F6F3F")
HDR_FONT = Font(bold=True, color="FFFFFF", size=11)


def sheet_write(ws, cols, rows):
    ws.append(cols)
    for i, col in enumerate(cols, 1):
        cell = ws.cell(row=1, column=i)
        cell.fill = HDR_FILL
        cell.font = HDR_FONT
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        ws.column_dimensions[get_column_letter(i)].width = max(12, min(38, len(col) + 6))
    ws.freeze_panes = "A2"
    ws.row_dimensions[1].height = 28
    for r in rows:
        ws.append(list(r))
    ws.auto_filter.ref = "A1:%s%d" % (get_column_letter(len(cols)), len(rows) + 1)


MD_MOD = ["Gateway Name", "Modem No", "Building Number", "Meter ID", "Meter Last Update", "In Meter Sheet"]
PUB_COLS = ["Meter NO", "Customer", "ID"]

os.makedirs(OUT, exist_ok=True)
refdir = os.path.join(OUT, "_reference")
os.makedirs(refdir, exist_ok=True)
with open(os.path.join(refdir, "customer_full.csv"), "w", encoding="utf-8", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(list(c.columns))
    for r in c.itertuples(index=False):
        w.writerow(["" if pd.isna(v) else v for v in r])
print("wrote reference customer sheet:", os.path.join(refdir, "customer_full.csv"), len(c), "rows")
summary = []
seen_mods = collections.defaultdict(set)
SIM = pd.read_pickle(C.SIM_ROWS)
SIM["dd"] = SIM["date"]
alldates = sorted(SIM["dd"].unique())
for D in alldates:
    rows = {"Modified Modems": [], "New Modems": []}
    day = SIM[SIM["dd"] == D]
    for r in day.itertuples():
        if r.type == "Registered":
            sheet = "New Modems"
        elif r.type in ("Added", "Corrected", "Moved", "Modem changed"):
            sheet = "Modified Modems"
        else:
            continue
        bld = bld_by_serial.get(r.meter) or (r.bld or "")
        rows[sheet].append({"Gateway Name": gate(r.modem), "modem": r.modem, "building": bld,
                            "meter": r.meter, "last": D.strftime("%m/%d/%Y"),
                            "In Meter Sheet": "yes" if r.meter in ser2gate else "no"})
    day_meters = {r["meter"] for sh in rows for r in rows[sh]}

    outdir = os.path.join(OUT, D.isoformat())
    os.makedirs(outdir, exist_ok=True)
    wb = Workbook()
    first = True
    counts = {}
    for sheet in ["Modified Modems", "New Modems"]:
        d = pd.DataFrame(rows[sheet])
        if len(d):
            d["_d"] = d["last"].map(lambda x: dk(x))
            d = d.sort_values(["_d", "Gateway Name", "meter"], kind="mergesort")
            data = [(r[0], int(r[1]), r[2], str(r[3]), dk(r[4]).strftime("%d/%m/%Y"), r[5])
                    for r in d[["Gateway Name", "modem", "building", "meter", "last", "In Meter Sheet"]].itertuples(index=False)]
        else:
            data = []
        counts[sheet] = {"modems": len(d["modem"].unique()) if len(d) else 0, "rows": len(data)}
        with open(os.path.join(outdir, "modified.csv" if sheet == "Modified Modems" else "new.csv"), "w",
                  encoding="utf-8", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(MD_MOD)
            w.writerows(data)
        ws = wb.active if first else wb.create_sheet()
        ws.title = sheet
        first = False
        sheet_write(ws, MD_MOD, data)

    md = enr[enr.index.isin(day_meters)][MD_COLS] if day_meters else enr.iloc[0:0][MD_COLS]
    pub = pub_all[pub_all.index.isin(day_meters)][["Meter NO", "Customer Name", "ID"]]
    # meters posted in the chat that are not in his Meter sheet: keep them with blank
    # attributes and the building from the chat, so the day matches his sheet shape
    _missing = sorted(s for s in day_meters if s not in enr.index)
    if _missing:
        _bld = {}
        for _sh in rows:
            for _r in rows[_sh]:
                if _r["meter"] in _missing and _r["building"]:
                    _bld.setdefault(_r["meter"], _r["building"])
        _extra = [[s, s] + [""] * 8 + [_bld.get(s, "")] + [""] * 14 for s in _missing]
        md = pd.concat([md, pd.DataFrame(_extra, columns=MD_COLS)], ignore_index=True)
        pub = pd.concat([pub, pd.DataFrame([[s, "", ""] for s in _missing],
                                           columns=["Meter NO", "Customer Name", "ID"])],
                        ignore_index=True)
    for name, frame, fname in (("Meter Details", md, "meter.csv"), ("customer PUBLISH", pub, "customer.csv")):
        with open(os.path.join(outdir, fname), "w", encoding="utf-8", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(list(frame.columns))
            for r in frame.itertuples(index=False):
                w.writerow(["" if v is None else v for v in r])
        ws = wb.create_sheet(name)
        sheet_write(ws, list(frame.columns), [list(r) for r in frame.itertuples(index=False)])
    wb.save(os.path.join(outdir, "workbook.xlsx"))

    summary.append({"date": D.isoformat(),
                    "modified_modems": counts["Modified Modems"]["modems"],
                    "modified_rows": counts["Modified Modems"]["rows"],
                    "new_modems": counts["New Modems"]["modems"],
                    "new_rows": counts["New Modems"]["rows"],
                    "meter_details_rows": len(md),
                    "customer_rows": len(pub)})

s = pd.DataFrame(summary)
s.to_csv(os.path.join(OUT, "summary.csv"), index=False)
print(s.to_string(index=False))
print("dates:", len(s), "range", s["date"].min(), "to", s["date"].max())
