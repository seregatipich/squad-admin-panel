import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BRIDGE_METHOD_POLICY, BRIDGE_METHODS } from '../src/bridge-methods.js';

/**
 * Which consumer may call which bridge method is written twice: as the `roles` of
 * `BRIDGE_METHOD_POLICY` here and as `methodRoles` in the Go bridge, which enforces it per socket.
 * These tests read the Go table from its source and fail when the two grant different roles.
 */
const ROLES_GO = 'apps/bridge/internal/handlers/roles.go';

/**
 * The repository root: the nearest ancestor holding the Go bridge. Searched rather than fixed,
 * because Stryker runs this file from a sandbox copy nested deeper inside the package.
 */
function repositoryRoot(): string {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(directory, ROLES_GO))) {
    const parent = path.dirname(directory);
    if (parent === directory) throw new Error(`${ROLES_GO} not found above this test`);
    directory = parent;
  }
  return directory;
}

const rolesSource = readFileSync(path.join(repositoryRoot(), ROLES_GO), 'utf8');

/** `methodRoles` as method -> sorted roles, parsed from `"method": {"role", ...},` lines. */
function goMethodRoles(): Record<string, string[]> {
  const block = /var methodRoles = map\[string\]\[\]Role\{\n([\s\S]*?)\n\}/.exec(rolesSource)?.[1];
  if (!block) throw new Error('methodRoles not found in roles.go');
  const table: Record<string, string[]> = {};
  for (const line of block.split('\n')) {
    const entry = /^\s*"([a-z_]+)":\s*\{([^}]*)\},$/.exec(line);
    if (!entry?.[1]) throw new Error(`unexpected line in methodRoles: ${line}`);
    table[entry[1]] = [...(entry[2] ?? '').matchAll(/"([a-z-]+)"/g)].map((m) => m[1] ?? '').sort();
  }
  return table;
}

/** The Go `roles` list, parsed from `var roles = []Role{RoleAPI, "log-ingest", ...}`. */
function goRoles(): string[] {
  const list = /var roles = \[\]Role\{([^}]*)\}/.exec(rolesSource)?.[1];
  if (!list) throw new Error('roles not found in roles.go');
  const api = /const RoleAPI Role = "([a-z-]+)"/.exec(rolesSource)?.[1];
  return list
    .split(',')
    .map((item) => item.trim())
    .map((item) => (item === 'RoleAPI' ? (api ?? '') : item.replaceAll('"', '')))
    .sort();
}

describe('bridge roles: TypeScript against Go', () => {
  it('gives every method in BRIDGE_METHOD_POLICY at least one role, each listed once', () => {
    for (const method of BRIDGE_METHODS) {
      const { roles } = BRIDGE_METHOD_POLICY[method];
      expect(roles.length, method).toBeGreaterThan(0);
      expect(new Set(roles).size, method).toBe(roles.length);
    }
  });

  it('grants exactly the roles the Go role table grants, method by method', () => {
    const typescript = Object.fromEntries(
      BRIDGE_METHODS.map((method) => [method, [...BRIDGE_METHOD_POLICY[method].roles].sort()]),
    );
    expect(goMethodRoles()).toEqual(typescript);
  });

  it('knows the same roles as the bridge', () => {
    const used = [...new Set(BRIDGE_METHODS.flatMap((m) => BRIDGE_METHOD_POLICY[m].roles))].sort();
    expect(goRoles()).toEqual(['api', 'config-sync', 'log-ingest', 'metrics-sampler', 'scheduler']);
    expect(used).toEqual(goRoles());
  });

  // Adding `roles` rewrote this entry over several lines; its client policy must not change.
  it('keeps panel_disk_usage unretried, unary and with a definite outcome', () => {
    const { retry, outcomeUnknown, streaming, timeoutMs } = BRIDGE_METHOD_POLICY.panel_disk_usage;
    expect({ retry, outcomeUnknown, streaming, timeoutMs }).toEqual({
      retry: false,
      outcomeUnknown: false,
      streaming: false,
      timeoutMs: 30_000,
    });
  });

  it('keeps host_agent_restart and backup_restore on the api socket only', () => {
    expect(BRIDGE_METHOD_POLICY.host_agent_restart.roles).toEqual(['api']);
    expect(BRIDGE_METHOD_POLICY.backup_restore.roles).toEqual(['api']);
  });
});
