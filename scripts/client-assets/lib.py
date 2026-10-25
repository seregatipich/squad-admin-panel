"""Reads the compact index of the exported blueprints: inheritance chain and class default object properties."""
import pickle, re, json
import os
IDX = pickle.load(open(os.environ['CLIENT_ASSETS_WORK'].rstrip('/') + '/index.pkl', 'rb'))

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
    out = []
    seen = set()
    while pkg and pkg in IDX and pkg not in seen:
        seen.add(pkg); out.append(pkg)
        c = cls_export(pkg)
        pkg = pk(c['super']) if c and c['super'] else None
    return out

def prop(pkg, key):
    """first value of a CDO property along the inheritance chain, with the package that sets it"""
    for p in chain(pkg):
        d = cdo(p)
        if d and key in d['props']: return d['props'][key], p
    return None, None

def ftext(v):
    if isinstance(v, dict) and 'SourceString' in v: return v.get('LocalizedString') or v.get('SourceString')
    return v
def objname(v):
    if isinstance(v, dict) and 'ObjectPath' in v: return v['ObjectPath']
    if isinstance(v, dict) and 'AssetPathName' in v: return v['AssetPathName']
    return None
