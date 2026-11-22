import { PERMISSIONS } from '@squad/shared-config/permissions';
import { describe, expect, it } from 'vitest';
import { applyScopePreset, SCOPE_PRESETS } from './scope-presets';

const preset = (id: string) => SCOPE_PRESETS.find((p) => p.id === id)!;

describe('applyScopePreset', () => {
  it('keeps the approved preset sizes (§2.G)', () => {
    expect(preset('read').keys).toHaveLength(15);
    expect(preset('moderation').keys).toHaveLength(23);
    expect(preset('moderation').keys).not.toContain('player:view_ips');
    expect(preset('federation').keys).toEqual(['banlist:read', 'ban_source:view']);
  });

  it('names only keys from the permission catalog', () => {
    const catalog = new Set(PERMISSIONS.map((p) => p.key as string));
    for (const p of SCOPE_PRESETS) for (const key of p.keys ?? []) expect(catalog).toContain(key);
  });

  it('ticks only the keys the creator holds and counts the rest as skipped', () => {
    const { scopes, skipped } = applyScopePreset(preset('federation'), ['banlist:read', 'x:y']);
    expect([...scopes]).toEqual(['banlist:read']);
    expect(skipped).toBe(1);
  });

  it('gives full access as every key the creator holds', () => {
    const { scopes, skipped } = applyScopePreset(preset('full'), ['a:b', 'c:d']);
    expect([...scopes]).toEqual(['a:b', 'c:d']);
    expect(skipped).toBe(0);
  });
});
