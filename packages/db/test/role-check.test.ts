import { randomBytes } from 'node:crypto';
import postgres from 'postgres';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { provisionAppRole } from '../src/app-role.js';
import { createDatabaseClient } from '../src/client.js';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

/**
 * A process connected as a superuser, or as the owner of `audit_log` /
 * `config_versions`, can disable their append-only triggers. The client says so
 * once per process and stays silent for the least-privilege application role.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const PASSWORD = `pw_${randomBytes(12).toString('hex')}`;

type Isolated = Awaited<ReturnType<typeof createIsolatedPackageTestDatabase>>;

let isolated: Isolated;
let admin: postgres.Sql;
const roles: string[] = [];

function urlAs(role: string): string {
  const url = new URL(isolated.url);
  url.username = role;
  url.password = PASSWORD;
  return url.toString();
}

async function freshCheck() {
  vi.resetModules();
  return (await import('../src/role-check.js')).warnIfPrivilegedRole;
}

async function warningsFor(role: string | null): Promise<string[]> {
  const warnIfPrivilegedRole = await freshCheck();
  const sql = postgres(role ? urlAs(role) : isolated.url, { max: 1, onnotice: () => undefined });
  const messages: string[] = [];
  try {
    await warnIfPrivilegedRole(sql, (message) => messages.push(message));
    await warnIfPrivilegedRole(sql, (message) => messages.push(message));
  } finally {
    await sql.end({ timeout: 5 });
  }
  return messages;
}

beforeEach(async () => {
  if (!DATABASE_URL) return;
  isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_role_check');
  admin = postgres(isolated.url, { max: 1, onnotice: () => undefined });
});

afterEach(async () => {
  if (!DATABASE_URL) return;
  await admin.end({ timeout: 5 });
  await isolated.drop();
  const cluster = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  for (const role of roles.splice(0)) await cluster.unsafe(`DROP ROLE IF EXISTS ${role}`);
  await cluster.end({ timeout: 5 });
});

describeIfDb('privileged database role warning', () => {
  it('warns once for a superuser', { timeout: 120_000 }, async () => {
    const messages = await warningsFor(null);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/database role "[^"]+" is a superuser/);
    expect(messages[0]).toContain('PANEL_DB_USER');
    expect(messages[0]).toContain('Least-privilege database role');
  });

  it('warns for a non-superuser that owns audit_log', { timeout: 120_000 }, async () => {
    const owner = `sq_owner_${randomBytes(4).toString('hex')}`;
    roles.push(owner);
    await admin.unsafe(`CREATE ROLE ${owner} LOGIN PASSWORD '${PASSWORD}'`);
    await admin.unsafe(`GRANT ALL ON SCHEMA public TO ${owner}`);
    await admin.unsafe(`ALTER TABLE audit_log OWNER TO ${owner}`);

    const messages = await warningsFor(owner);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain(
      `database role "${owner}" is the owner of audit_log/config_versions`,
    );
  });

  it('stays silent for the least-privilege application role', { timeout: 120_000 }, async () => {
    const appRole = `sq_app_${randomBytes(4).toString('hex')}`;
    roles.push(appRole);
    await provisionAppRole(admin, { role: appRole, password: PASSWORD });

    expect(await warningsFor(appRole)).toEqual([]);
  });

  it('never throws when the check cannot run', { timeout: 120_000 }, async () => {
    const warnIfPrivilegedRole = await freshCheck();
    const closed = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    await closed.end();
    const warn = vi.fn();

    await expect(warnIfPrivilegedRole(closed, warn)).resolves.toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it(
    'runs when the pooled client starts and reports through the warn option',
    { timeout: 120_000 },
    async () => {
      const warn = vi.fn();
      const db = createDatabaseClient(isolated.url, { warn });
      try {
        await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1), { timeout: 15_000 });
        expect(warn.mock.calls[0]?.[0]).toMatch(/is a superuser/);
      } finally {
        await db.$client.end({ timeout: 5 });
      }
    },
  );
});
