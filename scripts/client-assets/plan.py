"""Plans the icon import: which textures become which slugs, and which engine ids alias to them."""
import sys, json, re, os, collections, csv
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
from lib import IDX, cls_export, cdo, prop, chain, pk, ftext, objname
BASE = WORK
icons, vic, aliases = read_manifest()
rows = json.load(open(BASE + 'weapon-rows.json'))
GENERIC = re.compile(r'BP_Generic|BP_TankGun|BP_Weapon2')

# textures: package -> info (png path, sha, container)
tex = {}
for d in ['tex-weapons', 'tex-ui', 'tex-refs']:
    for line in open(f'{BASE}out/{d}/_report.tsv'):
        f = line.rstrip('\n').split('\t')
        if len(f) < 5: continue
        key = f[0][:-len('.uasset')]
        if key.startswith('SquadGame/Content/'): gp = '/Game/' + key[len('SquadGame/Content/'):]
        else:
            m = re.match(r'SquadGame/Plugins/(?:.*/)?([^/]+)/Content/(.*)', key); gp = '/' + m.group(1) + '/' + m.group(2) if m else key
        tex[gp] = {'w': int(f[1]), 'h': int(f[2]), 'fmt': f[3], 'sha': f[4], 'png': f'{BASE}out/{d}/{key}.png', 'asset': f[0]}
container = {}
for fn in os.listdir(BASE + 'lists'):
    if not fn.endswith('.txt'): continue
    for line in open(BASE + 'lists/' + fn):
        parts = line.split()
        if len(parts) >= 5 and parts[-1].endswith('.uasset'):
            container[parts[-1].replace('../../../', '')] = parts[0]

def slug_of(texname): return re.sub(r'^T_', '', texname, flags=re.I).replace('+', '_')
existing_by_key = {squash(s): s for s in icons}

# 1. weapon rows -> evidence level
def level(r):
    if r['own']: return 'own'
    if GENERIC.search(r['src']): return 'generic'
    return 'parent'
for r in rows: r['level'] = level(r)

ROOT_CLASS = re.compile(r'^(Generic(?!EquippableItem_Deployable_Bangerite)|TankGun$|Weapon2$)')
# 2. candidate class -> texture
by_key = collections.defaultdict(list)
for r in rows: by_key[asset_key(r['class'])].append(r)
plan_alias = {}      # class -> dict
excluded = []        # (class, reason)
grand = dict(aliases)  # existing aliases
for key, rs in sorted(by_key.items()):
    texs = {r['tex'] for r in rs}
    cls = rs[0]['class']
    if ROOT_CLASS.match(cls):
        excluded.append((cls, 'abstract base blueprint: its texture is the default of its children')); continue
    if len(texs) > 1:
        excluded.append((cls, 'two blueprints of this name key carry different HUD textures: ' + ', '.join(sorted(r['texname'] for r in rs)))); continue
    r = rs[0]
    if r['tex'] not in tex:
        excluded.append((cls, 'texture ' + r['texname'] + ' not extracted')); continue
    if r['level'] == 'generic':
        linked = squash(slug_of(r['texname'])) in key or key in squash(slug_of(r['texname']))
        keep_existing = any(asset_key(a) == key for a in aliases)
        same_name_source = prop(r['pkg'], 'DisplayName')[1] == r['src']
        if same_name_source: r['level'] = 'default'
        elif linked: r['level'] = 'generic-linked'
        elif keep_existing: r['level'] = 'generic-kept'
        if not (linked or keep_existing or same_name_source):
            excluded.append((cls, f"HUD texture {r['texname']} is the default of {r['src'].rsplit('/',1)[1]}, not set for this class")); continue
    plan_alias[cls] = r
print('candidate classes', len(plan_alias), 'excluded', len(excluded))

# 2b. projectile classes: a round whose every firing blueprint carries one HUD texture is that texture's round
fired_by = collections.defaultdict(list)
for r in rows:
    if r['proj']: fired_by[r['proj']].append(r)
