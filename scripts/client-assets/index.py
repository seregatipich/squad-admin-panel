"""Builds a compact index of the exported CUE4Parse JSON: package -> class super + CDO properties."""
import json, os, pickle, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import WORK
root = WORK + 'out/json/SquadGame/Content'
index = {}
def pkgpath(f):
    rel = os.path.relpath(f, root)[:-5]
    return '/Game/' + rel
for dp, dn, fn in os.walk(WORK + 'out/json'):
    for n in fn:
        if not n.endswith('.json'): continue
        f = os.path.join(dp, n)
        try:
            data = json.load(open(f))
        except Exception as e:
            print('bad', f, e, file=sys.stderr); continue
        p = pkgpath(f) if '/Content/' in f else f
        entry = {'file': f, 'exports': []}
        for e in data:
            props = e.get('Properties') or {}
            small = {k: v for k, v in props.items() if len(json.dumps(v)) < 4000}
            entry['exports'].append({'type': e.get('Type'), 'name': e.get('Name'), 'super': (e.get('Super') or e.get('SuperStruct') or {}).get('ObjectPath'), 'template': (e.get('Template') or {}).get('ObjectPath'), 'props': small})
        index[p] = entry
pickle.dump(index, open(WORK + 'index.pkl', 'wb'))
print(len(index))
