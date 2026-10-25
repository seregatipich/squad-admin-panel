"""Writes the icon lists and the weapon alias block of apps/web/src/lib/asset-manifest.ts from the plan."""
import re, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
BASE = WORK
P = REPO + '/apps/web/src/lib/asset-manifest.ts'
src = open(P).read()
fin = json.load(open(BASE + 'final.json'))
plan = json.load(open(BASE + 'plan.json'))
weapons = sorted(os.path.splitext(f)[0] for f in os.listdir(REPO + '/apps/web/public/weapons'))
weapons.sort(key=str.lower)
assert set(weapons) == set(fin['icons']), (set(weapons) ^ set(fin['icons']))
vehicles = sorted((os.path.splitext(f)[0] for f in os.listdir(REPO + '/apps/web/public/vehicles')), key=str.lower)
def tuple_block(name, items, doc):
    body = ''.join(f"  '{i}',\n" for i in items)
    return f"{doc}\nexport const {name} = [\n{body}] as const;"
def replace_tuple(name, items):
    global src
    pat = re.compile(r'(/\*\*[^\n]*\*/\n)?export const ' + name + r' = \[.*?\] as const;', re.S)
    m = pat.search(src)
    doc = m.group(1) or ''
    src = src[:m.start()] + tuple_block(name, items, doc.rstrip('\n')) .lstrip('\n') + src[m.end():]
replace_tuple('WEAPON_ICONS', weapons)
replace_tuple('VEHICLE_ICONS', vehicles)
# aliases
icons_old, vic_old, al_old = read_manifest()
no_bp = {a: t for a, t in al_old.items() if a in fin['aliases'] and asset_key(a) not in {asset_key(c) for c in plan['plan_alias']}}
client = {a: t for a, t in fin['aliases'].items() if a not in no_bp}
def key(k): return k if re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', k) else f"'{k}'"
lines = []
for a in sorted(client, key=str.lower): lines.append(f"  {key(a)}: '{client[a]}',")
rounds = [f"  {key(a)}: '{t}'," for a, t in sorted(no_bp.items(), key=lambda x: x[0].lower())]
block = ("export const WEAPON_ALIASES: Readonly<Record<string, WeaponIcon>> = {\n"
         "  // Classes whose own HUD texture in the game client (or the blueprint they inherit it from) is the\n"
         "  // icon: the class name differs from the texture name (issue #174, client build 26005399).\n"
         + '\n'.join(lines) + "\n\n  // Launcher rounds, accepted before the client was available; no blueprint of the round exists.\n"
         + '\n'.join(rounds) + "\n};")
pat = re.compile(r'export const WEAPON_ALIASES: Readonly<Record<string, WeaponIcon>> = \{.*?\n\};', re.S)
src = pat.sub(lambda m: block, src, count=1)
open(P, 'w').write(src)
print(len(client), len(no_bp), len(weapons), len(vehicles))
