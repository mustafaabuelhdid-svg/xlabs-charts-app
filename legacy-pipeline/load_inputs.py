#!/usr/bin/env python3
"""Step 0 for the canonical pipeline: load the three reference workbooks and pickle
them where joins.py expects (/tmp/m.pkl, /tmp/c.pkl, /tmp/l.pkl)."""
import config as C
import pandas as pd

METER = C.METER_XLSX
CUST = C.CUSTOMER_XLSX
LEG = C.LEGACY_XLSX

m = pd.read_excel(METER, sheet_name='Meter', dtype=str)
c = pd.read_excel(CUST, sheet_name='Customer', dtype=str)
l = pd.read_excel(LEG, sheet_name='Sheet1', dtype=str)
for name, df in (('METER', m), ('CUSTOMER', c), ('LEGACY', l)):
    print(name, df.shape)
m.to_pickle(C.M_PKL)
c.to_pickle(C.C_PKL)
l.to_pickle(C.L_PKL)
print('pickled to /tmp/m.pkl /tmp/c.pkl /tmp/l.pkl')
