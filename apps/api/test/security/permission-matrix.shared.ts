// The database-backed half of the permission matrix: one integration app, one
// API token per probed permission set, and the per-route sweep. The
// permission-matrix.part-N.test.ts files each call registerPermissionSweep()
// for their own slice of the route table (see permission-matrix.routes.ts).
import * as schema from '@squad/db/schema';
import { playerApiTokens } from '@squad/db/schema';
import { isSquadPermissionKey } from '@squad/shared-config';
import { drizzle } from 'drizzle-orm/postgres-js';
import type { InjectOptions } from 'fastify';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mintApiToken } from '../../src/lib/api-tokens.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  makeFakeBridge,
} from '../integration/harness.js';
import {
  ALL_PERM_KEYS,
  protectedRoutes,
  requiredSetKey,
  requiredSetsForPart,
  routesForPart,
} from './permission-matrix.routes.js';

const OWNER_STEAM = testSteamId(700001);

function canonicalUrl(url: string): string {
  return url.replace(/:([a-zA-Z_]+)/g, (_m, name: string) => {
    if (name === 'id') return '00000000-0000-0000-0000-000000000001';
    if (name === 'playerId') return '00000000-0000-0000-0000-000000000002';
    if (name === 'filename') return 'Server.cfg';
    if (name === 'versionId') return '00000000-0000-0000-0000-000000000001';
    return 'placeholder';
  });
}

let h: IntegrationHarness;
let sql: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;

/** Request headers that authenticate each matrix user (session cookie or API token). */
const authHeaders = new Map<string, Record<string, string>>();
/**
 * Holds exactly `perms`: an API token of the all-powerful seeded Owner narrowed
 * to `perms` (`role ∩ scopes`, `narrowToTokenScopes`). A session-based user
 * cannot do this: a role without `panel_access` is dropped to anonymous (#33)
 * and, with `panel_access`, derives far more than the set; flag-gated keys
 * additionally need role flags that the DB ties to `panel_access` (#36).
 */
async function createTokenUserWithPerms(key: string, perms: string[]): Promise<void> {
  const ownerPlayerId = h.seed.ownerPlayerId;
  if (!ownerPlayerId) throw new Error('matrix needs the seeded owner');
  const minted = mintApiToken();
  await db.insert(playerApiTokens).values({
    id: minted.id,
    playerId: ownerPlayerId,
    name: `matrix-${key}`,
    tokenHash: minted.tokenHash,
    scopes: perms,
  });
  authHeaders.set(key, { authorization: `Bearer ${minted.plaintext}` });
}

async function inject(
  method: string,
  url: string,
  cookieKey: string,
): Promise<{ statusCode: number; body: string }> {
  const headers = authHeaders.get(cookieKey);
  if (!headers) throw new Error(`no credentials for key "${cookieKey}"`);
  // Methods come from the registered route table, so they are valid HTTP methods.
  const res = await h.app.inject({ method: method as InjectOptions['method'], url, headers });
  return { statusCode: res.statusCode, body: res.body };
}

/**
 * Routes whose handler adds its own 403 on top of `config.permissions`. The
 * global gate answers a missing permission with `{ error: 'forbidden', required }`;
 * these handlers answer a bare `{ error: 'forbidden' }`, which is the expected
 * outcome for the full-permission probe because the matrix user is a
 * permission-narrowed API token that carries no role flags.
 */
const HANDLER_FORBIDDEN_ROUTES: ReadonlyMap<string, string> = new Map([
  [
    'GET /api/v1/players/:playerId/dossier',
    'combatGuard: a foreign player needs the combatView role flag',
  ],
]);

/**
 * Asserts that a request holding every required permission got past the gate
 * and did not crash: not 401, not a gate 403 (the one carrying `required`, or
 * any 403 on a route outside `HANDLER_FORBIDDEN_ROUTES`) and not 5xx. Anything
 * else counts, including 400 for the body-less probe and 404 from a handler
 * that looked up the placeholder id.
 */
function expectLetThrough(
  routeLabel: string,
  res: { statusCode: number; body: string },
  allowHandlerForbidden = false,
): void {
  const detail = `${routeLabel} -> ${res.statusCode} ${res.body.slice(0, 200)}`;
  if (res.statusCode === 403) {
    // `config.squadPermissions` is checked after `permissions`: a 403 naming a Squad
    // permission means the probe already passed the permission gate.
    const { required } = JSON.parse(res.body) as { required?: unknown };
    if (typeof required === 'string' && isSquadPermissionKey(required)) return;
  }
  if (res.statusCode === 403 && allowHandlerForbidden) {
    expect(JSON.parse(res.body), detail).toEqual({ error: 'forbidden' });
    return;
  }
  expect([401, 403].includes(res.statusCode) || res.statusCode >= 500, detail).toBe(false);
}

