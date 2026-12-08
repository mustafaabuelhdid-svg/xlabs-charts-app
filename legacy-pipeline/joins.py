import config as C
import pandas as pd, numpy as np, re, unicodedata
pd.set_option('display.width',300); pd.set_option('display.max_columns',60); pd.set_option('display.max_colwidth',70)
m=pd.read_pickle(C.M_PKL); c=pd.read_pickle(C.C_PKL); l=pd.read_pickle(C.L_PKL)
l.columns=[x.strip() for x in l.columns]

def norm_ar(s):
    if pd.isna(s): return ''
    s=str(s)
    s=re.sub(r'[\u064B-\u0652\u0640]','',s)
    s=s.replace('أ','ا').replace('إ','ا').replace('آ','ا').replace('ى','ي').replace('ة','ه').replace('ؤ','و').replace('ئ','ي')
    s=re.sub(r'\s+',' ',s).strip()
    return s
def norm_key(s):
    if pd.isna(s): return ''
    s=str(s).strip()
    if s in ('0','nan',''): return ''
    return s
def norm_digits(s):
    s=norm_key(s)
    if not s: return ''
    s=re.sub(r'\.0$','',s)
    return s

m['k_serial']=m['Meter Serial Number'].map(norm_digits)
m['k_app']=m['Customer Application'].map(norm_key)
m['k_cust']=m['Customer'].map(norm_ar)
m['k_id']=m['ID'].map(norm_key)
c['k_name']=c['Customer Name'].map(norm_ar)
c['k_id']=c['ID'].map(norm_key)
l['k_serial']=l['Meters No'].map(norm_digits)
l['k_app']=l['Customer Application'].map(norm_key)
l['k_cust']=l['Customers Name'].map(norm_ar)

print("=== KEY 1: Meter.Serial -> legacy.Meters No")
ls=l[l['k_serial']!='']
dup_l=ls['k_serial'].duplicated(keep=False).sum()
print("legacy rows with key:",len(ls),"dup-key rows:",dup_l)
ms=set(m['k_serial']); ll=set(ls['k_serial'])
print("meter serials matching legacy:", len(ms&ll), "of", len(ms), f"= {len(ms&ll)/len(ms):.1%}")
print("meter ROWS matching:", m['k_serial'].isin(ll).sum(), "of", len(m))
print("legacy rows matching a meter:", ls['k_serial'].isin(ms).sum(), "of", len(ls))
unmatched = sorted(ms-ll)[:15]
print("meter serials NOT in legacy (sample):", unmatched)
print("legacy-only serials (sample):", sorted(ll-ms)[:15])
print("legacy serials not in meter:", len(ll-ms))

print("\n=== KEY 2: Meter.Customer Application -> legacy.Customer Application")
la=l[l['k_app']!='']
print("legacy rows with app key:",len(la), "unique", la['k_app'].nunique(), "dup rows", la['k_app'].duplicated(keep=False).sum())
ma=set(m['k_app']); laa=set(la['k_app'])
print("meter app keys matching legacy:", len(ma&laa), "of", len(ma), f"= {len(ma&laa)/len(ma):.1%}")
print("meter ROWS with app matching:", m['k_app'].isin(laa).sum(), "of", len(m))

print("\n=== KEY 3: Meter.Customer -> Customer.Customer Name")
print("customer name keys: unique", c['k_name'].nunique(), "of", len(c), "dup rows", c['k_name'].duplicated(keep=False).sum())
dupc=c[c['k_name'].duplicated(keep=False)&(c['k_name']!='')]
print("example dup customer names:\n", dupc.sort_values('k_name')[['Sr','Customer Name','National ID']].head(8).to_string())
mc=set(m['k_cust']); cc=set(c['k_name'])
print("meter customer names matching:", len(mc&cc), "of", len(mc), f"= {len(mc&cc)/len(mc):.1%}")
print("meter ROWS matching:", m['k_cust'].isin(cc).sum(), "of", len(m))
print("meter rows blank customer:", (m['k_cust']=='').sum())
unm=[x for x in mc-cc][:10]
print("unmatched meter customer names (sample):", unm)
# ambiguity: one name -> multiple customer rows
amb = c[c['k_name']!=''].groupby('k_name').size()
print("customer names mapping to >1 row:", (amb>1).sum())
print("\n=== KEY 4: Meter.ID")
print("Meter.ID matches Customer.National ID:", m['k_id'].isin(set(c['National ID'].astype(str).str.strip())).sum())
print("Meter.ID matches Customer.ID:", m['k_id'].isin(set(c['k_id'])).sum())
print("Meter.ID matches legacy serials:", m['k_id'].isin(ll).sum())
print("Meter.ID matches legacy app:", m['k_id'].isin(laa).sum())
print("\n=== legacy new modem / modem cols")
print("legacy new modem non-null:", l['new modem'].notna().sum(), "non-zero:", (l['new modem'].map(norm_key)!='').sum())
print("legacy meter type by new modem present:\n", pd.crosstab(l['meter type'].fillna('NA'), l['new modem'].map(norm_key)!='').to_string())
print("meter Modem non-null:", m['Modem'].notna().sum(), " Sim non-null:", m['Sim'].notna().sum())
print("meter modem type prefix:\n", m['Modem'].astype(str).str.extract(r'^([A-Za-z]+)')[0].value_counts(dropna=False).head(10).to_string())
m.to_pickle(C.M2_PKL); c.to_pickle(C.C2_PKL); l.to_pickle(C.L2_PKL)
