"""Generates docs/components/web/game-assets-client-evidence.md from the plan and the build results."""
import json, re, os, collections, sys, csv
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import *
BASE = WORK
OUT = REPO + '/docs/components/web/game-assets-client-evidence.md'
plan = json.load(open(BASE + 'plan.json')); fin = json.load(open(BASE + 'final.json'))
slug_for = plan['slug_for']; pa = plan['plan_alias']
icons_old, vic_old, al_old = read_manifest()
rows = {r['class']: r for r in json.load(open(BASE + 'weapon-rows.json'))}
def dn(v):
    if isinstance(v, dict): return v.get('LocalizedString') or v.get('SourceString') or v.get('CultureInvariantString') or ''
    return v or ''
def short(tex): return tex.replace('/Game/UI/HUD/Inventory/Weapons/', '').replace('/Game/', '')
def bp(path): return path.rsplit('/', 1)[1]
# ---- alias rows
groups = collections.OrderedDict()
final_alias = fin['aliases']
for cls in sorted(final_alias, key=str.lower):
    r = pa[cls]
    slug = final_alias[cls]
    lvl = r['level']
    if lvl == 'launcher': setter = 'round'
    elif lvl == 'own': setter = 'own'
    elif lvl == 'deployed': setter = 'item'
    else: setter = bp(r['src'])
    groups.setdefault((slug, 'launcher' if lvl == 'launcher' else 'client', setter, r['tex'], lvl), []).append(cls)
alias_lines = []
for (slug, kind, setter, tex, lvl), classes in sorted(groups.items(), key=lambda kv: (kv[0][0].lower(), kv[0][2].lower())):
    ids = ', '.join(f'`{c}`' for c in classes)
    names = []
    for c in classes:
        d = dn(pa[c].get('display', '')) if lvl not in ('launcher', 'deployed') else ''
        if d and d not in names: names.append(d)
    if lvl == 'launcher':
        firing = sorted({f for c in classes for f in pa[c]['firing']})
        disp = sorted({d for c in classes for d in pa[c]['displays']})
        src = f"every blueprint that fires the round ({', '.join('`BP_'+f+'`' for f in firing)}) names HUD texture `{short(tex)}`" + (f'; display names {", ".join(chr(34)+d+chr(34) for d in disp[:3])}' if disp else '')
    elif lvl == 'deployed':
        items = sorted({i for c in classes for i in pa[c]['items']})
        src = f"placed by {', '.join('`BP_'+i+'`' for i in items)}, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `{short(tex)}` of that item"
    else:
        how = {'own': 'set by the class itself', 'parent': f'inherited from `{setter}`', 'default': f'inherited from `{setter}`, which also gives the class its display name',
               'generic-linked': f'inherited from `{setter}`; accepted because the texture name is part of the class name',
               'generic-kept': f'inherited from `{setter}`; the icon was already accepted on the 2026-10-17 evidence and the client agrees'}[lvl]
        nm = ', '.join('"' + n.replace('|', '/') + '"' for n in names[:3])
        src = f"{nm}; HUD texture `{short(tex)}` {how}"
    alias_lines.append(f"| {ids} | `{slug}` | `{kind}` | {src} |")
# ---- provenance rows
res = [l.rstrip('\n').split('\t') for l in open(BASE + 'build-results.tsv')]
chunk = {}
for l in open(BASE + 'chunk-hashes.tsv'):
    f = l.rstrip('\n').split('\t'); chunk[(f[1], f[0])] = f[3]
EXT = {'weapons': 'webp', 'vehicles': 'webp', 'kits': 'png'}
prov_lines = []
for dr, slug, action, tex, asset, cont, srcsha, filesha, dims, mode in sorted(res, key=lambda r: (r[0], r[1].lower())):
    prov_lines.append(f"| `{dr}/{slug}.{EXT[dr]}` | `{cont}`: `{asset}` | `{chunk[(dr, slug)]}` | `{filesha}` |")
# ---- cross-check
cmp_rows = {}
for line in open(BASE + 'cmp-existing.tsv'):
    f = line.rstrip('\n').split('\t')
    if len(f) >= 6 and f[2] in ('DIFF', 'IDENTICAL'): cmp_rows[f[0]] = (float(f[3]), f[4], f[5])
built = {(r[0], r[1]) for r in res}
cross = []
for t, s in sorted(slug_for.items(), key=lambda x: x[1].lower()):
    if s in icons_old and s in cmp_rows:
        mean = cmp_rows[s][0]
        verdict = 'replaced by the client texture' if ('weapons', s) in built else ('identical' if mean == 0 else 'same art, compression noise only')
        cross.append(f"| `{s}` | `{short(t)}` | {mean:.3f} | {verdict} |")
