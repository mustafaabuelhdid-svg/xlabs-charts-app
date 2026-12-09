#!/usr/bin/env python3
"""Build the Meter Details sheet from a WhatsApp chat export (.txt)."""
from __future__ import annotations

import re
import argparse
from collections import OrderedDict
from datetime import datetime, timedelta
from pathlib import Path

try:
    from openpyxl import Workbook
    from openpyxl.comments import Comment
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
except ImportError:
    raise SystemExit("First install the Excel writer: python -m pip install openpyxl")


DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
CHAT_LINE = re.compile(r"^\[(?P<date>[^\]]+)\]\s*(?P<sender>[^:]+):\s?(?P<text>.*)$")
MODEM = re.compile(r"(?:مودم|موديم|موده|modem|gateway)\s*#?\s*0*(\d{1,5})", re.I)
GATEWAY_NAME = re.compile(r"\bXL\s*0*(\d{1,5})\s*_\s*4GR4\b", re.I)
GW_METER = re.compile(r"(?:Block\s*\d+\s*:\s*)?Meter\s*:?\s*(\d{8})\s*::\s*GW\s*#?\s*(\d{1,5})", re.I)
METER = re.compile(r"(?<!\d)\d{6,10}(?!\d)")
CHANGE = re.compile(r"تعديل|تغيير|تغير|تصحيح|بدل|بدلاً|بدلا|استبدل|مستبدل|غيّر|غير|change|correct|replace|instead|بقى|أصبح|اصبح", re.I)
ADD = re.compile(r"اضاف|إضافة|اضافه|ضيف|إضافه|add(?:ed)?|new meter", re.I)


def normalize_digits(text: str) -> str:
    return text.translate(DIGITS)


def parse_chat(raw: str):
    messages = []
    current = None
    for raw_line in raw.replace("\ufeff", "").splitlines():
        line = normalize_digits(raw_line.rstrip())
        m = CHAT_LINE.match(line)
        if m:
            if current:
                messages.append(current)
            current = {"date": m.group("date"), "sender": m.group("sender").strip(), "text": m.group("text").strip()}
        elif current is not None:
            current["text"] += "\n" + line
    if current:
        messages.append(current)
    return messages


def parse_date(value: str):
    # WhatsApp export example: 9/21/26, 10:20:37 AM
    for fmt in ("%m/%d/%y, %I:%M:%S %p", "%m/%d/%y, %H:%M:%S", "%d/%m/%y, %H:%M:%S"):
        try:
            return datetime.strptime(value, fmt)
        except ValueError:
            continue
    return None


def collect_chat_updates(messages, cutoff=None):
    """Return meter IDs mentioned by messages newer than the saved report cutoff."""
    meter_ids = set()
    batch_dates = []
    all_dates = []
    for message in messages:
        stamp = parse_date(message["date"])
        if stamp is not None:
            all_dates.append(stamp)
        if cutoff is not None and (stamp is None or stamp <= cutoff):
            continue
        ids = meter_numbers(message["text"])
        if ids:
            meter_ids.update(ids)
            if stamp is not None:
                batch_dates.append(stamp)
    return meter_ids, (max(batch_dates) if batch_dates else (max(all_dates) if all_dates else None))


def first_run_daily_cutoff(messages, cutoff=None):
    """On a first run, scope daily tabs to the newest calendar day in the chat."""
    if cutoff is not None:
        return cutoff
    stamps = [stamp for message in messages if (stamp := parse_date(message["date"])) is not None]
    if not stamps:
        return None
    latest_day_start = datetime.combine(max(stamps).date(), datetime.min.time())
    return latest_day_start - timedelta(microseconds=1)


def collect_correction_notes(messages, cutoff=None):
    """Map corrected meter serials to a short note describing the old serial."""
    notes = {}
    for message in messages:
        stamp = parse_date(message["date"])
        if cutoff is not None and (stamp is None or stamp <= cutoff):
            continue
        for old, new in correction_pairs(message["text"]):
            notes[new] = f"تم تبديل رقم العداد {new} من {old}"
    return notes


def collect_unassigned_additions(messages, cutoff=None):
    """Return explicitly requested meter additions that lack a modem number."""
    additions = {}
    for message in messages:
        stamp = parse_date(message["date"])
        if cutoff is not None and (stamp is None or stamp <= cutoff):
            continue
        text = message["text"]
        if not ADD.search(text) or modem_numbers(text):
            continue
        for meter in meter_numbers(text):
            additions[meter] = stamp
    return additions


def modem_numbers(text: str):
    result = []
    for regex in (MODEM, GATEWAY_NAME):
        for m in regex.finditer(text):
            n = str(int(m.group(1)))
            if n not in result:
                result.append(n)
    for m in re.finditer(r"\bGW\s*#?\s*0*(\d{1,5})\b", text, re.I):
        n = str(int(m.group(1)))
        if n not in result:
            result.append(n)
    return result


def meter_numbers(text: str):
    return list(dict.fromkeys(METER.findall(text)))


