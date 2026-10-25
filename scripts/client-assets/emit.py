"""Emits the build plan (icons to write, files to delete) and the cross-check table."""
import sys, json, re, os, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
BASE = WORK
icons, vic, aliases = read_manifest()
plan = json.load(open(BASE + 'plan.json')); fin = json.load(open(BASE + 'final.json'))
slug_for = plan['slug_for']
tex = {}
container = {}
for fn in os.listdir(BASE + 'lists'):
    if fn.endswith('.txt'):
        for line in open(BASE + 'lists/' + fn):
            p = line.split()
            if len(p) >= 5 and p[-1].endswith('.uasset'): container[p[-1].replace('../../../', '')] = p[0]
for d in ['tex-weapons', 'tex-ui', 'tex-refs']:
    for line in open(f'{BASE}out/{d}/_report.tsv'):
        f = line.rstrip('\n').split('\t')
        if len(f) < 5: continue
        key = f[0][:-len('.uasset')]
        gp = '/Game/' + key[len('SquadGame/Content/'):] if key.startswith('SquadGame/Content/') else key
        tex[gp] = {'png': f'{BASE}out/{d}/{key}.png', 'sha': f[4], 'asset': f[0], 'fmt': f[3], 'w': f[1], 'h': f[2], 'container': container.get(f[0], '?')}
# cross-check of existing icons
cmp_rows = {}
for line in open(BASE + 'cmp-existing.tsv'):
    f = line.rstrip('\n').split('\t')
    if len(f) >= 6 and f[2] in ('DIFF', 'IDENTICAL'): cmp_rows[f[0]] = (float(f[3]), f[4], f[5])
build = []   # dir, slug, png, mode, texture, action
actions = {}
for t, s in sorted(slug_for.items(), key=lambda x: x[1].lower()):
    if s in icons:
        mean = cmp_rows.get(s, (None,))[0]
        if mean is not None and mean >= 1.0: action = 'replace'
        else: action = 'keep'
    else: action = 'new'
    actions[t] = action
    if action != 'keep': build.append(('weapons', s, tex[t]['png'], 'lossless', t, action))
# vehicles + deployables
vdir = BASE + 'out/tex-ui/SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/'
for f in sorted(os.listdir(vdir)):
    if not f.endswith('.png'): continue
    slug = re.sub(r'^T_', '', f[:-4])
    if slug in vic: continue
    t = '/Game/UI/Widgets/Vehicles/VehicleMapIcons/' + f[:-4]
    build.append(('vehicles', slug, vdir + f, 'q85', t, 'new'))
ddir = BASE + 'out/tex-ui/SquadGame/Content/UI/HUD/DeployableIcons/'
for f in sorted(os.listdir(ddir)):
    slug = f[:-4].replace('Deployable_HellCannon', 'deployable_hellcannon')
    t = '/Game/UI/HUD/DeployableIcons/' + f[:-4]
    build.append(('vehicles', slug, ddir + f, 'q85', t, 'new'))
# the side and front silhouettes of the vehicle HUD: the textures that a StaticUIData asset names as SideImage or FrontImage
from lib import IDX, cdo, objname
speedo_dir = BASE + 'out/tex-ui/SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/'
named = set()
for package in IDX:
    if package.startswith('/Game/UI/UIStaticDataAssets/'):
        export = cdo(package) or IDX[package]['exports'][0]
        for key in ('SideImage', 'FrontImage'):
            if key in export['props']: named.add(objname(export['props'][key]).rsplit('.', 1)[0])
for f in sorted(os.listdir(speedo_dir)):
    package = '/Game/UI/Widgets/Vehicles/VehicleSpeedo/Icons/' + f[:-4]
    if package in named: build.append(('vehicles', f[:-4], speedo_dir + f, 'q85', package, 'new'))
rdir = BASE + 'out/tex-ui/SquadGame/Content/UI/HUD/Roles/'
import subprocess
existing_kits = {os.path.basename(f)[:-4] for f in subprocess.check_output(['git', '-C', REPO, 'ls-tree', '--name-only', BASE_REF, 'apps/web/public/kits/']).decode().split()}
for f in sorted(os.listdir(rdir)):
    if f.startswith('T_role_') or f.startswith('T_rolecategory_'):
        slug = re.sub(r'^T_role_?', '', f[:-4])
        if slug in existing_kits: continue
        build.append(('kits', slug, rdir + f, 'png', '/Game/UI/HUD/Roles/' + f[:-4], 'new'))
with open(BASE + 'build-plan.tsv', 'w') as out:
    for dr, slug, png, mode, t, action in build:
        info = tex[t]
        out.write('\t'.join([dr, slug, png, mode, t, action, info['asset'], info['container'], info['sha'], info['fmt']]) + '\n')
print(collections.Counter((b[0], b[5]) for b in build))
json.dump({'delete': fin['delete'], 'actions': actions}, open(BASE + 'emit.json', 'w'))
dup = [s for s, n in collections.Counter((b[0], b[1].lower()) for b in build).items() if n > 1]
print('dup slugs', dup)
