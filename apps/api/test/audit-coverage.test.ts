/**
 * CI guard for TZ §17.12: every mutating route (POST/PUT/PATCH/DELETE)
 * must declare config.audit — either an {action, resource} object that
 * plugins/audit.ts persists, `'manual'` for a handler that writes its own
 * audit_log rows (checked below: its module must call writeAuditEntry), or
 * the explicit `false` for the short allowlist of machine-integration
 * endpoints that are deliberately unaudited (MACHINE_INTEGRATION_EXCEPTIONS).
 *
 * The route table comes from `registerRoutes()` — the single registration
 * list `server.ts` and the integration harness use — one route module at a
 * time, so every route is attributed to its source file. Nothing needs a live
 * DB/Redis/bridge: the decorations routes touch at registration are inert.
 * Paths under /api/docs (Swagger static UI) are excluded.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import {
  collectRoutes,
  type RouteRecord,
  registeredRouteFiles,
  routesDir,
} from './helpers/route-table.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SWAGGER_PREFIX = '/api/docs';

/** Machine-to-machine endpoints that answer before any panel state changes. */
const MACHINE_INTEGRATION_EXCEPTIONS = new Set(['POST /api/v1/integrations/balancer/proposals']);

const routeKey = (r: { method: string; url: string }): string => `${r.method} ${r.url}`;

/**
 * Source text of a route module: the registered entry file plus, when the
 * module was split into sub-plugins, every file of its sibling directory
 * (`routes/clans.ts` + `routes/clans/*.ts`). The source-level checks below ask
 * whether a module writes audit rows or emits diag events, which holds for the
 * module as a whole rather than for one of its files.
 */
function routeModuleSource(file: string): string {
  const entry = path.join(routesDir, file);
  const parts = [readFileSync(entry, 'utf8')];
  const subPluginDir = entry.replace(/\.ts$/, '');
  if (existsSync(subPluginDir) && statSync(subPluginDir).isDirectory()) {
    for (const name of readdirSync(subPluginDir).sort()) {
      if (name.endsWith('.ts')) parts.push(readFileSync(path.join(subPluginDir, name), 'utf8'));
    }
  }
  return parts.join('\n');
}

const routesPromise = collectRoutes();

function mutatingRoutes(routes: RouteRecord[]): RouteRecord[] {
  return routes.filter((r) => MUTATING.has(r.method) && !r.url.startsWith(SWAGGER_PREFIX));
}

describe('audit coverage (TZ §17.12 CI guard)', () => {
  it('collects the full registerRoutes() table, not a hand-picked subset', async () => {
    const routes = await routesPromise;
    expect(new Set(routes.map((r) => r.file)).size).toBe(registeredRouteFiles().length);
    expect(registeredRouteFiles().length).toBeGreaterThan(100);
  });

  it('every mutating route declares config.audit', async () => {
    const mutating = mutatingRoutes(await routesPromise);
    expect(mutating.length).toBeGreaterThan(0);

    const missing = mutating.filter((r) => !Object.hasOwn(r.config, 'audit'));
    if (missing.length > 0) {
      const lines = missing.map((r) => `  ${r.method} ${r.url} (${r.file})`).join('\n');
      throw new Error(
        `Routes missing config.audit (add { action, resource }, 'manual' or, allowlisted, false):\n${lines}`,
      );
    }
  });

  it('mutating-verb routes with audit: false are limited to explicit machine-integration exceptions', async () => {
    const routes = await routesPromise;
    const falsy = routes.filter(
      (r) =>
        MUTATING.has(r.method) && !r.url.startsWith(SWAGGER_PREFIX) && r.config.audit === false,
    );
    for (const r of falsy) {
      const key = routeKey(r);
      expect(
        MACHINE_INTEGRATION_EXCEPTIONS.has(key),
        `unexpected audit:false on ${key} — declare config.audit: { action, resource }`,
      ).toBe(true);
    }
  });

  // Audit #102/#116: ban-sources and banned-names used `audit: false` with a
  // hand-written audit entry on the success path only, and escaped this guard
  // because their modules were not in its registration list.
  it.each([
    'POST /api/v1/ban-sources',
    'PUT /api/v1/ban-sources/:id',
    'DELETE /api/v1/ban-sources/:id',
    'POST /api/v1/ban-sources/:id/sync',
    'POST /api/v1/banned-names',
    'PATCH /api/v1/banned-names/:id',
    'DELETE /api/v1/banned-names/:id',
  ])('%s declares a declarative config.audit', async (key) => {
    const routes = await routesPromise;
    const route = routes.find((r) => routeKey(r) === key);
    expect(route, `${key} is not registered`).toBeDefined();
    expect(route?.config.audit).toMatchObject({
      action: expect.any(String),
      resource: expect.any(String),
    });
  });

  it("every audit: 'manual' route lives in a module that writes audit_log itself", async () => {
    const manualFiles = new Set(
      mutatingRoutes(await routesPromise)
        .filter((r) => r.config.audit === 'manual')
        .map((r) => r.file),
    );
    const silent = [...manualFiles].filter((file) => {
      const source = routeModuleSource(file);
      return !source.includes('writeAuditEntry(');
    });
    expect(silent, "modules declaring audit: 'manual' without a writeAuditEntry call").toEqual([]);
  });

  it('every status-flipping route emits a server.* diag event in its handler source', async () => {
    const STATUS_FLIPPING_ROUTES = new Map<string, string>([
      ['POST /api/v1/servers/:id/start', 'servers.ts'],
      ['POST /api/v1/servers/:id/stop', 'servers.ts'],
      ['POST /api/v1/servers/:id/install', 'server-install.ts'],
      ['DELETE /api/v1/servers/:id', 'servers.ts'],
      ['POST /api/v1/servers/archive/:id/restore', 'server-archive.ts'],
    ]);

    const routes = await routesPromise;
    const seen = new Set<string>();
    for (const r of routes) {
      const key = `${r.method} ${r.url}`;
      if (STATUS_FLIPPING_ROUTES.has(key)) seen.add(key);
    }
    for (const key of STATUS_FLIPPING_ROUTES.keys()) {
      expect(
        seen.has(key),
        `status-flipping route ${key} is not registered — STATUS_FLIPPING_ROUTES is stale`,
      ).toBe(true);
    }

    // Tolerate single/double quotes and arbitrary whitespace + newlines between
    // diag.emit( and the kind: 'server.<x>' literal. Matches both
    // `req.diag.emit({ ... kind: 'server.foo' ... })` and the
    // `app.diag.emit(...)` / `emitCtx.diag.emit(...)` variants used in
    // server-install.ts.
    const DIAG_EMIT_SERVER_RE = /diag\.emit\(\s*\{[\s\S]*?kind:\s*['"]server\.[a-z_.]+['"]/m;

    for (const [key, file] of STATUS_FLIPPING_ROUTES) {
      const source = routeModuleSource(file);
      if (!DIAG_EMIT_SERVER_RE.test(source)) {
        throw new Error(
          `route ${key} flips server.status but does not emit a server.* diag event in ${path.join(routesDir, file)}`,
        );
      }
    }
  });
});
