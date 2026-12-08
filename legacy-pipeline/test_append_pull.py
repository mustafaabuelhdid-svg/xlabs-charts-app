import subprocess, json, os, shutil, sys
D='/tmp/apt'; PIPE=os.path.dirname(os.path.abspath(__file__))
def setup(export, ids=None):
    shutil.rmtree(D, ignore_errors=True); os.makedirs(D)
    open(D+'/export.txt','w',encoding='utf-8').write(export)
    json.dump(ids or {"ids":{}}, open(D+'/ids.json','w'))
def pull(rows):
    open(D+'/wa_pull.jsonl','w',encoding='utf-8').write('\n'.join(json.dumps(r,ensure_ascii=False) for r in rows)+'\n')
def run(*a):
    env=dict(os.environ, EXPORT_FILE=D+'/export.txt', LAST_IDS=D+'/ids.json', PIPELINE_TMP=D)
    p=subprocess.run(['python3','append_pull.py',*a],cwd=PIPE,env=env,capture_output=True,text=True)
    return p.returncode, p.stdout+p.stderr
def R(i,t,who,txt): return {"id":i,"pre":"[%s] %s: "%(t,who),"txt":txt}
base="[12/7/2026, 9:00 PM] A: مودم 1450 عمارة 508\n10416016\n10417087\n"
ok=True
def check(name,cond,out=''):
    global ok; ok&=bool(cond); print(('PASS ' if cond else 'FAIL ')+name); 
    if not cond: print(out)

# 1 same minute, same sender, same first line, different body: both kept; rerun adds nothing
setup(base)
pull([R('m1','12/7/2026, 9:30 PM','A','مودم 1601 عمارة 530\n10419999'),R('m2','12/7/2026, 9:30 PM','A','مودم 1601 عمارة 530\n10418888')])
c,o=run(); e=open(D+'/export.txt',encoding='utf-8').read()
check('two same-minute blocks with the same first line are both appended', c==0 and '10419999' in e and '10418888' in e, o)
c,o=run(); check('rerun appends nothing', c==0 and 'appended 0' in o, o)
# 2 edit detection
pull([R('m1','12/7/2026, 9:30 PM','A','مودم 1601 عمارة 530\n10419990')])
c,o=run(); e2=open(D+'/export.txt',encoding='utf-8').read()
chg=open(D+'/legacy-modem-changes.jsonl',encoding='utf-8').read().splitlines() if os.path.exists(D+'/legacy-modem-changes.jsonl') else []
cj=json.loads(chg[0]) if chg else {}
check('an edited message rewrites its own block in the main export',
      c==0 and 'EDITED and rewritten' in o and '10419990' in e2 and '10419999' not in e2 and '10418888' in e2, o)
check('the change log keeps old and new text, the modem and the meters that changed',
      cj.get('was','').count('10419999')==1 and cj.get('now','').count('10419990')==1
      and cj.get('modem')=='1601' and cj.get('meters_added')==['10419990'] and cj.get('meters_removed')==['10419999'], str(cj))
c,o=run(); chg2=open(D+'/legacy-modem-changes.jsonl',encoding='utf-8').read().splitlines()
check('a second pull of the same edited text writes no second change record', c==0 and len(chg2)==1, o)
# 3 future timestamp
setup(base); pull([R('f1','12/30/2026, 9:30 PM','A','مودم 1601 عمارة 530\n10419999')])
c,o=run(); check('a future-dated message refuses the whole batch', c==2 and 'future' in o and open(D+'/export.txt',encoding='utf-8').read()==base, o)
# 4 unknown header format
setup(base); pull([{"id":"x","pre":"weird header","txt":"مودم 1 عمارة 1"}])
c,o=run(); check('an unknown header format refuses', c==2 and 'does not know' in o, o)
# 5 constant shift of messages already in the export
setup("[12/7/2026, 9:00 PM] A: مودم 1450 عمارة 508\n10416016\n[12/7/2026, 9:05 PM] A: مودم 1451 عمارة 509\n10416017\n")
pull([R('s1','12/7/2026, 11:00 PM','A','مودم 1450 عمارة 508\n10416016'),R('s2','12/7/2026, 11:05 PM','A','مودم 1451 عمارة 509\n10416017')])
c,o=run(); check('messages that come back shifted by a constant offset refuse', c==2 and 'shifted' in o, o)
# 6 late arrival older than the tail but inside the window
setup(base+"[12/7/2026, 10:00 PM] B: مودم 1500 عمارة 1\n10410000\n")
pull([R('l1','12/7/2026, 9:40 PM','A','مودم 1460 عمارة 512\n10416555')])
c,o=run(); check('a late arrival inside the window is appended', c==0 and '10416555' in open(D+'/export.txt',encoding='utf-8').read(), o)
# 7 deleted placeholder
setup(base); pull([R('d1','12/7/2026, 9:30 PM','A','تم حذف هذه الرسالة')])
c,o=run(); check('a deleted-message placeholder is skipped', c==0 and 'appended 0' in o and 'deleted-placeholders 1' in o, o)
# 8 dry run
setup(base); pull([R('n1','12/7/2026, 9:30 PM','A','مودم 1601 عمارة 530\n10419999')])
c,o=run('--dry-run'); check('dry run writes nothing', c==0 and 'WOULD APPEND' in o and open(D+'/export.txt',encoding='utf-8').read()==base and json.load(open(D+'/ids.json'))['ids']=={}, o)
# 9 Arabic header and arabic digits
setup(base); pull([{"id":"ar1","pre":"[٩:٣٠ م، ٢٠٢٦/١٢/٧] A: ","txt":"مودم ١٦٠١ عمارة ٥٣٠\n10419999"}])
c,o=run(); check('Arabic-format header is read', c==0 and '9:30 PM' in open(D+'/export.txt',encoding='utf-8').read(), o)
print('ALL PASS' if ok else 'SOME FAILED'); sys.exit(0 if ok else 1)
