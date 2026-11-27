# usage: python3 gen_dash_data.py RECHARGES.xlsx PROJECT_DIR YYYY-MM-DD [SEED_DIR]  (SEED_DIR: also write seed/<date>.json for the Railway app)
import openpyxl,json,os,sys,datetime
from collections import Counter,defaultdict
xlsx,proj,day=sys.argv[1:4]
seed_dir=sys.argv[4] if len(sys.argv)>4 else None
home=os.path.expanduser('~/snap/')
mu=json.load(open(home+'meter_unit_rows.json',encoding='utf-8'))
mu_unit={}
for r in mu[1:]: mu_unit.setdefault(r[3],[]).append(r[0])
wl={r[0]:r[1] for r in json.load(open('/tmp/wl_keep.json',encoding='utf-8'))[1:]}
rows=list(openpyxl.load_workbook(xlsx,read_only=True).active.iter_rows(values_only=True))[1:]
meaning={'شاشه العداد لاتعمل':'شاشة العداد لا تعمل','timed out':'انتهت مهلة الاتصال بالعداد','N-A':'بدون حالة (غير موجود في شيت المشاكل)','لا يوجد عداد':'لا يوجد عداد في الوحدة','كابل':'مشكلة في الكابل','[Errno 104] Connection reset by peer':'العداد قطع الاتصال','DLMS Add Charge operation failed':'فشلت عملية الشحن (DLMS)','modem off':'الموديم مطفأ','battery off':'البطارية مطفأة','مشكله في السلك':'مشكلة في السلك','مفكوك':'العداد مفكوك'}
ship=Counter();met=defaultdict(set);bld=defaultdict(lambda:[0,set(),0]);hours=Counter();hprob=Counter();amt=0;amtp=0;allm=set()
for r in rows:
    m=str(r[2]) if r[2] is not None else ''
    unit=r[4] or ''
    if not m and unit:
        c=mu_unit.get(unit,[])
        if len(c)==1: m=c[0]
    p=wl.get(m,'N-A') if m else 'N-A'
    ship[p]+=1; key=m or 'u:'+unit; met[p].add(key); allm.add(key)
    b=unit.split('-')[1] if unit.count('-')>=2 else 'غير معروف'
    bld[b][0]+=1; bld[b][1].add(key)
    h=int((float(r[3])%1)*24) if r[3] else 0
    hours[h]+=1
    isp = p!='N-A'
    if isp: bld[b][2]+=1; hprob[h]+=1
    a=float(r[1] or 0); amt+=a; amtp+=a if isp else 0
tot=len(rows); na=ship['N-A']
order=sorted([k for k in ship if k!='N-A'],key=lambda k:-ship[k])
types=[{'key':k,'label':k if k not in meaning else meaning[k],'raw':k,'meters':len(met[k]),'shipments':ship[k]} for k in order]
if na: types.append({'key':'N-A','label':meaning['N-A'],'raw':'N-A','meters':len(met['N-A']),'shipments':na})
top=sorted(bld.items(),key=lambda x:-x[1][2])[:10]
data={'date':day,'totals':{'shipments':tot,'meters':len(allm),'problemShipments':tot-na,'problemMeters':len(allm)-len(met['N-A']),'naShipments':na,'naMeters':len(met['N-A']),'amount':round(amt),'problemAmount':round(amtp)},
'types':types,'buildings':[{'code':b,'shipments':v[0],'meters':len(v[1]),'problem':v[2]} for b,v in top],
'hours':[{'h':h,'shipments':hours[h],'problem':hprob[h]} for h in range(24)]}
hp=home+'history.json'
hist=json.load(open(hp)) if os.path.exists(hp) else []
hist=[x for x in hist if x['date']!=day]+[{'date':day,'shipments':tot,'meters':len(allm),'problemPct':round((tot-na)/tot*100,1)}]
hist.sort(key=lambda x:x['date']); json.dump(hist,open(hp,'w'))
if seed_dir:
    os.makedirs(seed_dir,exist_ok=True); json.dump(data,open(f'{seed_dir}/{day}.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
data['history']=hist
open(proj+'/src/data.ts','w',encoding='utf-8').write('export const data = '+json.dumps(data,ensure_ascii=False,indent=1)+' as const;\n')
print(json.dumps(data,ensure_ascii=False)[:1500])
