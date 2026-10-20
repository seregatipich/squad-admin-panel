/**
 * `docs/components/api/route-reference.md` is generated from the real route table, so it lists
 * every route with its access rule and audit policy and cannot go stale. This test fails when the
 * committed file differs from what the code registers; regenerate it with
 *
 *   UPDATE_ROUTE_REFERENCE=1 pnpm --filter @squad/api exec vitest run test/route-reference.test.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { collectRoutes, type RouteRecord } from './helpers/route-table.js';

const REFERENCE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../docs/components/api/route-reference.md',
);
const SWAGGER_PREFIX = '/api/docs';

/** Who may call the route, as the global auth hook reads `config`. */
function accessOf(config: Record<string, unknown>): string {
  if (config.public === true) return 'public';
  const parts: string[] = [];
  const permissions = config.permissions as readonly string[] | undefined;
  if (permissions?.length) parts.push(permissions.map((key) => `\`${key}\``).join(', '));
  const roleFlags = config.roleFlags as readonly string[] | undefined;
  if (roleFlags?.length) parts.push(`role flag ${roleFlags.map((f) => `\`${f}\``).join(', ')}`);
  const squadPermissions = config.squadPermissions as readonly string[] | undefined;
  if (squadPermissions?.length) {
    parts.push(`squad permission ${squadPermissions.map((key) => `\`${key}\``).join(', ')}`);
  }
  if (config.selfService === true) parts.push('self-service session');
  return parts.length > 0 ? parts.join('; ') : 'signed in';
}

/** What the audit hook records for the route. */
function auditOf(config: Record<string, unknown>): string {
  const audit = config.audit;
  if (audit === 'manual') return 'handler writes it';
  if (audit && typeof audit === 'object') {
    const { action, resource } = audit as { action: string; resource: string };
    return `\`${action}\` on \`${resource}\``;
  }
  return '—';
}

/** Escapes a table cell. */
const cell = (text: string): string => text.replaceAll('|', '\\|');

/**
 * Renders the reference: one section per route module, routes in registration order.
 *
 * @param routes - Result of `collectRoutes()`.
 * @returns The Markdown document, ending in a newline.
 */
function render(routes: RouteRecord[]): string {
  const byFile = new Map<string, RouteRecord[]>();
  for (const route of routes) {
    if (route.url.startsWith(SWAGGER_PREFIX) || route.method === 'HEAD') continue;
    byFile.set(route.file, [...(byFile.get(route.file) ?? []), route]);
  }
  const lines = [
    '# API route reference',
    '',
    'Generated from the registered routes by `apps/api/test/route-reference.test.ts`; do not edit',
    'by hand. Regenerate with',
    '`UPDATE_ROUTE_REFERENCE=1 pnpm --filter @squad/api exec vitest run test/route-reference.test.ts`.',
    'Routes registered by plugins (`/health`, `/ready`, `/metrics`, `/api/docs`) are not part of',
    '`registerRoutes()` and are described in [api.md](./api.md), which also has request and response',
    'shapes and the behaviour behind each route;',
    'permission keys are described in [rbac.md](../../architecture/rbac.md).',
    '',
    '*Access* is the rule of the global auth hook: `public` needs no session, a permission list needs',
    'every listed key, `signed in` needs any panel session. *Audit* is the `audit_log` row the',
    'audit hook writes after a mutating request.',
  ];
  for (const [file, rows] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
    lines.push(
      '',
      `## ${file.replace(/\.ts$/, '')}`,
      '',
      '| Method | Path | Access | Audit |',
      '|---|---|---|---|',
    );
    for (const route of rows) {
      lines.push(
        `| ${route.method} | \`${route.url}\` | ${cell(accessOf(route.config))} | ${cell(auditOf(route.config))} |`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

describe('route reference', () => {
  // Booting every route plugin takes ~18 s on a busy host, above Vitest's 10 s default.
  it('matches the registered routes', { timeout: 120_000 }, async () => {
    const generated = render(await collectRoutes());
    if (process.env.UPDATE_ROUTE_REFERENCE === '1') writeFileSync(REFERENCE, generated);

    expect(generated.split('\n').length).toBeGreaterThan(300);
    expect(readFileSync(REFERENCE, 'utf8')).toBe(generated);
  });
});
