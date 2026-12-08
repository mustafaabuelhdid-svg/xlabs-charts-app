import config as C
import json,re,collections,datetime as dt,pandas as pd,pickle
P=json.load(open(C.PARSED_JSON))
hdr=re.compile(r"^\[(\d{1,2}/\d{1,2}/\d{4}), (\d{1,2}:\d{2} [AP]M)\] ([^:]{1,40}?): ?(.*)$")
byline={};cur=None
for i,l in enumerate(open(C.EXPORT_FILE,encoding='utf-8').read().split('\n'),1):
    m=hdr.match(l)
    if m: cur=i;byline[cur]=(m.group(1),m.group(2),m.group(3),m.group(4))
    elif cur: byline[cur]=byline[cur][:3]+(byline[cur][3]+'\n'+l,)
def dk(d):
    a,b,c=d.split('/');return dt.date(int(c),int(a),int(b))
SUP={'Abonema','Alaa Ramdan'}
ev=[]  # (line, kind, payload)
for b in P['blocks']:
    if not b['serials']: continue
    d,t,a,txt=byline[b['line']]
    first=txt.split('\n')[0].strip()
    comment = (a in SUP) and not first.startswith('مودم')
    ev.append((b['line'],'block',b,comment))
for x in P['corr']: ev.append((x['line'],'corr',x,False))
ev.sort(key=lambda e:(dk(e[2]['date']),e[0]))
mlist={}      # modem -> list
mbld={}
owner=collections.defaultdict(set)  # meter -> modems
def mod_seen(m): return m in mlist
rows=[]       # dict(date,modem,meter,type,bld)
def add(d,mod,s,t,bld): rows.append(dict(date=d,modem=mod,meter=s,type=t,bld=bld))
for line,kind,x,comment in ev:
    d=dk(x['date'])
    if kind=='corr':
        old,new=x['old'],x['new']
        mods=[m for m in owner.get(old,())] or []
        if x.get('modem'): mods=[x['modem']]
        for mod in mods:
            if old in mlist.get(mod,[]):
                L=mlist[mod];L[L.index(old)]=new if new not in L else new
                owner[old].discard(mod);owner[new].add(mod)
                add(d,mod,new,'Corrected',mbld.get(mod))
        continue
    if comment and mod_seen(x['modem']): continue
    mod=x['modem'];S=list(dict.fromkeys(x['serials']));bld=x.get('building')
    if mod not in mlist:
        mlist[mod]=S;mbld[mod]=bld
        for s in S: owner[s].add(mod);add(d,mod,s,'Registered',bld)
        continue
    L=mlist[mod];added=[s for s in S if s not in L]
    ov=len(set(S)&set(L))
    if ov*2<len(S) and len(added)>3:
        # mostly different list: modem re-used / replaced -> registered anew
        for s in L: owner[s].discard(mod)
        mlist[mod]=list(S);mbld[mod]=bld
        for s in S: owner[s].add(mod);add(d,mod,s,'Registered',bld)
        continue
    if bld and mbld.get(mod) and str(bld)!=str(mbld[mod]):
        for s in L: add(d,mod,s,'Building corrected',bld)
        mbld[mod]=bld
    for s in added:
        others=[o for o in owner.get(s,()) if o!=mod]
        if others:
            for o in others:
                if s in mlist.get(o,[]): mlist[o].remove(s)
                owner[s].discard(o)
            add(d,mod,s,'Moved',bld or mbld.get(mod))
        else: add(d,mod,s,'Added',bld or mbld.get(mod))
        L.append(s);owner[s].add(mod)
df=pd.DataFrame(rows)
df.to_pickle(C.SIM_ROWS)
print(df['type'].value_counts().to_dict(), len(mlist),'modems', len({s for s in owner if owner[s]}),'meters')