rounds = {}
round_excluded = []
accepted_keys = {asset_key(c) for c in plan_alias}
for ppkg, rs in sorted(fired_by.items()):
    cls = ppkg.rsplit('/', 1)[1]
    cls = cls[3:] if cls.startswith('BP_') else cls
    texs = {r['tex'] for r in rs}
    accepted = [r for r in rs if asset_key(r['class']) in accepted_keys and not ROOT_CLASS.match(r['class'])]
    if asset_key(cls) in accepted_keys or asset_key(cls) in by_key: continue
    if asset_key(cls) in existing_by_key: continue  # an older icon already carries the round's name and resolves by file name
    if len(texs) != 1:
        round_excluded.append((cls, 'fired by blueprints with different HUD textures: ' + ', '.join(sorted(t.rsplit('/', 1)[1] for t in texs)))); continue
    if not accepted or next(iter(texs)) not in tex:
        round_excluded.append((cls, 'no firing blueprint with proven HUD texture')); continue
    rounds[cls] = {'tex': next(iter(texs)), 'texname': next(iter(texs)).rsplit('/', 1)[1], 'firing': sorted({r['class'] for r in rs}), 'displays': sorted({r['display'] for r in rs if isinstance(r['display'], str)}), 'level': 'launcher', 'class': cls, 'src': '', 'pkg': ppkg}
print('rounds', len(rounds), 'round excluded', len(round_excluded))
excluded += round_excluded
for c, r in rounds.items(): plan_alias[c] = r

# 2c. a placed deployable (mine, charge, razorwire): the item's static info names the actor class it places
placed_by = collections.defaultdict(list)
for r in rows:
    if asset_key(r['class']) not in accepted_keys or ROOT_CLASS.match(r['class']): continue
    static_info, _ = prop(r['pkg'], 'ItemStaticInfoClass')
    deployable, _ = prop(pk(objname(static_info)), 'DeployableClass') if static_info else (None, None)
    if deployable: placed_by[pk(objname(deployable))].append(r)
placed = {}
for dpkg, rs in sorted(placed_by.items()):
    cls = dpkg.rsplit('/', 1)[1]
    cls = cls[3:] if cls.startswith('BP_') else cls
    texs = {r['tex'] for r in rs}
    if asset_key(cls) in by_key or asset_key(cls) in {asset_key(c) for c in plan_alias}: continue
    if len(texs) != 1 or next(iter(texs)) not in tex:
        excluded.append((cls, 'placed by items with different HUD textures: ' + ', '.join(sorted(t.rsplit('/', 1)[1] for t in texs)))); continue
    placed[cls] = {'tex': next(iter(texs)), 'texname': next(iter(texs)).rsplit('/', 1)[1], 'items': sorted({r['class'] for r in rs}), 'level': 'deployed', 'class': cls, 'src': '', 'pkg': dpkg, 'display': rs[0]['display']}
print('placed deployables', len(placed))
for c, r in placed.items(): plan_alias[c] = r

# 3. texture -> slug
need_tex = {}
for cls, r in plan_alias.items(): need_tex[r['tex']] = r
slug_for = {}
extra_replaced = []
for t in need_tex:
    name = t.rsplit('/', 1)[1]
    s = slug_of(name)
    k = squash(s)
    slug_for[t] = existing_by_key.get(k, s)
# an icon already in the repository whose client texture of the same name differs is replaced even when no blueprint names that texture
for line in open(BASE + 'cmp-existing.tsv'):
    f = line.rstrip('\n').split('\t')
    if len(f) < 6 or f[2] != 'DIFF' or float(f[3]) < 1.0: continue
    package = '/Game/' + f[1][:-len('.png')].replace('SquadGame/Content/', '', 1)
    if package not in slug_for and f[0] in icons and package in tex:
        slug_for[package] = f[0]
        extra_replaced.append(f[0])
print('replaced although no blueprint names the texture', extra_replaced)
# a slug equal to the name key of a class whose own texture is another one would show that class the wrong art
class_tex = {asset_key(c): r['tex'] for c, r in plan_alias.items()}
renamed = {}
for t, s_ in list(slug_for.items()):
    if squash(s_) in class_tex and class_tex[squash(s_)] != t:
        slug_for[t] = s_ + '_tex'; renamed[t] = slug_for[t]
print('renamed', renamed)
# collisions among new slugs
inv = collections.defaultdict(set)
for t, s in slug_for.items(): inv[squash(s)].add(t)
bad = {k: v for k, v in inv.items() if len(v) > 1}
print('slug collisions', bad)
json.dump({'plan_alias': {c: r for c, r in plan_alias.items()}, 'excluded': excluded, 'slug_for': slug_for}, open(BASE + 'plan.json', 'w'))
print('textures needed', len(need_tex), 'existing slug reused', sum(1 for t, s in slug_for.items() if s in icons), 'new', sum(1 for t, s in slug_for.items() if s not in icons))
