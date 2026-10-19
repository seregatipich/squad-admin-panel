import { readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const MIGRATION_SQL = path.resolve(__dirname, '../drizzle/0160_explicit_role_permissions.sql');

/** The statements of 0160 that follow the column: Drizzle's breakpoint splits them. */
const [ADD_COLUMN, RESEED] = readFileSync(MIGRATION_SQL, 'utf-8')
  .split('--> statement-breakpoint')
  .map((statement) => statement.trim());

describeIfDb('migration 0160 explicit_role_permissions (#205)', () => {
  it('turns the seeded Intern into a read-only trainee and leaves customised roles alone', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    if (!ADD_COLUMN || !RESEED) throw new Error('0160 should hold the column and the re-seed');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_explicit_perms', {
      throughMigration: '0159_drop_removed_features',
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    const intern = async () => {
      const [row] = await sql<{ id: string; explicit: boolean; panel: boolean }[]>`
        SELECT id, explicit_permissions AS explicit, panel_access AS panel
        FROM roles WHERE name = 'Intern'`;
      if (!row) throw new Error('Intern was not seeded');
      const keys = await sql<{ permission_key: string }[]>`
        SELECT permission_key FROM role_permissions WHERE role_id = ${row.id}
        ORDER BY permission_key`;
      return { explicit: row.explicit, panel: row.panel, keys: keys.map((k) => k.permission_key) };
    };
    const resetToSeed = async () => {
      await sql`UPDATE roles SET explicit_permissions = false, panel_access = false
        WHERE name = 'Intern'`;
      await sql`DELETE FROM role_permissions
        WHERE role_id = (SELECT id FROM roles WHERE name = 'Intern')`;
    };
    try {
      // The column default leaves every other seeded role in derived mode.
      await sql.unsafe(ADD_COLUMN);
      const others = await sql<{ name: string; explicit_permissions: boolean }[]>`
        SELECT name, explicit_permissions FROM roles WHERE name <> 'Intern'`;
      expect(others.length).toBeGreaterThan(0);
      expect(others.every((role) => role.explicit_permissions === false)).toBe(true);

      // An Intern still in its 0015 state becomes the trainee, and a second run changes nothing.
      expect(await intern()).toEqual({ explicit: false, panel: false, keys: [] });
      await sql.unsafe(RESEED);
      const trainee = {
        explicit: true,
        panel: true,
        keys: ['events:view', 'player:view', 'server:view'],
      };
      expect(await intern()).toEqual(trainee);
      await sql.unsafe(RESEED);
      expect(await intern()).toEqual(trainee);

      // An Intern an Owner already gave panel access is customised: untouched.
      await resetToSeed();
      await sql`UPDATE roles SET panel_access = true WHERE name = 'Intern'`;
      await sql.unsafe(RESEED);
      expect(await intern()).toEqual({ explicit: false, panel: true, keys: [] });

      // So is one that already holds explicit rows.
      await resetToSeed();
      await sql`INSERT INTO role_permissions (role_id, permission_key)
        SELECT id, 'trigger:edit' FROM roles WHERE name = 'Intern'`;
      await sql.unsafe(RESEED);
      expect(await intern()).toEqual({ explicit: false, panel: false, keys: ['trigger:edit'] });

      // A role renamed away from Intern is not picked up.
      await resetToSeed();
      await sql`UPDATE roles SET name = 'Trainee' WHERE name = 'Intern'`;
      await sql.unsafe(RESEED);
      const [renamed] = await sql<{ explicit_permissions: boolean; panel_access: boolean }[]>`
        SELECT explicit_permissions, panel_access FROM roles WHERE name = 'Trainee'`;
      expect(renamed).toEqual({ explicit_permissions: false, panel_access: false });
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
