import json, os, shutil, subprocess, sys, time
HERE = os.path.dirname(os.path.abspath(__file__)); D = '/tmp/wsnap'
G = '120363000000000000@g.us'
ok = True
def check(name, cond, out=''):
    global ok; ok &= bool(cond); print(('PASS ' if cond else 'FAIL ') + name)
    if not cond: print(out)
def env(): return dict(os.environ, PIPELINE_TMP=D, EXPORT_FILE=D + '/export.txt', LAST_IDS=D + '/ids.json')
def fresh(hb=True, connected=True, group=True, age=0):
    shutil.rmtree(D, ignore_errors=True); os.makedirs(D)
    open(D + '/export.txt', 'w', encoding='utf-8').write('[12/1/2026, 9:00 AM] A: مودم 1 عمارة 1\n10410000\n')
    json.dump({'ids': {}}, open(D + '/ids.json', 'w'))
    if hb: json.dump({'at': int((time.time() - age) * 1000), 'connected': connected, 'group_ok': group}, open(D + '/wa_listener.heartbeat', 'w'))
def spool(lines): open(D + '/wa_spool.jsonl', 'w', encoding='utf-8').write(''.join(lines))
def snap(): p = subprocess.run([sys.executable, 'wa_snapshot.py'], cwd=HERE, env=env(), capture_output=True, text=True); return p.returncode, p.stdout + p.stderr
def pulled(): return [json.loads(l) for l in open(D + '/wa_pull.jsonl', encoding='utf-8') if l.strip()]
now = int(time.time())
def msg(i, ts, txt, who='A'): return json.dumps({'kind': 'msg', 'id': i, 'ts': ts, 'who': who, 'pre': '[12/8/2026, 1:00 AM] %s: ' % who, 'txt': txt}, ensure_ascii=False) + '\n'

for name, kw in [('no heartbeat', dict(hb=False)), ('stale heartbeat', dict(age=3600)), ('not connected', dict(connected=False)), ('group missing', dict(group=False))]:
    fresh(**kw); spool([msg('a', now - 60, 'x')]); c, o = snap()
    check('a dead or blind listener refuses (%s)' % name, c == 6 and not os.path.exists(D + '/wa_pull.jsonl'), o)

fresh(); spool([msg('a', now - 300, 'first'), json.dumps({'kind': 'edit', 'id': 'a', 'ts': now - 200, 'txt': 'edited'}) + '\n',
                msg('b', now - 250, 'will be deleted'), json.dumps({'kind': 'revoke', 'id': 'b', 'ts': now - 100}) + '\n',
                json.dumps({'kind': 'edit', 'id': 'ghost', 'ts': now - 90, 'txt': 'orphan'}) + '\n',
                msg('old', now - 10 * 86400, 'too old'), '{"kind": "msg", "id": "half'])
c, o = snap(); r = {x['id']: x['txt'] for x in pulled()}
check('latest text wins, delete becomes the placeholder, orphan edit and old message dropped, half-written line ignored',
      c == 0 and r == {'a': 'edited', 'b': 'تم حذف هذه الرسالة'} and '1 edit/delete' in o, o + str(r))

# end to end: the real normalizer -> spool -> snapshot -> append_pull
fresh()
js = ("const N=require('./wa_normalize');const G=%r;const t=Math.floor(Date.now()/1000);"
      "const mk=(id,ts,txt)=>({key:{remoteJid:G,id,participant:'201001112223@s.whatsapp.net'},messageTimestamp:ts,pushName:'Aboneema',message:{conversation:txt}});"
      "for(const m of [mk('E1',t-7200,'مودم 1450 عمارة 508\\n10416016\\n10417087'),mk('E2',t-3600,'مودم 1527 عمارة 520\\n10418542')])"
      "for(const r of N.toRecords(m,{groupJid:G,names:{}}))console.log(JSON.stringify(r));") % G
rec = subprocess.run(['node', '-e', js], cwd=HERE, capture_output=True, text=True).stdout
open(D + '/wa_spool.jsonl', 'w', encoding='utf-8').write(rec)
c, o = snap(); check('end to end: snapshot reads the normalizer output', c == 0 and len(pulled()) == 2, o)
p = subprocess.run([sys.executable, 'append_pull.py'], cwd=HERE, env=env(), capture_output=True, text=True)
e = open(D + '/export.txt', encoding='utf-8').read()
check('end to end: append_pull accepts it and writes both blocks in export format', p.returncode == 0 and '10416016' in e and '10418542' in e and 'Aboneema: مودم 1527' in e, p.stdout + p.stderr)
p2 = subprocess.run([sys.executable, 'append_pull.py'], cwd=HERE, env=env(), capture_output=True, text=True)
check('end to end: a second cycle on the same spool appends nothing', p2.returncode == 0 and 'appended 0' in p2.stdout, p2.stdout + p2.stderr)
print('ALL PASS' if ok else 'FAILED'); sys.exit(0 if ok else 1)
