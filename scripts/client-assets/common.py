"""Shared helpers of the client import: the name key of the panel, the paths of the work and export folders, the manifest before the import."""
import json, re, os, collections, csv
def squash(s): return re.sub(r'[^a-z0-9]','',s.lower())
def asset_key(engine_id):
    s=re.sub(r'^BP_','',engine_id,flags=re.I); s=re.sub(r'_\d{5,}$','',s); s=re.sub(r'_C$','',s,flags=re.I); return squash(s)
import subprocess
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.environ.get('CLIENT_ASSETS_REPO') or subprocess.check_output(['git', '-C', HERE, 'rev-parse', '--show-toplevel']).decode().strip()
WORK = os.environ['CLIENT_ASSETS_WORK'].rstrip('/') + '/'
EXPORT = os.environ.get('CLIENT_ASSETS_EXPORT', WORK + 'export').rstrip('/') + '/'
# The manifest and the kits folder before the client import (origin/dev at 7195743e8): the plan is computed against them.
BASE_REF = os.environ.get('CLIENT_ASSETS_BASE_REF', '7195743e8')
def read_manifest():
    src=subprocess.check_output(['git','-C',REPO,'show',BASE_REF+':apps/web/src/lib/asset-manifest.ts']).decode()
    def tup(name):
        m=re.search(r'export const '+name+r' = \[(.*?)\] as const;',src,re.S); return re.findall(r"'([^']+)'",m.group(1))
    aliases={}
    m=re.search(r'export const WEAPON_ALIASES[^=]*= \{(.*?)\n\};',src,re.S)
    for k,v in re.findall(r"^\s*(?:'([^']+)'|([A-Za-z0-9_]+)):\s*'([^']+)',",m.group(1),re.M) and [(a or b,c) for a,b,c in re.findall(r"^\s*(?:'([^']+)'|([A-Za-z0-9_]+)):\s*'([^']+)',",m.group(1),re.M)]:
        aliases[k]=v
    return tup('WEAPON_ICONS'),tup('VEHICLE_ICONS'),aliases