/**
 * Registers the `permission matrix` suite for one slice of the protected
 * routes. It builds the integration app once in `beforeAll`, creates a token
 * user for the empty set, for every permission key alone and for every unique
 * required-permission set of the WHOLE route table, then runs two groups:
 *
 * - per distinct required set of the slice, on one representative route: each
 *   permission key alone is let through only when the set is exactly that key
 *   and answers 403 otherwise. The `required ⊆ granted` check is the same code
 *   for every route, so repeating all keys on every route would only repeat
 *   this case;
 * - per route of the slice: 403 with no permissions, 403 with one key outside
 *   the required set, and a positive outcome (not 401/403/5xx) with the full
 *   required set.
 *
 * Call it once per test file, at the top level.
 *
 * @param part - 1-based slice number, see `routesForPart`.
 * @throws If `part` is outside `1..PERMISSION_MATRIX_PART_COUNT`.
 */
export function registerPermissionSweep(part: number): void {
  const sweptRoutes = routesForPart(protectedRoutes, part);
  const probedSets = requiredSetsForPart(protectedRoutes, part);

  describe('permission matrix', () => {
    beforeAll(async () => {
      h = await buildIntegrationApp({
        seedOwner: { steamId64: OWNER_STEAM },
        // POST /host/cleanup-orphans lists panel directories and containers; the
        // default fake bridge has no such methods and the handler would crash.
        bridge: Object.assign(makeFakeBridge(), {
          listPanelDirs: async () => ({ configs: [], saved: [], sidecars: [] }),
          listSquadContainers: async () => ({ containers: [], sidecars: [] }),
        }),
      });

      sql = postgres(h.url, { max: 10, onnotice: () => undefined });
      db = drizzle(sql, { schema }) as unknown as ReturnType<typeof drizzle<typeof schema>>;

      const uniqueRequiredSets = new Set(protectedRoutes.map((r) => requiredSetKey(r.required)));

      const tasks: Array<[string, string[]]> = [
        ['noPerms', []],
        ...ALL_PERM_KEYS.map((perm): [string, string[]] => [perm, [perm]]),
        ...[...uniqueRequiredSets].map((setKey): [string, string[]] => [
          `full:${setKey}`,
          setKey.split(',').filter(Boolean),
        ]),
      ];

      await Promise.all(tasks.map(([key, perms]) => createTokenUserWithPerms(key, perms)));
    });

    afterAll(async () => {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await h.cleanup();
    }, 60_000);

    for (const { method, url, required } of probedSets) {
      const targetUrl = canonicalUrl(url);

      describe(`required set [${requiredSetKey(required)}] via ${method} ${url}`, () => {
        for (const perm of ALL_PERM_KEYS) {
          const isExact = required.length === 1 && required[0] === perm;

          it(`with only ${perm}: ${isExact ? 'allowed' : '403'}`, async () => {
            const res = await inject(method, targetUrl, perm);
            if (isExact) {
              expectLetThrough(
                `${method} ${url}`,
                res,
                HANDLER_FORBIDDEN_ROUTES.has(`${method} ${url}`),
              );
            } else {
              expect(res.statusCode).toBe(403);
            }
          });
        }
      });
    }

    for (const [index, route] of sweptRoutes.entries()) {
      const { method, url, required } = route;
      const targetUrl = canonicalUrl(url);
      const fullKey = `full:${requiredSetKey(required)}`;
      const foreignKeys = ALL_PERM_KEYS.filter((perm) => !required.includes(perm));
      const foreignKey = foreignKeys[index % foreignKeys.length];

      describe(`${method} ${url}`, () => {
        it('returns 403 to a user with no permissions', async () => {
          const res = await inject(method, targetUrl, 'noPerms');
          expect(res.statusCode).toBe(403);
        });

        it(`returns 403 to a user holding only ${foreignKey}`, async () => {
          const res = await inject(method, targetUrl, String(foreignKey));
          expect(res.statusCode).toBe(403);
        });

        it('lets a user with all required permissions through (not 401/403/5xx)', async () => {
          const res = await inject(method, targetUrl, fullKey);
          expectLetThrough(
            `${method} ${url}`,
            res,
            HANDLER_FORBIDDEN_ROUTES.has(`${method} ${url}`),
          );
        });
      });
    }
  });
}
