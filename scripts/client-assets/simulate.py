"""Resolves every planned class with the matching rules of squad-assets.ts against the final icon set (final.json), and finds the old files that would shadow a class."""
import sys, json, re, os, csv, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
BASE = WORK
icons, vic, aliases = read_manifest()
plan = json.load(open(BASE + 'plan.json'))
pa, excluded, slug_for = plan['plan_alias'], plan['excluded'], plan['slug_for']
delete = set()
for cls, r in pa.items():
    for s_ in icons:
        if squash(s_) == asset_key(cls) and s_ != slug_for[r['tex']]: delete.add(s_)
print('stale files shadowing a class with another texture:', sorted(delete))
final_icons = (set(icons) - delete) | set(slug_for.values())
final_alias = {}
for cls, r in pa.items():
    s = slug_for[r['tex']]
    if squash(cls) != squash(s): final_alias[cls] = s
# keep old aliases not covered by the client (no blueprint at all)
rows = json.load(open(BASE + 'weapon-rows.json'))
known = {asset_key(r['class']) for r in rows}
for a, t in aliases.items():
    if asset_key(a) not in known: final_alias[a] = t
index = {}
for a, t in final_alias.items(): index[asset_key(a)] = t
for s in final_icons: index[squash(s)] = s
# check
bad = []
for cls, r in pa.items():
    if index.get(asset_key(cls)) != slug_for[r['tex']]: bad.append((cls, index.get(asset_key(cls)), slug_for[r['tex']]))
print('mismatch', len(bad), bad[:20])
shadow = [(c, index.get(asset_key(c))) for c, why in excluded if index.get(asset_key(c))]
print('excluded but resolve', len(shadow), shadow[:30])
print('final icons', len(final_icons), 'aliases', len(final_alias))
json.dump({'delete': sorted(delete), 'icons': sorted(final_icons, key=str.lower), 'aliases': final_alias}, open(BASE + 'final.json', 'w'))
# fixture coverage
fx = collections.Counter()
for r in csv.DictReader(open(REPO + '/scripts/fixtures/weapon-icon-coverage.csv')): fx[r['weapon']] += int(r['total'])
tot = sum(v for k, v in fx.items() if not re.match(r'^BP_Soldier', k))
hit = sum(v for k, v in fx.items() if not re.match(r'^BP_Soldier', k) and asset_key(k) in index)
print('M1-ish', hit, tot, hit / tot)
