"""Reads the compact index of the exported blueprints: inheritance chain and class default object properties."""
import pickle, re, json
import os, sys
IDX = pickle.load(open(os.environ['CLIENT_ASSETS_WORK'].rstrip('/') + '/index.pkl', 'rb'))
# The game resolves package paths without regard to case, and a reference can differ from its package in case only.
# Two packages whose paths differ in case only cannot both be reached that way: the first in sorted order wins.
IDX_BY_LOWER = {}
for _k in sorted(IDX):
    if _k.lower() in IDX_BY_LOWER:
        print(f'warning: packages {IDX_BY_LOWER[_k.lower()]} and {_k} differ in case only; references resolve to the first', file=sys.stderr)
        continue
    IDX_BY_LOWER[_k.lower()] = _k

def find(pkg):
    """the indexed package a reference points to, matched without regard to case; None when it is not in the dump"""
    return IDX_BY_LOWER.get(pkg.lower()) if pkg else None

def pk(objpath):
    """package of an ObjectPath like /Game/X/Y.Y_C or /Game/X/Y.0"""
    return objpath.rsplit('.', 1)[0] if objpath else None

def cls_export(pkg):
    e = IDX.get(pkg)
    if not e: return None
    for x in e['exports']:
        if x['type'] == 'BlueprintGeneratedClass': return x
    return None

def cdo(pkg):
    e = IDX.get(pkg)
    if not e: return None
    for x in e['exports']:
        if x['name'].startswith('Default__'): return x
    return None

def chain(pkg):
    """the package and its ancestors, nearest first; a parent is found through its lower-cased path"""
    out = []
    seen = set()
    pkg = find(pkg)
    while pkg and pkg not in seen:
        seen.add(pkg); out.append(pkg)
        c = cls_export(pkg)
        pkg = find(pk(c['super'])) if c and c['super'] else None
    return out

def prop(pkg, key):
    """first value of a CDO property along the inheritance chain, with the package that sets it"""
    for p in chain(pkg):
        d = cdo(p)
        if d and key in d['props']: return d['props'][key], p
    return None, None

def prop_struct(pkg, key):
    """a struct property of the CDO, merged along the inheritance chain from the root class down to `pkg`:
    a child stores only the fields it changes, so its fields override the parent's and the parent's other fields survive.
    Returns (merged struct, nearest package that sets the key), or (None, None) when no class of the chain sets it."""
    merged, source = None, None
    for p in reversed(chain(pkg)):
        d = cdo(p)
        if d and isinstance(d['props'].get(key), dict):
            merged = {**(merged or {}), **d['props'][key]}
            source = p
    return merged, source

def ftext(v):
    if isinstance(v, dict) and 'SourceString' in v: return v.get('LocalizedString') or v.get('SourceString')
    return v
def objname(v):
    if isinstance(v, dict) and 'ObjectPath' in v: return v['ObjectPath']
    if isinstance(v, dict) and 'AssetPathName' in v: return v['AssetPathName']
    return None