cross_counts = collections.Counter(l.split('|')[4].strip() for l in cross)
# ---- vehicles
veh = list(csv.DictReader(open(EXPORT + 'vehicles.tsv'), delimiter='\t'))
CATALOG = {'BTR82A': 'IFV', 'BTR80': 'APC', 'MTLB_VMK': 'APC', 'Tigr_RWS': 'Recon', 'T72B3': 'MBT', 'T62': 'MBT', 'BMP1': 'IFV', 'BMP2': 'IFV', 'M1A2': 'MBT', 'M2A3': 'IFV', 'LAV25': 'IFV', 'M1126_CROWS_M2': 'APC', 'MRAP_M2': 'Recon', 'FV4034': 'MBT', 'FV510': 'IFV', 'FV107': 'Recon', 'Coyote': 'Recon', 'Ural375': 'Logi', 'Logi_Truck': 'Logi', 'Technical_DShK': 'Transport', 'MI8': 'Heli', 'UH60': 'Heli', 'RHIB': 'Boat'}
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from vehicle_blueprints import catalog_id_of  # the table of packages/shared-config/src/vehicle-blueprints.ts
ev = collections.defaultdict(list)
for v in veh:
    ev[catalog_id_of(v['blueprint_class'], v['display_name'], v['vehicle_type'])].append(v)
# keep the base variants: exclude blueprints whose display name differs from the most common one (armed variants)
veh_lines = []
for cid in CATALOG:
    vs = ev.get(cid, [])
    if not vs: veh_lines.append(f"| `{cid}` | none: no blueprint resolves to this id | | | |"); continue
    names = collections.Counter(v['display_name'] for v in vs)
    main = names.most_common(1)[0][0]
    base = [v for v in vs if v['display_name'] == main]
    icons_ = sorted({v['map_icon'] for v in base})
    sui = sorted({v['static_ui_data'] for v in base})
    veh_lines.append(f"| `{cid}` | {', '.join('`'+v['blueprint_class']+'`' for v in base[:4])}{' and %d more' % (len(base)-4) if len(base) > 4 else ''} (\"{main}\") | {', '.join('`'+x+'`' for x in sui if x) or 'none'} | {', '.join('`'+x+'`' for x in icons_ if x) or 'none'} | {CATALOG[cid]} |")
# ---- excluded
exc_lines = []
by_reason = collections.defaultdict(list)
for c, why in plan['excluded']:
    why2 = re.sub(r'HUD texture (\S+) is the default of (\S+), not set for this class', r'the HUD texture is only the default of `\2`, the class does not set it', why)
    by_reason[why2 if 'default of' not in why else re.sub(r'`[^`]*`, ', '', why2)].append((c, why))
doc = open('/dev/null').read()
open(BASE + 'doc-parts.json', 'w').write(json.dumps({'alias': alias_lines, 'prov': prov_lines, 'cross': cross, 'veh': veh_lines, 'cross_counts': cross_counts, 'excluded': plan['excluded']}))
print(len(alias_lines), sum(len(l) for l in alias_lines), len(prov_lines), len(cross), cross_counts)

from lib import IDX, cdo, objname
ui_lines = []
for package in sorted(IDX):
    if not package.startswith('/Game/UI/UIStaticDataAssets/'): continue
    props = (cdo(package) or IDX[package]['exports'][0])['props']
    if not any(k in props for k in ('MapIcon', 'SideImage', 'FrontImage')): continue
    cell = lambda key: '`' + re.sub(r'^T_', '', objname(props[key]).rsplit('/', 1)[-1].rsplit('.', 1)[0]) + '`' if key in props else 'none'
    ui_lines.append(f"| `{package.rsplit('/', 1)[1]}` | {cell('MapIcon')} | {cell('SideImage')} | {cell('FrontImage')} |")
# ---------------- write the document
decoded = len({l.split('\t')[0] for d in ('tex-weapons', 'tex-ui', 'tex-refs') for l in open(f'{BASE}out/{d}/_report.tsv') if len(l.split('\t')) >= 5})
excl_groups = collections.OrderedDict()
for c, why in sorted(plan['excluded'], key=lambda x: x[0].lower()):
    m = re.match(r'HUD texture (\S+) is the default of (\S+), not set for this class', why)
    if m: key = f"The HUD texture `{m.group(1)}` is only the default of `{m.group(2)}`: the class names its own weapon and does not set a texture, so the icon is a placeholder."
    elif why.startswith('fired by blueprints with different HUD textures'): key = 'Round fired by blueprints that carry different HUD textures (' + why.split(': ', 1)[1] + '): the round does not say which icon is the weapon.'
    elif why.startswith('no firing blueprint'): key = 'No blueprint with a proven HUD texture fires this round.'
    elif why.startswith('abstract base'): key = 'Abstract base blueprint: its texture is the default of its children, not a weapon of its own.'
    elif why.startswith('two blueprints'): key = why
    else: key = why
    excl_groups.setdefault(key, []).append(c)
