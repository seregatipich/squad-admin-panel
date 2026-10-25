"""Lists the textures that the exported blueprints and widgets reference (texrefs.json) and the ones to decode (texlist-refs.txt)."""
import json, os, sys, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import WORK
from lib import IDX

references = collections.defaultdict(set)


def collect(value, key, owner):
    """Records every `Texture2D` object reference found in a property value."""
    if isinstance(value, dict):
        name = value.get('ObjectName')
        if isinstance(name, str) and name.startswith("Texture2D'"):
            references[value['ObjectPath']].add((owner, key))
        for item in value.values():
            collect(item, key, owner)
    elif isinstance(value, list):
        for item in value:
            collect(item, key, owner)


for package, entry in IDX.items():
    owner = '/'.join(package.split('/')[2:4]) if package.startswith('/Game/') else 'plugin'
    for export in entry['exports']:
        for key, value in export['props'].items():
            collect(value, key, owner)

json.dump({path: sorted(owners) for path, owners in references.items()}, open(WORK + 'texrefs.json', 'w'))
wanted = sorted({path.rsplit('.', 1)[0] for path in references if path.startswith(('/Game/Art/Items', '/Game/Blueprints/Items', '/Game/UI', '/Game/Vehicles'))})
open(WORK + 'out/texlist-refs.txt', 'w').write('\n'.join(wanted) + '\n')
print(len(references), 'referenced textures,', len(wanted), 'to decode')
