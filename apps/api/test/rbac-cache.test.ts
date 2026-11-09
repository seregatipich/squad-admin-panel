import type { DatabaseClient } from '@squad/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  invalidateAllPermissionCaches,
  invalidatePermissionCache,
  loadUserPermissions,
  PERMISSION_CACHE_MAX_ENTRIES,
  permissionCacheSize,
} from '../src/lib/rbac.js';

// A player with no role: loadUserPermissions caches the empty context without
// any further query, so the cache's own bookkeeping is all that is exercised.
const roleless = { execute: vi.fn().mockResolvedValue([]) } as unknown as DatabaseClient;

// The cache is module state: a file that ran earlier in a shared worker may have left entries.
beforeEach(() => {
  invalidateAllPermissionCaches();
});

afterEach(() => {
  invalidateAllPermissionCaches();
  vi.useRealTimers();
});

describe('permission cache bounds (#66)', () => {
  it('evicts expired entries instead of keeping every player ever seen', async () => {
    vi.useFakeTimers();
    for (let i = 0; i < 50; i++) await loadUserPermissions(roleless, `player-${i}`);
    expect(permissionCacheSize()).toBe(50);

    vi.advanceTimersByTime(31_000);
    await loadUserPermissions(roleless, 'player-after-ttl');

    expect(permissionCacheSize()).toBe(1);
  });

  it('never grows past its entry cap', async () => {
    for (let i = 0; i < PERMISSION_CACHE_MAX_ENTRIES + 25; i++) {
      await loadUserPermissions(roleless, `player-${i}`);
    }
    expect(permissionCacheSize()).toBe(PERMISSION_CACHE_MAX_ENTRIES);
  });
});

describe('permission cache single-flight', () => {
  const PLAYER_ID = 'player-single-flight';

  /** A db whose one query stays pending until `release()`, returning an Owner row. */
  function gatedDb() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execute = vi.fn(async () => {
      await gate;
      return [
        {
          player_id: PLAYER_ID,
          steam_id64: '76561198000009200',
          canonical_name: 'Flight',
          role_id: 'role-owner',
          role_name: 'Owner',
          is_system_role: true,
          panel_access: true,
          squad_permissions: [],
          explicit_permissions: [],
        },
      ];
    });
    const select = vi.fn(() => {
      throw new Error('the role_permissions keys must come from the single query');
    });
    return { db: { execute, select } as unknown as DatabaseClient, execute, select, release };
  }

  it('runs one query for parallel misses of the same player', async () => {
    const { db, execute, select, release } = gatedDb();

    const loads = Array.from({ length: 12 }, () => loadUserPermissions(db, PLAYER_ID));
    release();
    const contexts = await Promise.all(loads);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
    expect(new Set(contexts).size).toBe(1);
    expect(contexts[0]?.isOwner).toBe(true);
  });

  it('uses the role_permissions keys the single query returns', async () => {
    const db = {
      execute: vi.fn(async () => [
        {
          player_id: PLAYER_ID,
          steam_id64: null,
          canonical_name: 'Granted',
          role_id: 'role-custom',
          role_name: 'Custom',
          is_system_role: false,
          panel_access: false,
          squad_permissions: [],
          explicit_permissions: ['server:view'],
        },
      ]),
    } as unknown as DatabaseClient;

    const context = await loadUserPermissions(db, 'player-explicit');

    expect(context.permissions.has('server:view')).toBe(true);
  });

  it('does not cache a result whose player was invalidated while the query ran', async () => {
    const { db, execute, release } = gatedDb();

    const stale = loadUserPermissions(db, PLAYER_ID);
    invalidatePermissionCache(PLAYER_ID);
    release();
    await stale;
    expect(permissionCacheSize()).toBe(0);

    await loadUserPermissions(db, PLAYER_ID);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('lets the next request retry after a failed query', async () => {
    const execute = vi
      .fn()
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce([]);
    const db = { execute } as unknown as DatabaseClient;

    await expect(loadUserPermissions(db, 'player-retry')).rejects.toThrow('connection reset');
    await expect(loadUserPermissions(db, 'player-retry')).resolves.toBeDefined();
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
