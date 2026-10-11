// The route table behind the permission matrix. It needs no database, so the
// partition guard in permission-matrix.test.ts can prove the split of the
// sweep without Postgres.
import { PERMISSIONS, type PermissionKey } from '@squad/shared-config';
import { collectRoutes } from '../helpers/route-table.js';

/** One registered route that declares `config.permissions`. */
export interface RouteSpec {
  method: string;
  url: string;
  required: string[];
  /** Route module file name under src/routes/. */
  file: string;
}

/**
 * How many test files share the sweep. CI shards the API suite by file, so the
 * sweep only spreads over shards when it is split across files; each part pays
 * its own app build and token setup, which is why this stays at one part per
 * CI shard.
 */
export const PERMISSION_MATRIX_PART_COUNT = 4;

/**
 * Reads every route registered by `registerRoutes()` (the real route table,
 * through `collectRoutes()`) and keeps the ones that declare
 * `config.permissions`.
 *
 * Fastify mirrors every GET with a synthetic HEAD route; a HEAD that shares its
 * URL with a GET of the same module is dropped, because it carries the same
 * config and handler and only doubles the sweep.
 *
 * @returns `routes` for the HTTP sweep and `wsRoutes` for the websocket routes,
 *   which `.inject()` cannot upgrade and which are only tracked by a canary.
 */
async function collectProtectedRoutes(): Promise<{ routes: RouteSpec[]; wsRoutes: RouteSpec[] }> {
  const table = await collectRoutes();
  const getRoutes = new Set(
    table.filter((r) => r.method === 'GET').map((r) => `${r.file} ${r.url}`),
  );

  const routes: RouteSpec[] = [];
  const wsRoutes: RouteSpec[] = [];
  for (const record of table) {
    const required = record.config.permissions as string[] | undefined;
    if (!required || required.length === 0) continue;
    if (record.method === 'HEAD' && getRoutes.has(`${record.file} ${record.url}`)) continue;
    const spec: RouteSpec = { method: record.method, url: record.url, required, file: record.file };
    (record.websocket ? wsRoutes : routes).push(spec);
  }
  return { routes, wsRoutes };
}

/** Every permission key in the catalogue; the sweep probes each route with each one alone. */
export const ALL_PERM_KEYS = PERMISSIONS.map((p) => p.key) as PermissionKey[];

export const { routes: protectedRoutes, wsRoutes } = await collectProtectedRoutes();

/**
 * The routes one sweep file covers: those whose index in the collected table
 * is congruent to `part - 1` modulo the part count. Residues are disjoint and
 * exhaustive, so no route can be dropped or swept twice, and consecutive
 * routes (which come from the same route file and cost the same) are spread
 * evenly over the parts.
 *
 * @param routes - The full protected-route table, in registration order.
 * @param part - 1-based part number, between 1 and `PERMISSION_MATRIX_PART_COUNT`.
 * @returns The routes of that part, in their original relative order.
 * @throws If `part` is not an integer within range.
 */
export function routesForPart(routes: readonly RouteSpec[], part: number): RouteSpec[] {
  if (!Number.isInteger(part) || part < 1 || part > PERMISSION_MATRIX_PART_COUNT) {
    throw new Error(
      `permission matrix part must be an integer from 1 to ${PERMISSION_MATRIX_PART_COUNT}, got ${part}`,
    );
  }
  return routes.filter((_route, index) => index % PERMISSION_MATRIX_PART_COUNT === part - 1);
}

/**
 * Stable identity of a required-permission set: the keys sorted and joined, so
 * `['a', 'b']` and `['b', 'a']` are the same set.
 */
export function requiredSetKey(required: readonly string[]): string {
  return required.slice().sort().join(',');
}

/**
 * One representative route per distinct required-permission set, in order of
 * first use. The grant check is `required ⊆ granted`, so probing one route per
 * set with every single key covers the check for all routes sharing that set.
 */
export function distinctRequiredSets(routes: readonly RouteSpec[]): RouteSpec[] {
  const firstRouteOfSet = new Map<string, RouteSpec>();
  for (const route of routes) {
    const key = requiredSetKey(route.required);
    if (!firstRouteOfSet.has(key)) firstRouteOfSet.set(key, route);
  }
  return [...firstRouteOfSet.values()];
}

/**
 * The representative routes whose required set one sweep file probes with
 * every key: the same modulo split `routesForPart` uses, over
 * `distinctRequiredSets`, so every set is probed in exactly one part.
 *
 * @param routes - The full protected-route table.
 * @param part - 1-based part number, between 1 and `PERMISSION_MATRIX_PART_COUNT`.
 * @throws If `part` is not an integer within range.
 */
export function requiredSetsForPart(routes: readonly RouteSpec[], part: number): RouteSpec[] {
  return routesForPart(distinctRequiredSets(routes), part);
}
