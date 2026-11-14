"""Writes the TSV exports of ~/squad-data-export from the CUE4Parse JSON dump."""
import sys, json, os, re, csv, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from lib import *
from common import WORK, EXPORT
OUT = EXPORT
ROOT = WORK + 'out/json/SquadGame/Content/'
def name_of(v):
    if isinstance(v, dict):
        if 'SourceString' in v: return v.get('LocalizedString') or v.get('SourceString') or ''
        if 'CultureInvariantString' in v: return v.get('CultureInvariantString') or ''
    return v if isinstance(v, str) else ''
def clean(s): return re.sub(r'[\t\r\n]+', ' ', str(s)).strip()
def write(name, hdr, rows):
    with open(OUT + name, 'w') as f:
        f.write('\t'.join(hdr) + '\n')
        for r in rows: f.write('\t'.join(clean(x) for x in r) + '\n')
    print(name, len(rows))
def base(pkg): return pkg.rsplit('/', 1)[1]
def enum(v): return v.split('::')[-1] if isinstance(v, str) else ''

# ---- weapons.tsv
rows = []
for p in sorted(IDX):
    if not p.startswith('/Game/') or not cls_export(p): continue
    tex, src = prop(p, 'HUDSelectedTexture')
    wc, _ = prop_struct(p, 'WeaponConfig')
    proj = objname(wc.get('ProjectileClass')) if isinstance(wc, dict) and wc.get('ProjectileClass') else None
    in_items = p.startswith('/Game/Blueprints/Items/')
    if not (tex or proj or (in_items and prop(p, 'DisplayName')[0])): continue
    dn, _ = prop(p, 'DisplayName')
    texpkg = pk(tex['ObjectPath']) if tex else ''
    source = '' if not tex else ('own' if src == p else 'parent:' + base(src))
    rows.append([re.sub(r'^BP_', '', base(p)), name_of(dn), texpkg, source, base(pk(proj))[3:] if proj and base(pk(proj)).startswith('BP_') else (base(pk(proj)) if proj else ''), p])
write('weapons.tsv', ['class', 'display_name', 'hud_texture', 'hud_texture_source', 'projectile_class', 'blueprint'], rows)

# ---- vehicles.tsv
CATALOG = ['BTR82A', 'BTR80', 'MTLB_VMK', 'Tigr_RWS', 'T72B3', 'T62', 'BMP1', 'BMP2', 'M1A2', 'M2A3', 'LAV25', 'M1126_CROWS_M2', 'MRAP_M2', 'FV4034', 'FV510', 'FV107', 'Coyote', 'Ural375', 'Logi_Truck', 'Technical_DShK', 'MI8', 'UH60', 'RHIB']
def resolve(raw):
    """The token-prefix rule that resolveCatalogAssetId used before #171 (the columns `catalog_key`, `catalog_match` show what it reached).
    The panel now uses the table of vehicle_blueprints.py, which reads this file's output."""
    if raw in CATALOG: return raw
    tokens = re.sub(r'_C$', '', re.sub(r'_\d{5,}$', '', re.sub(r'^BP_', '', raw, flags=re.I)), flags=re.I).lower().split('_')
    best, bl, tied = None, 0, False
    for cid in CATALOG:
        it = cid.lower().split('_')
        if len(it) > len(tokens) or tokens[:len(it)] != it: continue
        if any(t in ('logi', 'logistics') for t in tokens[len(it):]): continue
        if len(it) > bl: best, bl, tied = cid, len(it), False
        elif len(it) == bl: tied = True
    return None if tied else best
def component_map_icon(pkg):
    """The map symbol of a vehicle whose StaticUIData names none: the texture of the nearest SQMapIconComponent along its chain
    (the first object property that points into VehicleMapIcons), '' when no class has one."""
    for q in chain(pkg):
        for x in IDX[q]['exports']:
            if x['type'] != 'SQMapIconComponent': continue
            for v in x['props'].values():
                target = pk(objname(v)) if isinstance(v, dict) else None
                if target and '/VehicleMapIcons/' in target: return base(target)
    return ''
def squash(s): return re.sub(r'[^a-z0-9]', '', s.lower())
# Display names that equal the English name of a catalog row where the class name is no prefix of the catalog id (BP_BFV is the M2A3, BP_Ural_375_Logi_* the Ural375).
DISPLAY_NAME_KEYS = {'M2A3 IFV': 'M2A3', 'Coyote Reconnaissance Vehicle': 'Coyote', 'Ural 375 Logistics Truck': 'Ural375'}
rows = []
for p in sorted(IDX):
    if not p.startswith('/Game/Vehicles/') or not base(p).startswith('BP_') or not cls_export(p): continue
    vt, _ = prop(p, 'VehicleType'); ud, _ = prop(p, 'UsableData')
    if not vt and not ud: continue
    name = name_of(ud.get('DisplayName')) if isinstance(ud, dict) else ''
    sui, _ = prop(p, 'StaticUIData')
    suip = pk(objname(sui)) if sui else ''
    suip = find(suip) or suip
    icon = ''
    if suip and suip in IDX:
        d = cdo(suip) or IDX[suip]['exports'][0]
        mi = d['props'].get('MapIcon')
        icon = base(pk(objname(mi))) if mi else ''
    if not icon: icon = component_map_icon(p)
    raw = base(p)
    key = resolve(raw) or ''
    how = 'exact' if raw in CATALOG else ('prefix' if key else '')
    rows.append([raw, name, enum(vt) if vt else '', base(suip) if suip else '', icon, key, how, DISPLAY_NAME_KEYS.get(name, ''), p])
