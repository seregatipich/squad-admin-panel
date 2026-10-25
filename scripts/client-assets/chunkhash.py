"""Writes chunk-hashes.tsv: the sha256 of each imported texture's container chunks, read with `retoc get`."""
import os, subprocess, hashlib, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import WORK
BASE = WORK
R = os.environ['RETOC']
P = os.environ['CLIENT_PAKS'].rstrip('/') + '/'
chunks = {}
for fn in os.listdir(BASE + 'lists'):
    if not fn.endswith('.txt'): continue
    for line in open(BASE + 'lists/' + fn):
        p = line.split()
        if len(p) < 5: continue
        chunks.setdefault(p[-1].replace('../../../', ''), []).append((p[0], p[1], p[2]))
out = open(BASE + 'chunk-hashes.tsv', 'w')
for line in open(BASE + 'build-results.tsv'):
    f = line.rstrip('\n').split('\t')
    asset = f[4]
    h = hashlib.sha256(); parts = []
    for path in (asset, asset[:-len('.uasset')] + '.ubulk'):
        for container, cid, kind in chunks.get(path, []):
            data = subprocess.run([R, 'get', P + container + '.utoc', cid, '-'], capture_output=True, check=True).stdout
            h.update(data); parts.append(f'{kind}:{len(data)}')
    out.write('\t'.join([f[1], f[0], asset, h.hexdigest(), ','.join(parts)]) + '\n')
out.close()
print('done')
