"""config.py - كل المسارات والقيم القابلة للتغيير في مكان واحد.

كل قيمة ليها متغير بيئة بيغلبها. لو المتغير مش موجود، بيستخدم القيمة الافتراضية
اللي تحت (اللي هي مسارات السيرفر الحالي).

مفيش أي باسورد أو توكن في الملف ده ولا في أي سكربت تاني:
مفتاح الرفع بيتقرأ من الملف اللي في المتغير LEGACY_KEY_FILE.
"""
import os

def _p(env, default):
    return os.environ.get(env, default)

# ---------- ملفات الإدخال ----------
EXPORT_FILE = _p("EXPORT_FILE", "/downloads/legacy-modem-whatsapp-export-2026-12-06-5a5540e2.txt")
LAST_IDS = _p("LAST_IDS", "/downloads/legacy-modem-last-ids.json")
METER_XLSX = _p("METER_XLSX", "/downloads/Meter (7)-6adc6e48.xlsx")
CUSTOMER_XLSX = _p("CUSTOMER_XLSX", "/downloads/Customer (1)-f43ec585.xlsx")
LEGACY_XLSX = _p("LEGACY_XLSX", "/downloads/legacy amjad meter 12-6-2026-78bd482e.xlsx")
HIS_XLSX = _p("HIS_XLSX", "/downloads/New Microsoft Excel Worksheet-d597d2cd.xlsx")

# ---------- ملفات وسيطة ----------
TMP = _p("PIPELINE_TMP", "/tmp")
M_PKL = os.path.join(TMP, "m.pkl")
C_PKL = os.path.join(TMP, "c.pkl")
L_PKL = os.path.join(TMP, "l.pkl")
M2_PKL = os.path.join(TMP, "m2.pkl")
C2_PKL = os.path.join(TMP, "c2.pkl")
L2_PKL = os.path.join(TMP, "l2.pkl")
PARSED_JSON = os.path.join(TMP, "parsed2.json")
SIM_ROWS = os.path.join(TMP, "sim_rows.pkl")
PULL_JSONL = os.path.join(TMP, "wa_pull.jsonl")

# ---------- مخرجات البناء ----------
BY_DATE_DIR = _p("BY_DATE_DIR", "/downloads/legacy-by-date-v2")
ALL_DIR = _p("ALL_DIR", "/downloads/legacy-all-union-v2")

# ---------- التطبيق ----------
APP_BASE = _p("APP_BASE", "https://xlabs-charts-production.up.railway.app")