def correction_pairs(text: str):
    """Return old/new meter pairs only when a correction phrase links them."""
    nums = list(dict.fromkeys(m.group() for m in re.finditer(r"(?<!\d)\d{6,10}(?!\d)", text)))
    if len(nums) < 2 or not CHANGE.search(text):
        return []
    # Common forms: old الى new, من old الى new, old بقى new.
    pairs = []
    connector_re = r"(?<![A-Za-z\u0600-\u06FF])(?:الى|إلى|الي|إلي|بقى|أصبح|اصبح|to|into)(?![A-Za-z\u0600-\u06FF])"
    connectors = list(re.finditer(connector_re, text, re.I))
    for c in connectors:
        left = [(m.group(), m.start()) for m in re.finditer(r"(?<!\d)\d{6,10}(?!\d)", text) if m.end() <= c.start()]
        right = [(m.group(), m.start()) for m in re.finditer(r"(?<!\d)\d{6,10}(?!\d)", text) if m.start() >= c.end()]
        if left and right:
            pair = (left[-1][0], right[0][0])
            if pair[0] != pair[1] and pair not in pairs:
                pairs.append(pair)
    if not pairs and len(nums) == 2:
        pairs.append((nums[0], nums[1]))
    return pairs


def process_messages(messages, initial_devices=None, after=None):
    # modem -> {'installed': first association date, 'meters': ordered set,
    #           'updated': meter ID -> latest relevant message timestamp,
    #           'places': meter ID -> prior Building Number}
    devices = OrderedDict((key, {**value, "meters": list(value["meters"]),
                                  "updated": dict(value.get("updated", {})),
                                  "places": dict(value.get("places", {}))})
                          for key, value in (initial_devices or {}).items())
    meter_owners = {}
    for msg in messages:
        text = msg["text"]
        msg_date = parse_date(msg["date"])
        if after is not None and (msg_date is None or msg_date <= after):
            continue
        block_entries = [(str(int(m.group(2))), m.group(1)) for m in GW_METER.finditer(text)]
        for modem, meter in block_entries:
            if modem not in devices:
                devices[modem] = {"installed": msg_date, "meters": [], "updated": {}, "places": {}}
            rec = devices[modem]
            if rec["installed"] is None and msg_date is not None:
                rec["installed"] = msg_date
            if meter not in rec["meters"]:
                rec["meters"].append(meter)
            rec["updated"][meter] = msg_date
            for other, other_rec in devices.items():
                if other != modem and meter in other_rec["meters"]:
                    other_rec["meters"].remove(meter)
                    other_rec["updated"].pop(meter, None)
                    other_rec["places"].pop(meter, None)
            meter_owners[meter] = modem
        mods = modem_numbers(text)
        meters = meter_numbers(text)
        pairs = correction_pairs(text)

        # Apply explicit meter corrections to the currently assigned modem.
        for old, new in pairs:
            owners = [mod for mod, rec in devices.items() if old in rec["meters"]]
            if len(owners) == 1:
                rec = devices[owners[0]]
                rec["meters"] = [new if x == old else x for x in rec["meters"]]
                meter_owners.pop(old, None)
                meter_owners[new] = owners[0]
                rec["updated"].pop(old, None)
                rec["updated"][new] = msg_date
                if old in rec["places"]:
                    rec["places"][new] = rec["places"].pop(old)

        if block_entries and not pairs:
            continue
        if not mods or not meters:
            continue
        # A message explicitly tying one modem to a meter list is authoritative.
        # Multi-meter posts are treated as a resent full list; a single meter on
        # an existing modem is appended unless phrased as a replacement.
        if len(mods) != 1:
            continue
        modem = mods[0]
        if modem not in devices:
            devices[modem] = {"installed": msg_date, "meters": [], "updated": {}, "places": {}}
        rec = devices[modem]
        if rec["installed"] is None and msg_date is not None:
            rec["installed"] = msg_date

        if pairs:
            # When the corrected pair is in the same modem post, apply it there.
            for old, new in pairs:
                if old in rec["meters"]:
                    rec["meters"] = [new if x == old else x for x in rec["meters"]]
                    rec["meters"] = list(dict.fromkeys(rec["meters"]))
                    meter_owners.pop(old, None)
                    meter_owners[new] = modem
                    rec["updated"].pop(old, None)
                    rec["updated"][new] = msg_date
                    if old in rec["places"]:
                        rec["places"][new] = rec["places"].pop(old)
            continue

        if len(meters) > 1:
            # Full modem inventory re-sent: use the newest list and keep install date.
            rec["meters"] = list(dict.fromkeys(meters))
            rec["updated"] = {meter: msg_date for meter in rec["meters"]}
            rec["places"] = {meter: rec["places"][meter] for meter in rec["meters"] if meter in rec["places"]}
        elif len(meters) == 1:
            meter = meters[0]
            if ADD.search(text) or not rec["meters"]:
                if meter not in rec["meters"]:
                    rec["meters"].append(meter)
                rec["updated"][meter] = msg_date
            elif meter not in rec["meters"]:
                # A single new meter report is incremental; retain prior meters.
                rec["meters"].append(meter)
                rec["updated"][meter] = msg_date
            else:
                rec["updated"][meter] = msg_date
        # A meter explicitly posted under this modem is assigned to its latest
        # modem entry, avoiding duplicate rows after a documented transfer.
        for meter in rec["meters"]:
            for other, other_rec in devices.items():
                if other != modem and meter in other_rec["meters"]:
                    other_rec["meters"].remove(meter)
                    other_rec["updated"].pop(meter, None)
                    other_rec["places"].pop(meter, None)
            meter_owners[meter] = modem

        # If a full list removed an old meter, drop its previous ownership.
        for meter, owner in list(meter_owners.items()):
            if owner == modem and meter not in rec["meters"]:
                del meter_owners[meter]
                rec["updated"].pop(meter, None)
                rec["places"].pop(meter, None)
    for rec in devices.values():
        rec["meters"] = list(dict.fromkeys(rec["meters"]))
    return devices


