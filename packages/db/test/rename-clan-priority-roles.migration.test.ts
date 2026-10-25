import { isAdminsCfgSafeRoleName } from '@squad/shared-config/admins-config';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;
const PREVIOUS_MIGRATION = '0165_drop_rotation_index';
const MIGRATION = '0166_rename_clan_priority_roles';

/**
 * Every character `String.prototype.trim()` strips (ECMAScript WhiteSpace and LineTerminator), so
 * the migration must trim the same set as `isAdminsCfgSafeRoleName`.
 */
const JS_TRIM_WHITESPACE = [
  '\t',
  '\n',
  '\v',
  '\f',
  '\r',
  ' ',
  '\u00a0',
  '\u1680',
  ...Array.from({ length: 11 }, (_, offset) => String.fromCharCode(0x2000 + offset)),
  '\u2028',
  '\u2029',
  '\u202f',
  '\u205f',
  '\u3000',
  '\ufeff',
];

/**
 * Migration 0166 (#258): a role named like the reserved Admins.cfg group `ClanPriority` is renamed
 * (unique, safe) and queues one sync per panel-hosted server; no other role is touched.
 */
describeIfDb('migration 0166 rename_clan_priority_roles', () => {
  it('renames every reserved-name role to a unique safe name and queues one sync per live container server', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_rename_cp_roles', {
      throughMigration: PREVIOUS_MIGRATION,
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      const insertRole = async (name: string, createdAt: string): Promise<string> => {
        const [row] = await sql<{ id: string }[]>`
          INSERT INTO roles (id, name, created_at)
          VALUES (gen_random_uuid(), ${name}, ${createdAt}::timestamptz) RETURNING id`;
        if (!row) throw new Error('role insert returned no row');
        return row.id;
      };
      const exact = await insertRole('ClanPriority', '2026-01-01T00:00:00Z');
      const lower = await insertRole('clanpriority', '2026-01-02T00:00:00Z');
      const padded = await insertRole('  CLANPRIORITY ', '2026-01-03T00:00:00Z');
      await insertRole('ClanPriority (role)', '2026-01-04T00:00:00Z');
      const lookalike = await insertRole('ClanPriority 2', '2026-01-05T00:00:00Z');
      const unrelated = await insertRole('Custom QA role', '2026-01-06T00:00:00Z');
      const unicodePadded = new Map<string, string>();
      for (const [index, space] of JS_TRIM_WHITESPACE.entries()) {
        const name = `${space}ClanPriority${space}`;
        unicodePadded.set(
          name,
          await insertRole(name, `2026-02-01T00:${String(index).padStart(2, '0')}:00Z`),
        );
      }

      const insertServer = async (slug: string, runtime: string, deleted: boolean) => {
        const [row] = await sql<{ id: string }[]>`
          INSERT INTO servers (id, display_name, slug, runtime, deleted_at)
          VALUES (gen_random_uuid(), ${slug}, ${slug}, ${runtime}, ${deleted ? sql`now()` : null})
          RETURNING id`;
        if (!row) throw new Error('server insert returned no row');
        return row.id;
      };
      const live = await insertServer('cp-live', 'container', false);
      await insertServer('cp-external', 'external', false);
      await insertServer('cp-deleted', 'container', true);

      await migrateThrough(sql, MIGRATION);

      const names = await sql<{ id: string; name: string }[]>`SELECT id, name FROM roles`;
      const nameOf = (id: string) => names.find((row) => row.id === id)?.name;
      expect(nameOf(exact)).toBe('ClanPriority (role 2)');
      expect(nameOf(lower)).toBe('ClanPriority (role 3)');
      expect(nameOf(padded)).toBe('ClanPriority (role 4)');
      expect(nameOf(lookalike)).toBe('ClanPriority 2');
      expect(nameOf(unrelated)).toBe('Custom QA role');
      expect(new Set(names.map((row) => row.name)).size).toBe(names.length);
      for (const [name, id] of unicodePadded) {
        expect(nameOf(id), JSON.stringify(name)).toMatch(/^ClanPriority \(role \d+\)$/);
      }
      for (const id of [exact, lower, padded, ...unicodePadded.values()]) {
        const renamed = nameOf(id) ?? '';
        expect(renamed.length).toBeLessThanOrEqual(64);
        expect(isAdminsCfgSafeRoleName(renamed)).toBe(true);
      }

      const outbox = await sql<{ server_id: string; payload: Record<string, unknown> }[]>`
        SELECT server_id, payload FROM admins_cfg_sync_outbox`;
      expect(outbox).toHaveLength(1);
      expect(outbox[0]?.server_id).toBe(live);
      expect(outbox[0]?.payload).toMatchObject({
        reason: 'role.reserved_name_renamed',
        actor_player_id: null,
      });
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  });

  it('changes nothing and queues no sync when no role uses the reserved name', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_keep_cp_roles', {
      throughMigration: PREVIOUS_MIGRATION,
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await sql`INSERT INTO roles (id, name) VALUES (gen_random_uuid(), 'ClanPriority 2')`;
      await sql`
        INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'cp-keep', 'cp-keep')`;
      const before = await sql`SELECT id, name FROM roles ORDER BY name`;

      await migrateThrough(sql, MIGRATION);

      expect(await sql`SELECT id, name FROM roles ORDER BY name`).toEqual(before);
      expect(await sql`SELECT 1 FROM admins_cfg_sync_outbox`).toHaveLength(0);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  });
});