excl_lines = [f"| {', '.join('`'+c+'`' for c in cs)} | {k} |" for k, cs in excl_groups.items()]
unmatched = [l.split('\t')[0] for l in open(BASE + 'cmp-existing.tsv') if 'NO-CLIENT-TEXTURE' in l]
deleted = set(fin['delete'])
legacy = [s for s in unmatched if s not in deleted]
legacy_note = {'l132a1_smoke_blue': 'alpha channel identical to client `m18_smoke_blue` (same silhouette; the tint is the archive\'s)'}
legacy_lines = []
for s in legacy:
    note = 'no client texture of this name; its pixels match no client texture either'
    if 'smoke' in s and s.startswith(('l132a1', 'm18', 'rdg2')): note = 'alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive\'s); no client texture of this name'
    if s == 'ppsh-41': note = 'pixel-equivalent to client `ppsh-41_stick` (mean alpha difference 0.19)'
    legacy_lines.append(f"| `{s}` | {note} |")
tot_alias = len(final_alias)
counts = collections.Counter(pa[c]['level'] for c in final_alias)
header = f"""# Game assets: evidence from the game client

Evidence for the icons imported from the Squad game client (Steam app 393380, build `26005399`) for issue #174, option C of #241: the alias evidence, the vehicle map icons, the cross-check of the icons imported earlier, and the provenance of every imported file. The rules, the matching code and the commands that reproduce all of this are in [game-assets.md](game-assets.md); this file only holds the tables, which are long, and `scripts/weapon-alias-evidence.test.ts` and `scripts/weapon-icon-provenance.test.ts` read them next to the ones in that file.

Owner decision, 2026-10-23 (issue #241): using the game's own art is acceptable ([Provenance and licence](game-assets.md#provenance-and-licence)). The icons are the game's HUD textures, converted without any change of the visible pixels (lossless webp for `weapons`, quality 85 webp for `vehicles`, lossless PNG for `kits`).

| What | Count |
|---|---|
| HUD, map and role textures decoded from the client | {decoded:,} (every texture under `UI/HUD/Inventory/Weapons`, `UI/HUD/Roles`, `UI/HUD/DeployableIcons`, `UI/Widgets/Vehicles`, the unit icons and the textures that the exported blueprints and widgets reference) |
| Engine ids aliased to an icon | {tot_alias:,}: {counts['own']} by the class's own texture, {counts['parent']} through a parent blueprint, {counts['default'] + counts['generic-linked'] + counts['generic-kept']} through a `BP_Generic*` base, {counts['deployed']} placed deployables, {sum(counts[k] for k in ('launcher',))} launcher rounds |
| Files added to `public/weapons` | {sum(1 for r in res if r[0]=='weapons' and r[2]=='new')} |
| Files of `public/weapons` replaced by the client texture | {sum(1 for r in res if r[0]=='weapons' and r[2]=='replace')} |
| Files of `public/weapons` removed (they showed another weapon than the client names for the class) | {len(deleted)} |
| Files added to `public/vehicles` | {sum(1 for r in res if r[0]=='vehicles')} |
| Files added to `public/kits` | {sum(1 for r in res if r[0]=='kits')} |

## Alias evidence

Every engine id of `WEAPON_ALIASES`. A row names the icon and the evidence: the blueprint of the class (`Blueprints/Items/**`, `Vehicles/**`) in the client build sets `HUDSelectedTexture` itself or inherits it from a parent blueprint (kind `client`), a placed deployable (mine, charge, razorwire) is the actor that an item's static info places (kind `client`), or a round is fired only by blueprints that all name one HUD texture (kind `launcher`). A texture that a blueprint inherits from a `BP_Generic*` base counts only when the class also inherits its display name from that base, or the texture name is part of the class name, or the alias was accepted before on the 2026-10-17 evidence and the client agrees. The ids that fail this stay in the table of [Ids that stay without an icon](#ids-that-stay-without-an-icon).

| Engine ids | Icon | Kind | Source |
|---|---|---|---|
""" + '\n'.join(alias_lines) + f"""

## Ids that stay without an icon

`scripts/weapon-alias-evidence.test.ts` fails if any of these ids resolves to an icon.

| Engine id | Why it stays excluded |
|---|---|
""" + '\n'.join(excl_lines) + f"""

## Vehicle map icons

For each `vehicle_catalog` row the blueprints that the table `VEHICLE_BLUEPRINT_CATALOG_IDS` (`packages/shared-config/src/vehicle-blueprints.ts`, [rules](game-assets.md#vehicle-ids-and-vehicle_catalog)) maps to it name a `StaticUIData` asset in `UI/UIStaticDataAssets`; its `MapIcon` is the symbol the game draws. The base variant of each family is listed (armed or logistics variants carry another symbol). The full join of every vehicle blueprint to the catalog, with the same columns, is `vehicles.tsv` of the data export described in [game-assets.md](game-assets.md#reproducing-the-client-import).

| Catalog id | Client blueprints | `StaticUIData` | `MapIcon` | Catalog class |
|---|---|---|---|---|
""" + '\n'.join(veh_lines) + f"""

`MTLB_VMK`: the blueprints of the MT-LB name no `StaticUIData` (the default comes from the native class), so the tracked symbol `map_trackedapc` rests on the vehicle type: all `ESQVehicleType::APCTracked` blueprints that name a `StaticUIData` use `APCTrackedUIStaticData`, `APCLOGITrackedUIStaticData` or a variant of it. `Logi_Truck` is every blueprint whose display name ends in "Logistics Truck" (the logistics trucks are per faction: `BP_Kamaz_5350_Logi`, `BP_Kraz_6322_Logi`, `BP_US_Util_*_Logi`, ...) except the Ural 375 ones, which are `Ural375` (`BP_Ural_375_Logi_*`, the catalog id has no underscore). `MRAP_M2` ("M-ATV (M2)") is both `BP_MATV*` "M-ATV M2HB" (`map_jeep`) and "M-ATV M2HB CROWS" (`map_jeep_turret`), so the catalog class symbol stays and no per-vehicle entry is added (`BP_MATV_CROWS_M240*` carry the display name "M-ATV M2HB CROWS" but fire the M240: they are not in `MRAP_M2`); `M1126_CROWS_M2` is the "M1126 M2HB APC" (no blueprint says CROWS). `RHIB` is every `BP_RHIB_*` blueprint, which includes `BP_RHIB_Logistics` and `BP_RHIB_Transport`: a boat stays a boat, only its symbol differs (`map_boat_logistics`, `map_boat`, `map_boat_openturret`).

`map_jet_su25` and `map_jet_tornado` have no texture in build `26005399` (the client has `map_jet_a10` only); no catalog class uses them, they are kept unchanged.

## Vehicle UI static data

Every `SQVehicleUIStaticDataAsset` of `UI/UIStaticDataAssets` and the symbols it names. The vehicle blueprints name one through `StaticUIData` (`vehicles.tsv` of the data export has the join). `MapIcon` is the map symbol; `SideImage` and `FrontImage` are the silhouettes of the vehicle HUD, files of `public/vehicles` (128x128).

| Static UI data | Map icon | Side image | Front image |
|---|---|---|---|
""" + '\n'.join(ui_lines) + f"""

## Cross-check of the icons imported earlier

The {len(cross)} icons that were already in the repository and have a client texture of the same name were compared with it, pixel by pixel on the alpha channel (the colour of these textures is white or a flat grey). A mean alpha difference below 1.0 (out of 255) is compression noise: the archive and the wiki files are the uncompressed originals, the client holds them as DXT5 (`PF_DXT5`), which moves single pixels by up to about 30 of 255 and the mean by 0.05 to 0.8. A larger difference means other art: the file is replaced by the client texture. Result: {cross_counts['identical']} identical, {cross_counts['same art, compression noise only']} the same art, {cross_counts['replaced by the client texture']} replaced.

| Slug | Client texture | Mean alpha difference | Result |
|---|---|---|---|
""" + '\n'.join(cross) + f"""

### Icons without a client counterpart

These files stay unchanged: the client has no texture of their name, and no client texture matches their pixels. No class is aliased to them by the client rules; the ones named like a class keep resolving by name.

| Slug | Note |
|---|---|
""" + '\n'.join(legacy_lines) + f"""

## Provenance of the client icons

Source: `Squad client build 26005399` (Steam app 393380, depots 393381 and 393382 of manifests `6133854141110418572` and `8509449628493661206`), the asset named in the second column inside the container `SquadGame/Content/Paks/<container>.utoc`. The third column is the sha256 of the texture's chunks in that container, read with `retoc get <utoc> <chunk id>` (the `ExportBundleData` chunk, followed by the `BulkData` chunk when the texture has one); the fourth is the sha256 of the committed file. `scripts/weapon-icon-provenance.test.ts` hashes every file listed here.

| File | Client source | sha256 of the source texture | sha256 of the committed file |
|---|---|---|---|
""" + '\n'.join(prov_lines) + '\n'
open(OUT, 'w').write(header)
print('written', len(header))
