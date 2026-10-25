"""Writes layers.tsv of the data export: every layer data asset with its map, game mode, factions and display name."""
import json, os, re, sys, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import WORK, EXPORT
root = WORK + 'out/json'
def faction_of(path):
    m = re.search(r'/FactionSetups/([^/]+)/(.*?)\.[^./]+$', path or '')
    if not m: return ('', '')
    if m.group(1) == 'Templates':
        return (m.group(2).split('_')[0], 'Templates/' + m.group(2))
    return (m.group(1), m.group(2))
tables = {}
layers = []
for dp, dn, fn in os.walk(root):
    for n in fn:
        if not n.endswith('.json'): continue
        f = os.path.join(dp, n)
        if 'LayerTable' not in n and 'Layer_Table' not in n and not re.search(r'(Layer|Layers|Gameplay_Layer_Data|Automation)', f): continue
        try: d = json.load(open(f))
        except Exception: continue
        if not d: continue
        if d[0]['Type'] == 'DataTable' and ('LayerTable' in n or 'Layer_Table' in n): tables[n[:-5]] = d[0]['Rows']
        elif d[0]['Type'] == 'BP_SQLayer_C': layers.append((f, d))
def kind_of(f):
    if '/Gameplay_Layer_Data/' in f: return 'gameplay'
    if '/Automation/' in f: return 'automation'
    if '/Coop/Maps/Lobby/' in f: return 'coop-lobby'
    if '/Coop/Maps/' in f: return 'coop-fireteam'
    if '/Coop/' in f: return 'coop-template'
    return 'other'
rows = []
for f, d in sorted(layers):
    first = d[0]; p = first['Properties']
    teams = [e for e in d if e['Type'] == 'BP_SQLayerTeamConfig_C']
    teams.sort(key=lambda e: 1 if (e['Properties'].get('Index') or '').endswith('Team_Two') else 0)
    data = p.get('Data') or {}
    tname = ((data.get('DataTable') or {}).get('ObjectPath', '')).rsplit('/', 1)[-1].rsplit('.', 1)[0]
    row = (tables.get(tname) or {}).get(data.get('RowName'))
    display = ''
    for k, v in (row or {}).items():
        if k.startswith('DisplayName'): display = v.get('SourceString', '') if isinstance(v, dict) else v
    mode = (p.get('GameMode') or {}).get('RowName', '')
    tc = []
    for t in teams[:2]:
        spec = (t['Properties'].get('SpecificFactionSetup') or {}).get('AssetPathName', '')
        tc += list(faction_of(spec))
    while len(tc) < 4: tc += ['', '']
    pkg = os.path.relpath(f, root)[:-5].replace('SquadGame/Content/', '/Game/').replace('SquadGame/Plugins/', '/Plugins/')
    ver = re.search(r'_v(\d+)', first['Name'])
    rows.append([first['Name'], p.get('Id', ''), display, p.get('LevelId', ''), mode, ver.group(1) if ver else '', 'yes' if mode.lower() == 'seed' else 'no',
                 tc[0], tc[2], tc[1], tc[3], str(p.get('ObjectivesCount', '')), kind_of(f), pkg])
rows.sort(key=lambda r: (r[12], r[3].lower(), r[0].lower()))
hdr = ['layer_id', 'id_property', 'display_name', 'map', 'gamemode', 'version', 'seed', 'team1_faction', 'team2_faction', 'team1_setup', 'team2_setup', 'objectives', 'kind', 'package']
with open(EXPORT + 'layers.tsv', 'w') as out:
    out.write('\t'.join(hdr) + '\n')
    for r in rows: out.write('\t'.join(r) + '\n')
print(len(rows), collections.Counter(r[12] for r in rows), 'seed', sum(1 for r in rows if r[6] == 'yes'))
print('no display', collections.Counter(r[12] for r in rows if not r[2]))
