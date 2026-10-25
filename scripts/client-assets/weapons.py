"""Lists every blueprint with a HUD texture along its inheritance chain (weapon-rows.json): class, display name, texture, setter, projectile."""
import sys,json,csv,os,re,collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import WORK
from lib import *
# extracted textures: package path -> (w,h,fmt,sha) from reports
tex={}
for d in ['tex-weapons','tex-ui','tex-refs']:
    rep=f'{WORK}out/{d}/_report.tsv'
    for line in open(rep):
        f=line.rstrip('\n').split('\t')
        if len(f)<5: continue
        key=f[0][:-len('.uasset')]
        if key.startswith('SquadGame/Content/'): gp='/Game/'+key[len('SquadGame/Content/'):]
        else:
            m=re.match(r'SquadGame/Plugins/(?:.*/)?([^/]+)/Content/(.*)',key); gp='/'+m.group(1)+'/'+m.group(2) if m else key
        tex[gp]={'w':int(f[1]),'h':int(f[2]),'fmt':f[3],'sha':f[4],'dir':d,'key':f[0]}
rows=[]
for p in sorted(IDX):
    if not p.startswith('/Game/'): continue
    base=p.rsplit('/',1)[1]
    if not base.startswith('BP_') or not cls_export(p): continue
    v,src=prop(p,'HUDSelectedTexture')
    if not v: continue
    texpkg=pk(v['ObjectPath'])
    name,_=prop(p,'DisplayName')
    wc,_=prop(p,'WeaponConfig')
    proj=objname(wc.get('ProjectileClass')) if isinstance(wc,dict) and wc.get('ProjectileClass') else None
    rows.append({'class':base[3:],'pkg':p,'display':ftext(name) or '','tex':texpkg,'texname':texpkg.rsplit('/',1)[1],'src':src,'own':src==p,'proj':pk(proj) if proj else '','extracted':texpkg in tex})
json.dump(rows,open(WORK+'weapon-rows.json','w'))
print(len(rows), sum(r['extracted'] for r in rows), len({r['tex'] for r in rows}))
print([r['tex'] for r in rows if not r['extracted']][:20])
