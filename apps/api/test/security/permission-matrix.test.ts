// Route-table canaries for the permission matrix. The database-backed sweep
// lives in permission-matrix.part-<n>.test.ts (see permission-matrix.shared.ts);
// nothing here touches Postgres.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { routesDir } from '../helpers/route-table.js';
import {
  distinctRequiredSets,
  PERMISSION_MATRIX_PART_COUNT,
  protectedRoutes,
  requiredSetKey,
  requiredSetsForPart,
  routesForPart,
  wsRoutes,
} from './permission-matrix.routes.js';

describe('permission matrix coverage', () => {
  it('builds the table from every route module that declares config.permissions', () => {
    const modulesWithPermissions = readdirSync(routesDir)
      .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
      .filter((name) => /\bpermissions:\s*\[/.test(readFileSync(`${routesDir}/${name}`, 'utf8')));
    const modulesInMatrix = new Set([...protectedRoutes, ...wsRoutes].map((route) => route.file));

    expect(modulesWithPermissions.length).toBeGreaterThan(50);
    expect(modulesWithPermissions.filter((name) => !modulesInMatrix.has(name))).toEqual([]);
  });

  it('lists every permissioned route exactly once, with a non-empty required set', () => {
    const identities = protectedRoutes.map((route) => `${route.method} ${route.url}`);

    expect(new Set(identities).size).toBe(identities.length);
    expect(protectedRoutes.every((route) => route.required.length > 0)).toBe(true);
    expect(protectedRoutes.length).toBeGreaterThan(200);
  });

  it('includes Admins.cfg drift and force-sync routes', () => {
    expect(protectedRoutes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'GET',
          url: '/api/v1/admins-cfg/drift',
          required: ['admin_group:view'],
        }),
        expect.objectContaining({
          method: 'POST',
          url: '/api/v1/admins-cfg/sync',
          required: ['admin_group:edit'],
        }),
      ]),
    );
  });

  it('sweeps POST /api/v1/servers/:id/update — server-update.ts was previously missing from collectProtectedRoutes() (#271)', () => {
    expect(protectedRoutes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'POST',
          url: '/api/v1/servers/:id/update',
          required: ['server:update'],
        }),
      ]),
    );
  });

  it('tracks exactly the four currently-permissioned websocket routes (#250) — update deliberately if this list changes', () => {
    const sorted = wsRoutes
      .map(({ method, url, required }) => ({ method, url, required }))
      .sort((a, b) => `${a.method} ${a.url}`.localeCompare(`${b.method} ${b.url}`));
    expect(sorted).toEqual([
      { method: 'GET', url: '/api/v1/depot/progress/ws', required: ['server:view'] },
      { method: 'GET', url: '/api/v1/servers/:id/install/ws', required: ['server:view'] },
      { method: 'GET', url: '/api/v1/servers/:id/logs/ws', required: ['server:download_logs'] },
      { method: 'GET', url: '/api/v1/ws/live', required: ['server:view'] },
    ]);
  });
});

describe('permission matrix sweep partition', () => {
  const parts = Array.from({ length: PERMISSION_MATRIX_PART_COUNT }, (_unused, index) => index + 1);

  it('assigns every protected route to exactly one part', () => {
    const swept = parts.flatMap((part) => routesForPart(protectedRoutes, part));

    expect(swept).toHaveLength(protectedRoutes.length);
    expect(new Set(swept).size).toBe(swept.length);
    expect(new Set(swept)).toEqual(new Set(protectedRoutes));
  });

  it('probes every distinct required set with every key in exactly one part', () => {
    const distinct = distinctRequiredSets(protectedRoutes);
    const probed = parts.flatMap((part) => requiredSetsForPart(protectedRoutes, part));

    expect(distinct.map((route) => requiredSetKey(route.required))).toEqual([
      ...new Set(protectedRoutes.map((route) => requiredSetKey(route.required))),
    ]);
    expect(probed).toHaveLength(distinct.length);
    expect(new Set(probed)).toEqual(new Set(distinct));
  });

  it('keeps the parts within one route of each other so the shards stay balanced', () => {
    const sizes = parts.map((part) => routesForPart(protectedRoutes, part).length);

    expect(Math.min(...sizes)).toBeGreaterThan(0);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  });

  it('rejects a part outside the configured range', () => {
    expect(() => routesForPart(protectedRoutes, 0)).toThrow(/part must be an integer/);
    expect(() => routesForPart(protectedRoutes, PERMISSION_MATRIX_PART_COUNT + 1)).toThrow(
      /part must be an integer/,
    );
    expect(() => routesForPart(protectedRoutes, 1.5)).toThrow(/part must be an integer/);
  });

  it('has exactly one test file per part, each sweeping its own part', () => {
    const partFiles = readdirSync(import.meta.dirname)
      .filter((name) => /^permission-matrix\.part-\d+\.test\.ts$/.test(name))
      .sort();

    expect(partFiles).toEqual(parts.map((part) => `permission-matrix.part-${part}.test.ts`));
    for (const part of parts) {
      const source = readFileSync(
        new URL(`./permission-matrix.part-${part}.test.ts`, import.meta.url),
        'utf8',
      );
      expect(source).toMatch(new RegExp(`^registerPermissionSweep\\(${part}\\);$`, 'm'));
    }
  });
});