def cell_text(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return normalize_digits(str(value)).strip()


def usable(value):
    text = cell_text(value)
    return text not in {"", "0", "#N/A", "N/A", "NA", "NULL"}


def canonical_model(value):
    text = cell_text(value)
    if not usable(value):
        return ""
    m = GATEWAY_NAME.fullmatch(text)
    if m:
        return f"XL{int(m.group(1)):05d}_4GR4"
    if re.fullmatch(r"\d+", text):
        return f"XL{int(text):05d}_4GR4"
    return ""


def read_previous(path: Path):
    """Load the last Meter Details workbook so daily updates retain prior rows."""
    from openpyxl import load_workbook
    wb = load_workbook(path, read_only=True, data_only=True)
    if "Meter Details" not in wb.sheetnames:
        wb.close()
        raise ValueError("ملف التحديث السابق لازم يحتوي شيت Meter Details.")
    ws = wb["Meter Details"]
    it = ws.iter_rows(values_only=True)
    header = next(it, ())
    headers = [cell_text(x).lower() for x in header]
    indices = {}
    for key, variants in {
        "model": ("gateway name", "modem"),
        "meter": ("meter id", "id"),
        "place": ("building number", "building"),
        "updated": ("meter last update", "last update"),
    }.items():
        indices[key] = next((i for i, h in enumerate(headers) if any(v == h for v in variants)), None)
    if indices["model"] is None or indices["meter"] is None:
        wb.close()
        raise ValueError("مش لاقي Gateway Name وMeter ID في ملف التحديث السابق.")
    devices = OrderedDict()
    cutoff = None
    for row in it:
        model = canonical_model(row[indices["model"]] if indices["model"] < len(row) else None)
        meter = re.sub(r"\D", "", cell_text(row[indices["meter"]] if indices["meter"] < len(row) else None))
        if not model or not meter:
            continue
        number_match = GATEWAY_NAME.fullmatch(model)
        number = str(int(number_match.group(1))) if number_match else ""
        if not number:
            continue
        rec = devices.setdefault(number, {"installed": None, "meters": [], "updated": {}, "places": {}})
        if meter not in rec["meters"]:
            rec["meters"].append(meter)
        if indices["updated"] is not None and indices["updated"] < len(row):
            stamp = row[indices["updated"]]
            if isinstance(stamp, datetime):
                rec["updated"][meter] = stamp
                cutoff = stamp if cutoff is None or stamp > cutoff else cutoff
            elif stamp:
                parsed = None
                for fmt in ("%d/%m/%Y %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
                    try:
                        parsed = datetime.strptime(str(stamp), fmt)
                        break
                    except ValueError:
                        continue
                if parsed:
                    rec["updated"][meter] = parsed
                    cutoff = parsed if cutoff is None or parsed > cutoff else cutoff
        if indices["place"] is not None and indices["place"] < len(row) and usable(row[indices["place"]]):
            rec["places"][meter] = row[indices["place"]]
    wb.close()
    return devices, cutoff


def read_previous_reports(path: Path):
    """Read cumulative report rows so later runs can preserve them and append events."""
    from openpyxl import load_workbook
    wb = load_workbook(path, read_only=True, data_only=True)
    required = {"update": "Update Daily Report", "publish": "customer PUBLISH"}
    if not all(name in wb.sheetnames for name in required.values()):
        wb.close()
        return None
    reports = {}
    for key, sheet_name in required.items():
        ws = wb[sheet_name]
        rows = []
        for row in ws.iter_rows(min_row=2, values_only=True):
            if not any(value is not None for value in row):
                continue
            rows.append([row[i] if i < len(row) else None for i in range(4)])
        reports[key] = rows
    wb.close()
    return reports


def read_previous_review(path: Path, devices):
    """Read editable modem assignments and still-open issues from Needs Review tabs."""
    from openpyxl import load_workbook
    wb = load_workbook(path, read_only=True, data_only=True)
    current_model = {}
    for modem, rec in devices.items():
        model = f"XL{int(modem):05d}_4GR4"
        for meter in rec["meters"]:
            current_model[str(meter)] = model
    review_rows = []
    fixes = {}
    try:
        for ws in wb.worksheets:
            if not ws.title.lower().startswith("needs review"):
                continue
            rows = ws.iter_rows(values_only=True)
            header = [cell_text(x).lower() for x in next(rows, ())]
            def col(*names):
                return next((i for i, value in enumerate(header) if value in names), None)
            indices = {
                "meter": col("meter no", "meter id", "meter serial", "meter serial number"),
                "modem": col("modem", "gateway name"),
                "id": col("id"), "customer": col("customer"),
                "national_id": col("national id"), "issue": col("issue"),
                "action": col("what to check", "action needed"),
                "date": col("chat date", "meter last update", "date"),
            }
            for row in rows:
                if indices["meter"] is None or indices["meter"] >= len(row):
                    continue
                meter = re.sub(r"\D", "", cell_text(row[indices["meter"]]))
                if not meter:
                    continue
                def get(key):
                    i = indices[key]
                    return row[i] if i is not None and i < len(row) else None
                model = canonical_model(get("modem"))
                stamp = get("date")
                if not isinstance(stamp, datetime) and stamp:
                    for fmt in ("%d/%m/%Y %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
                        try:
                            stamp = datetime.strptime(str(stamp), fmt)
                            break
                        except ValueError:
                            stamp = None
                if not isinstance(stamp, datetime):
                    match = re.search(r"(\d{2}-\d{2}-\d{4})$", ws.title)
                    if match:
                        try:
                            stamp = datetime.strptime(match.group(1), "%d-%m-%Y")
                        except ValueError:
                            stamp = None
                issue_row = {
                    "meter": meter, "model": model,
                    "id": cell_text(get("id")), "customer": cell_text(get("customer")),
                    "national_id": cell_text(get("national_id")),
                    "issue": cell_text(get("issue")), "action": cell_text(get("action")),
                    "date": stamp if isinstance(stamp, datetime) else None,
                }
                review_rows.append(issue_row)
                if model:
                    gateway = GATEWAY_NAME.fullmatch(model)
                    number = str(int(gateway.group(1))) if gateway else None
                    if number and current_model.get(meter) != model:
                        fixes[meter] = {"modem": number, "model": model, "date": issue_row["date"]}
    finally:
        wb.close()
    return review_rows, fixes


def apply_manual_fixes(devices, fixes, default_date=None):
    """Apply modem values entered by the user in a prior Needs Review tab."""
    for meter, fix in fixes.items():
        place = None
        for rec in devices.values():
            if meter in rec["meters"]:
                rec["meters"].remove(meter)
                rec["updated"].pop(meter, None)
                place = rec.get("places", {}).pop(meter, None)
        modem = fix["modem"]
        rec = devices.setdefault(modem, {"installed": fix.get("date") or default_date, "meters": [], "updated": {}, "places": {}})
        if meter not in rec["meters"]:
            rec["meters"].append(meter)
        rec["updated"][meter] = fix.get("date") or default_date
        if place is not None:
            rec["places"][meter] = place


def load_legacy(legacy_path: Path):
    """Read the supplied legacy sheet and index meter serials and modem models."""
    from openpyxl import load_workbook
    wb = load_workbook(legacy_path, read_only=True, data_only=True)
    ws = wb.active
    rows = ws.iter_rows(values_only=True)
    header = next(rows, ())
    headers = [cell_text(x).lower() for x in header]

    def find_col(*names):
        for i, h in enumerate(headers):
            if any(h == name or name in h for name in names):
                return i
        return None

    cols = {
        "customer": find_col("customers name", "customer name"),
        "building": find_col("building"),
        "unit": find_col("unit"),
        "meter": find_col("meters no", "meter serial", "unit serial"),
        "model": find_col("new modem", "unit model", "modem model"),
    }
    if cols["meter"] is None or cols["model"] is None:
        wb.close()
        raise ValueError("مش لاقي عمودي Meters No وnew modem في شيت الـlegacy.")

    by_meter = OrderedDict()
    model_meters = OrderedDict()
    for row in rows:
        def get(key):
            idx = cols[key]
            return row[idx] if idx is not None and idx < len(row) else None

        raw_meter = cell_text(get("meter"))
        meter = re.sub(r"\D", "", raw_meter)
        if not meter:
            continue
        model = canonical_model(get("model"))
        place = get("building") if usable(get("building")) else get("unit") if usable(get("unit")) else get("customer")
        place = place if usable(place) else None
        record = {"meter": meter, "model": model, "place": place}
        by_meter.setdefault(meter, []).append(record)
        if model:
            model_meters.setdefault(model, OrderedDict()).setdefault(meter, []).append(record)
    wb.close()
    return by_meter, model_meters


def choose_legacy_place(records, current_model=None):
    pool = records
    if current_model:
        same_model = [r for r in records if r["model"] == current_model]
        if same_model:
            pool = same_model
    values = OrderedDict()
    for rec in pool:
        val = rec["place"]
        if val is not None:
            values.setdefault(cell_text(val), val)
    if len(values) == 1:
        return next(iter(values.values())), False
    if len(values) > 1:
        return None, True
    return None, False


def load_meter_reference(meter_path: Path):
    """Load Meter.xlsx only as a lookup source; its data is never copied as a sheet."""
    from openpyxl import load_workbook
    wb = load_workbook(meter_path, read_only=True, data_only=True)
    if "Meter" not in wb.sheetnames:
        wb.close()
        raise ValueError("ملف Meter.xlsx لازم يحتوي شيت اسمه Meter.")
    ws = wb["Meter"]
    rows = ws.iter_rows(values_only=True)
    header = [cell_text(x).lower() for x in next(rows, ())]
    required = {"meter": "meter serial number", "meter_id": "id", "customer": "customer", "national_id": "national id"}
    indices = {key: next((i for i, label in enumerate(header) if label == name), None) for key, name in required.items()}
    if any(i is None for i in indices.values()):
        wb.close()
        raise ValueError("مش لاقي Meter Serial Number وCustomer وNational ID في شيت Meter.")
    lookup = OrderedDict()
    for row in rows:
        raw_serial = row[indices["meter"]] if indices["meter"] < len(row) else None
        serial = re.sub(r"\D", "", cell_text(raw_serial))
        if not serial:
            continue
        customer = cell_text(row[indices["customer"]] if indices["customer"] < len(row) else None)
        national_id = cell_text(row[indices["national_id"]] if indices["national_id"] < len(row) else None)
        meter_id = cell_text(row[indices["meter_id"]] if indices["meter_id"] < len(row) else None)
        lookup.setdefault(serial, set()).add((meter_id, customer, national_id))
    wb.close()
    return lookup


def make_workbook(devices, source_path: Path, output_path: Path | None = None, legacy_path: Path | None = None, meter_path: Path | None = None, new_chat_meter_ids=None, batch_date=None, correction_notes=None, unassigned_additions=None, previous_review_rows=None, previous_report_rows=None, report_update_meter_ids=None):
    if not meter_path:
        raise ValueError("اختار ملف Meter.xlsx عشان أعمل شيتَي Update Daily Report وcustomer PUBLISH.")
    legacy_by_meter, legacy_models = load_legacy(legacy_path) if legacy_path else ({}, {})
    meter_reference = load_meter_reference(meter_path)
    output_rows = []
    existing_models = set()
    chat_meter_ids = set()
    counts = {"matched": 0, "unmatched": 0, "ambiguous": 0, "model_corrected": 0, "model_conflicts": 0, "added_models": 0, "added_rows": 0, "skipped_duplicate": 0, "customers_matched": 0, "customers_missing": 0, "customer_conflicts": 0, "meter_ids_matched": 0, "meter_ids_missing": 0, "meter_id_conflicts": 0}
    new_chat_meter_ids = set(new_chat_meter_ids or ())
    correction_notes = correction_notes or {}
    unassigned_additions = unassigned_additions or {}
    previous_review_rows = previous_review_rows or []
    report_update_meter_ids = set(report_update_meter_ids or ())
    for modem, rec in devices.items():
        chat_model = f"XL{int(modem):05d}_4GR4"
        for meter in rec["meters"]:
            meter = str(meter)
            chat_meter_ids.add(meter)
            candidates = legacy_by_meter.get(meter, [])
            if candidates:
                counts["matched"] += 1
            else:
                counts["unmatched"] += 1
            source_models = {r["model"] for r in candidates if r["model"]}
            final_model = chat_model
            if len(source_models) == 1:
                final_model = next(iter(source_models))
                if final_model != chat_model:
                    counts["model_corrected"] += 1
            elif len(source_models) > 1:
                # If the legacy rows conflict, retain the chat model only when
                # it agrees with one of the listed alternatives.
                counts["model_conflicts"] += 1
                if chat_model not in source_models:
                    final_model = chat_model
            place, ambiguous = choose_legacy_place(candidates, final_model)
            if not candidates:
                place = rec.get("places", {}).get(meter)
            if ambiguous:
                counts["ambiguous"] += 1
            if rec["meters"]:
                existing_models.add(final_model)
            output_rows.append([final_model, meter, place, rec["updated"].get(meter)])

    # Import serials only for legacy modem models that never appeared in chat.
    imported_meter_ids = set(chat_meter_ids)
    for model, meters in legacy_models.items():
        if model in existing_models:
            continue
        candidates_for_model = []
        for meter, records in meters.items():
            if meter in imported_meter_ids:
                counts["skipped_duplicate"] += 1
                continue
            all_records = legacy_by_meter.get(meter, records)
            distinct_models = {r["model"] for r in all_records if r["model"]}
            if len(distinct_models) > 1:
                counts["skipped_duplicate"] += 1
                continue
            place, ambiguous = choose_legacy_place(records, model)
            if ambiguous:
                counts["ambiguous"] += 1
            candidates_for_model.append([model, meter, place, None])
            imported_meter_ids.add(meter)
        if candidates_for_model:
            counts["added_models"] += 1
            counts["added_rows"] += len(candidates_for_model)
            output_rows.extend(candidates_for_model)

    # Fill undated legacy rows from the nearest numbered modem with a known date.
    model_dates = {}
    for model, meter, _place, stamp in output_rows:
        match = GATEWAY_NAME.fullmatch(str(model))
        if not match or not isinstance(stamp, datetime):
            continue
        model_number = int(match.group(1))
        if model_number not in model_dates or stamp < model_dates[model_number]:
            model_dates[model_number] = stamp
    inferred_date_meters = set()
    if model_dates:
        for row in output_rows:
            model, meter, _place, stamp = row
            if stamp is not None:
                continue
            match = GATEWAY_NAME.fullmatch(str(model))
            if not match:
                continue
            model_number = int(match.group(1))
            nearest_number = min(model_dates, key=lambda candidate: (abs(candidate - model_number), candidate))
            row[3] = model_dates[nearest_number]
            inferred_date_meters.add(str(meter))

    wb = Workbook()
    ws = wb.active
    ws.title = "Meter Details"
    ws.append(["Gateway Name", "Meter ID", "Building Number", "Meter Last Update"])
    for row in output_rows:
        ws.append(row)
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    ws.sheet_view.showGridLines = False
    widths = [24, 18, 22, 26]
    for i, width in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = width
    for cell in ws[1]:
        cell.font = Font(name="Arial", size=10, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="233B50")
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for row in ws.iter_rows(min_row=2):
        for cell in row:
            cell.font = Font(name="Arial", size=10)
            cell.alignment = Alignment(vertical="center")
        row[0].number_format = "@"
        row[1].number_format = "@"
        row[2].number_format = "@"
        row[3].number_format = "dd/mm/yyyy hh:mm"
        if str(row[1].value) in inferred_date_meters:
            row[3].fill = PatternFill("solid", fgColor="FFF2CC")
            row[3].comment = Comment("تاريخ تقديري مأخوذ من أقرب رقم مودم له تاريخ معروف.", "Meter Report")

    update_ws = wb.create_sheet("Update Daily Report")
    update_ws.append(["ID", "Modem", "Api Status for (create meter request end poient)", "Date"])
    publish_ws = wb.create_sheet("customer PUBLISH")
    publish_ws.append(["Meter NO", "Customer", "ID", "Date"])

    def meter_reference_values(meter):
        candidates = meter_reference.get(str(meter), set())
        if len(candidates) == 1:
            return next(iter(candidates)), "matched"
        if len(candidates) > 1:
            return ("", "", ""), "conflict"
        return ("", "", ""), "missing"

    if previous_report_rows is not None:
        for row in previous_report_rows.get("update", []):
            update_ws.append(row)
        for row in previous_report_rows.get("publish", []):
            publish_ws.append(row)

    output_by_meter = {str(row[1]): row for row in output_rows}
    if previous_report_rows is None:
        report_rows = output_rows
    else:
        report_rows = [output_by_meter[meter] for meter in report_update_meter_ids if meter in output_by_meter]
        for meter, stamp in unassigned_additions.items():
            if meter in report_update_meter_ids and meter not in output_by_meter:
                place, _ = choose_legacy_place(legacy_by_meter.get(meter, []), "")
                report_rows.append(["", meter, place, stamp])
        report_rows.sort(key=lambda row: (row[3] if isinstance(row[3], datetime) else datetime.min, str(row[1])))

    for gateway, meter, place, last_update in report_rows:
        (meter_id, customer, national_id), ref_status = meter_reference_values(meter)
        if ref_status == "matched":
            counts["customers_matched"] += 1
            if meter_id:
                counts["meter_ids_matched"] += 1
            else:
                counts["meter_ids_missing"] += 1
        elif ref_status == "conflict":
            counts["customer_conflicts"] += 1
            counts["meter_id_conflicts"] += 1
        else:
            counts["customers_missing"] += 1
            counts["meter_ids_missing"] += 1
        update_ws.append([meter_id, gateway, "Pending", last_update])
        publish_ws.append([str(meter), customer, national_id, last_update])
        if str(meter) in inferred_date_meters:
            for tab in (update_ws, publish_ws):
                date_cell = tab.cell(row=tab.max_row, column=4)
                date_cell.fill = PatternFill("solid", fgColor="FFF2CC")
                date_cell.comment = Comment("تاريخ تقديري مأخوذ من أقرب رقم مودم له تاريخ معروف.", "Meter Report")

    # The day the pair is named after: the newest reading date in this batch, or the batch's own date.
    row_dates = [row[3] for row in report_rows if isinstance(row[3], datetime)]
    if isinstance(batch_date, datetime):
        row_dates.append(batch_date)
    tab_date = max(row_dates) if row_dates else batch_date
    # That day's rows: every row the report holds for that day, not only the meters seen for the first time.
    # Built from the new-only set, the pair came out empty on any day the report already knew every meter: those
    # rows sat in Update Daily Report with that day's date and were missing from that day's pair.
    day = tab_date.date() if isinstance(tab_date, datetime) else None
    new_rows = [row for row in output_rows if day is not None and isinstance(row[3], datetime) and row[3].date() == day]
    if day is None:
        new_rows = [row for row in output_rows if row[1] in new_chat_meter_ids]
    included_new_ids = {row[1] for row in new_rows}
    for meter, stamp in unassigned_additions.items():
        if meter not in new_chat_meter_ids or meter in included_new_ids:
            continue
        place, _ = choose_legacy_place(legacy_by_meter.get(meter, []), "")
        new_rows.append(["", meter, place, stamp])
        included_new_ids.add(meter)
    row_dates = [row[3] for row in new_rows if isinstance(row[3], datetime)]
    if isinstance(batch_date, datetime):
        row_dates.append(batch_date)
    tab_date = max(row_dates) if row_dates else batch_date
    date_label = tab_date.strftime("%d-%m-%Y") if tab_date else "Undated"
    new_update_ws = wb.create_sheet(f"New Update Daily {date_label}")
    new_update_ws.append(["ID", "Modem", "Api Status for (create meter request end poient)", "Notes"])
    new_customer_ws = wb.create_sheet(f"New Customer Publish {date_label}")
    new_customer_ws.append(["Meter NO", "Customer", "ID"])
    review_rows = OrderedDict()
    for gateway, meter, place, last_update in new_rows:
        (meter_id, customer, national_id), ref_status = meter_reference_values(meter)
        note = correction_notes.get(str(meter), "")
        if not gateway:
            note = (note + "; " if note else "") + "المودم غير محدد في الشات"
        new_update_ws.append([meter_id, gateway, "Pending", note])
        new_customer_ws.append([str(meter), customer, national_id])
        issues = []
        actions = []
        if ref_status == "missing":
            issues.append("العداد غير موجود في Meter.xlsx")
            actions.append("راجع رقم العداد أو أضف بياناته في Meter.xlsx")
        elif ref_status == "conflict":
            issues.append("يوجد أكثر من سجل للعداد في Meter.xlsx")
            actions.append("راجع سجلات Meter.xlsx المتعارضة")
        if not gateway:
            issues.append("المودم غير محدد في الشات")
            actions.append("حدد المودم قبل الرفع")
        if issues:
            review_rows[str(meter)] = [str(meter), gateway, meter_id, customer, national_id, "؛ ".join(issues), "؛ ".join(actions), last_update]

    output_rows_by_meter = {str(row[1]) for row in output_rows}
    for meter, stamp in unassigned_additions.items():
        if str(meter) in output_rows_by_meter or str(meter) in review_rows:
            continue
        (meter_id, customer, national_id), ref_status = meter_reference_values(meter)
        issue = "رسالة الإضافة لا تحدد رقم المودم"
        action = "حدد المودم قبل إدخال العداد في Meter Details والرفع"
        if ref_status == "missing":
            issue += "؛ العداد غير موجود في Meter.xlsx"
            action += "؛ راجع رقم العداد أو أضف بياناته في Meter.xlsx"
        elif ref_status == "conflict":
            issue += "؛ توجد سجلات متعارضة في Meter.xlsx"
            action += "؛ راجع سجلات Meter.xlsx"
        place, _ = choose_legacy_place(legacy_by_meter.get(meter, []), "")
        review_rows[str(meter)] = [str(meter), "", meter_id, customer, national_id, issue, action, stamp]

    counts["new_daily_rows"] = len(new_rows)

    output_rows_by_meter = {str(row[1]): row for row in output_rows}
    for prior in previous_review_rows:
        meter = prior["meter"]
        row = output_rows_by_meter.get(meter)
        gateway = row[0] if row else prior.get("model", "")
        (_, _, _), ref_status = meter_reference_values(meter)
        # A filled modem resolves a missing assignment. Keep the issue only if
        # the Meter.xlsx lookup itself still needs attention.
        if gateway and ref_status == "matched":
            continue
        if meter not in review_rows:
            review_rows[meter] = [
                meter, gateway, prior.get("id", ""), prior.get("customer", ""),
                prior.get("national_id", ""), prior.get("issue", ""),
                prior.get("action", ""), prior.get("date"),
            ]

    if review_rows:
        review_ws = wb.create_sheet(f"Needs Review {date_label}")
        review_ws.append(["Meter NO", "Modem", "ID", "Customer", "National ID", "Issue", "What to check", "Chat Date"])
        for row in review_rows.values():
            review_ws.append(row)
        review_ws.freeze_panes = "A2"
        review_ws.auto_filter.ref = review_ws.dimensions
        review_ws.sheet_view.showGridLines = False
        for i, width in enumerate([18, 24, 28, 42, 36, 54, 54, 22], 1):
            review_ws.column_dimensions[get_column_letter(i)].width = width
        for cell in review_ws[1]:
            cell.font = Font(name="Arial", size=10, bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="233B50")
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        for row in review_ws.iter_rows(min_row=2):
            for cell in row:
                cell.font = Font(name="Arial", size=10)
                cell.alignment = Alignment(vertical="center", wrap_text=True)
                cell.number_format = "@"
            for cell in row[5:7]:
                cell.fill = PatternFill("solid", fgColor="FFF2CC")
            row[7].number_format = "dd/mm/yyyy hh:mm"

    for tab, widths in ((update_ws, [26, 24, 54, 18]), (publish_ws, [18, 40, 22, 18]), (new_update_ws, [26, 24, 54, 42]), (new_customer_ws, [18, 40, 22])):
        tab.freeze_panes = "A2"
        tab.auto_filter.ref = tab.dimensions
        tab.sheet_view.showGridLines = False
        for i, width in enumerate(widths, 1):
            tab.column_dimensions[get_column_letter(i)].width = width
        for cell in tab[1]:
            cell.font = Font(name="Arial", size=10, bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="233B50")
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        for row in tab.iter_rows(min_row=2):
            for cell in row:
                cell.font = Font(name="Arial", size=10)
                cell.alignment = Alignment(vertical="center")
                cell.number_format = "dd/mm/yyyy" if cell.column == 4 and isinstance(cell.value, datetime) else "@"
    out_path = output_path or (Path(__file__).resolve().parent / (source_path.stem + "_Meter_Details.xlsx"))
    wb.save(out_path)
    return out_path, len(output_rows), counts


def run_picker():
    import tkinter as tk
    from tkinter import filedialog, messagebox

    root = tk.Tk()
    root.withdraw()
    txt = filedialog.askopenfilename(title="اختار تصدير الشات النصي", filetypes=[("Chat text", "*.txt"), ("All files", "*.*")])
    if not txt:
        return
    legacy = filedialog.askopenfilename(title="اختار شيت الـlegacy للعمارات والمودمات", filetypes=[("Excel workbook", "*.xlsx")])
    if not legacy:
        return
    meter_file = filedialog.askopenfilename(title="اختار ملف Meter.xlsx للبحث عن اسم العميل والرقم القومي", filetypes=[("Excel workbook", "*.xlsx")])
    if not meter_file:
        return
    previous = None
    if messagebox.askyesno("تحديث التقرير السابق", "هل تريد إضافة شات اليوم على آخر ملف Meter Details مع الحفاظ على البيانات والموديمات المحفوظة؟"):
        previous = filedialog.askopenfilename(title="اختار آخر تقرير Meter Details", filetypes=[("Excel workbook", "*.xlsx")]) or None
        if not previous:
            return
    out = filedialog.asksaveasfilename(
        title="احفظ ملف Meter Details",
        initialdir=str(Path(__file__).resolve().parent),
        initialfile=Path(txt).stem + "_Meter_Details.xlsx",
        defaultextension=".xlsx",
        filetypes=[("Excel workbook", "*.xlsx")],
    )
    if not out:
        return
    try:
        messages = parse_chat(Path(txt).read_text(encoding="utf-8-sig", errors="replace"))
        initial, cutoff = read_previous(Path(previous)) if previous else (None, None)
        previous_review_rows, manual_fixes = read_previous_review(Path(previous), initial or {}) if previous else ([], {})
        previous_meter_ids = {meter for rec in (initial or {}).values() for meter in rec["meters"]}
        daily_cutoff = first_run_daily_cutoff(messages, cutoff)
        fresh_meter_ids, batch_date = collect_chat_updates(messages, daily_cutoff)
        new_meter_ids = fresh_meter_ids - previous_meter_ids
        new_meter_ids.update(manual_fixes)
        report_update_meter_ids = set(fresh_meter_ids) | set(manual_fixes)
        correction_notes = collect_correction_notes(messages, daily_cutoff)
        correction_notes.update({meter: "تم تحديد المودم من شيت المراجعة" for meter in manual_fixes})
        unassigned_additions = collect_unassigned_additions(messages, daily_cutoff)
        devices = process_messages(messages, initial, cutoff)
        apply_manual_fixes(devices, manual_fixes, batch_date)
        previous_report_rows = read_previous_reports(Path(previous)) if previous else None
        output, meter_count, counts = make_workbook(devices, Path(txt), Path(out), Path(legacy), Path(meter_file), new_meter_ids, batch_date, correction_notes, unassigned_additions, previous_review_rows, previous_report_rows, report_update_meter_ids)
        mode = "اتحدّث التقرير السابق" if previous else "اتعمل تقرير جديد"
        messagebox.showinfo("خلص الملف", f"{mode}:\n{output}\n\nالعدادات: {meter_count}\nمقاس اليوم الجديد: {counts['new_daily_rows']}\nموديلات legacy جديدة: {counts['added_models']}\nصفوف legacy جديدة: {counts['added_rows']}\nمطابقات ID: {counts['meter_ids_matched']}\nID بلا مطابقة: {counts['meter_ids_missing']}\nمطابقات ملتبسة: {counts['meter_id_conflicts']}")
    except Exception as exc:
        messagebox.showerror("تعذر إنشاء الملف", str(exc))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build the Meter Details sheet from a WhatsApp chat export.")
    parser.add_argument("--input", help="Path to a WhatsApp-exported TXT file")
    parser.add_argument("--legacy", help="Path to the legacy workbook with meter serials and modem models")
    parser.add_argument("--meter", help="Path to Meter.xlsx used for customer and National ID lookup")
    parser.add_argument("--previous", help="Optional prior Meter Details workbook to update incrementally")
    parser.add_argument("--output", help="Optional output XLSX path")
    args = parser.parse_args()
    if args.input:
        in_path = Path(args.input)
        if not args.legacy:
            parser.error("--legacy is required when --input is used")
        if not args.meter:
            parser.error("--meter is required when --input is used")
        chat_messages = parse_chat(in_path.read_text(encoding="utf-8-sig", errors="replace"))
        initial, cutoff = read_previous(Path(args.previous)) if args.previous else (None, None)
        previous_review_rows, manual_fixes = read_previous_review(Path(args.previous), initial or {}) if args.previous else ([], {})
        previous_meter_ids = {meter for rec in (initial or {}).values() for meter in rec["meters"]}
        daily_cutoff = first_run_daily_cutoff(chat_messages, cutoff)
        fresh_meter_ids, batch_date = collect_chat_updates(chat_messages, daily_cutoff)
        new_meter_ids = fresh_meter_ids - previous_meter_ids
        new_meter_ids.update(manual_fixes)
        report_update_meter_ids = set(fresh_meter_ids) | set(manual_fixes)
        correction_notes = collect_correction_notes(chat_messages, daily_cutoff)
        correction_notes.update({meter: "تم تحديد المودم من شيت المراجعة" for meter in manual_fixes})
        unassigned_additions = collect_unassigned_additions(chat_messages, daily_cutoff)
        device_data = process_messages(chat_messages, initial, cutoff)
        apply_manual_fixes(device_data, manual_fixes, batch_date)
        previous_report_rows = read_previous_reports(Path(args.previous)) if args.previous else None
        out, count, stats = make_workbook(device_data, in_path, Path(args.output) if args.output else None, Path(args.legacy), Path(args.meter), new_meter_ids, batch_date, correction_notes, unassigned_additions, previous_review_rows, previous_report_rows, report_update_meter_ids)
        mode = "updated" if args.previous else "created"
        print(f"Saved ({mode}) {out}\nModems: {len(device_data)}\nMeter rows: {count}\nNew daily meter rows: {stats['new_daily_rows']}\nLegacy rows matched: {stats['matched']}\nLegacy rows unmatched: {stats['unmatched']}\nMeter-to-modem assignments changed to legacy: {stats['model_corrected']}\nConflicting legacy model references: {stats['model_conflicts']}\nNew legacy models: {stats['added_models']}\nNew legacy meter rows: {stats['added_rows']}\nUpdate Daily Report ID matches: {stats['meter_ids_matched']}\nUpdate Daily Report IDs missing: {stats['meter_ids_missing']}\nConflicting ID references: {stats['meter_id_conflicts']}\nCustomer serials missing: {stats['customers_missing']}\nConflicting customer matches: {stats['customer_conflicts']}\nAmbiguous places: {stats['ambiguous']}\nSkipped duplicate meters: {stats['skipped_duplicate']}")
    else:
        run_picker()