write('vehicles.tsv', ['blueprint_class', 'display_name', 'vehicle_type', 'static_ui_data', 'map_icon', 'catalog_key', 'catalog_match', 'catalog_key_by_display_name', 'blueprint'], rows)

# ---- roles.tsv
tables = {}
for dp, dn, fn in os.walk(ROOT + 'Settings/Roles'):
    for n in fn:
        if n.startswith('RoleTable_') and n.endswith('.json'):
            tables[n[:-5]] = json.load(open(os.path.join(dp, n)))[0]['Rows']
rows = []
for dp, dn, fn in sorted(os.walk(ROOT + 'Settings/Roles')):
    for n in sorted(fn):
        if not n.endswith('.json') or n.startswith('RoleTable_'): continue
        d = json.load(open(os.path.join(dp, n)))
        if not d or d[0]['Type'] != 'BP_SQRoleSettings_C': continue
        pr = d[0]['Properties']
        data = pr.get('Data') or {}
        tname = ((data.get('DataTable') or {}).get('ObjectPath', '')).rsplit('/', 1)[-1].rsplit('.', 1)[0]
        row = (tables.get(tname) or {}).get(data.get('RowName')) or {}
        disp = icon = icon_s = ''
        for k, v in row.items():
            if k.startswith('DisplayName'): disp = name_of(v)
            elif k.startswith('UI_Icon_Simplified'): icon_s = (v or {}).get('AssetPathName', '').rsplit('.', 1)[0].rsplit('/', 1)[-1]
            elif k.startswith('UI_Icon'): icon = (v or {}).get('AssetPathName', '').rsplit('.', 1)[0].rsplit('/', 1)[-1]
        soldiers = sorted({(rv.get('Role_5_0B1D95B041C0F0B8DCA4CDB248BF9B85') or [v for k, v in rv.items() if k.startswith('Role')][0] or {}).get('AssetPathName', '') .rsplit('.', 1)[0].rsplit('/', 1)[-1] for rv in pr.get('RoleVersions', []) if isinstance(rv, dict)})
        items = []
        for slot in pr.get('Inventory', []):
            for w in slot.get('WeaponItems', []):
                items.append(((w.get('EquipableItem') or {}).get('AssetPathName', '').rsplit('.', 1)[0].rsplit('/', 1)[-1])[3:])
        fac = os.path.basename(dp)
        rows.append([d[0]['Name'], fac, disp, icon, icon_s, ','.join(x for x in soldiers if x), (pr.get('CommendationType') or {}).get('RowName', ''), ','.join(items)])
write('roles.tsv', ['role_id', 'faction', 'display_name', 'icon_texture', 'icon_simplified_texture', 'soldier_blueprints', 'commendation_type', 'inventory_items'], rows)

# ---- factions.tsv / faction-setups.tsv
ft = json.load(open(ROOT + 'Settings/Factions/FactionTable.json'))[0]['Rows']
rows = []
setups = collections.Counter()
for dp, dn, fn in os.walk(ROOT + 'Settings/FactionSetups'):
    for n in fn:
        if n.endswith('.json') and not n.startswith('FactionSetupTable_'):
            fac = os.path.relpath(dp, ROOT + 'Settings/FactionSetups').split('/')[0]; setups[fac] += 1
for fid, row in ft.items():
    short = disp = ''
    for k, v in row.items():
        if k.startswith('ShortName'): short = name_of(v)
        elif k.startswith('DisplayName'): disp = name_of(v)
    rows.append([fid, short, disp, str(setups.get(fid, 0))])
write('factions.tsv', ['faction_id', 'short_name', 'display_name', 'unit_setups'], rows)
rows = []
for dp, dn, fn in sorted(os.walk(ROOT + 'Settings/FactionSetups')):
    for n in sorted(fn):
        if not n.endswith('.json') or n.startswith('FactionSetupTable_'): continue
        d = json.load(open(os.path.join(dp, n)))
        main = next((e for e in d if e['Type'] == 'BP_SQFactionSetup_C' and not e['Name'].startswith('Default__')), None)
        if not main: continue
        pr = main['Properties']; data = pr.get('Data') or {}
        tname = ((data.get('DataTable') or {}).get('ObjectPath', '')).rsplit('/', 1)[-1].rsplit('.', 1)[0]
        tpath = None
        for dp2, dn2, fn2 in os.walk(ROOT + 'Settings/FactionSetups'):
            if tname + '.json' in fn2: tpath = os.path.join(dp2, tname + '.json'); break
        row = (json.load(open(tpath))[0]['Rows'].get(data.get('RowName')) if tpath else None) or {}
        disp = short = badge = outer = ''
        for k, v in row.items():
            if k.startswith('DisplayName'): disp = name_of(v)
            elif k.startswith('ShortName'): short = name_of(v)
            elif k.startswith('UI_UnitBadge'): badge = (v or {}).get('AssetPathName', '').rsplit('.', 1)[0].rsplit('/', 1)[-1]
            elif k.startswith('OuterFactionId'): outer = v
        rel = os.path.relpath(dp, ROOT + 'Settings/FactionSetups')
        cnt = collections.Counter(e['Type'] for e in d)
        rows.append([main['Name'], outer or rel.split('/')[0], short, disp, rel.split('/', 1)[1] if '/' in rel else '', badge, str(cnt['BP_SQAvailability_Role_C']), str(cnt['BP_SQAvailability_Vehicle_C']), str(cnt['BP_SQAvailability_Deployable_C'])])
write('faction-setups.tsv', ['setup_id', 'faction_id', 'short_name', 'unit_name', 'setup_type_path', 'unit_badge_texture', 'role_slots', 'vehicle_slots', 'deployable_slots'], rows)
