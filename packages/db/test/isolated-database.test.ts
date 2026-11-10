import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import {
  clonePackageTestDatabase,
  createIsolatedPackageTestDatabase,
  type IsolatedPackageTestDatabase,
  MIGRATIONS_FOLDER,
  migrateThrough,
  type PackageTestDatabaseClone,
} from './helpers/isolated-database.js';

const BASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

function maintenanceUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = '/postgres';
  url.searchParams.delete('options');
  return url.toString();
}

async function existingDatabases(
  admin: ReturnType<typeof postgres>,
  names: string[],
): Promise<string[]> {
  const rows = await admin<{ datname: string }[]>`
    SELECT datname FROM pg_database WHERE datname = ANY(${names}) ORDER BY datname`;
  return rows.map(({ datname }) => datname);
}

describeIfDb('isolated package test database recovery', () => {
  it('removes a stale database and its clones and preserves a concurrently active one', async () => {
    if (!BASE_URL) throw new Error('test database was not configured');

    const namespace = 'recovery_regression';
    // Sweeping is about names and locks, not schema: stopping at the first migration saves
    // replaying the whole chain twice.
    const options = { throughMigration: '0000_init' };
    const staleName = `sqworker_${randomBytes(6).toString('hex')}_${namespace}`;
    const staleClone = `${staleName}__w1`;
    const admin = postgres(maintenanceUrl(BASE_URL), { max: 1, onnotice: () => undefined });
    const active = await createIsolatedPackageTestDatabase(BASE_URL, namespace, options);
    let replacement: IsolatedPackageTestDatabase | undefined;

    try {
      const activeClone = await clonePackageTestDatabase(active.url, 'w1');
      await admin.unsafe(`CREATE DATABASE "${staleName}"`);
      await admin.unsafe(`CREATE DATABASE "${staleClone}"`);
      replacement = await createIsolatedPackageTestDatabase(BASE_URL, namespace, options);

      const names = [active.name, activeClone.name, staleName, staleClone, replacement.name];
      expect(await existingDatabases(admin, names)).toEqual(
        [active.name, activeClone.name, replacement.name].sort(),
      );

      // Dropping a template takes the clones its worker slots left behind with it.
      await active.drop();
      expect(await existingDatabases(admin, names)).toEqual([replacement.name]);
    } finally {
      await replacement?.drop();
      await active.drop();
      for (const name of [staleClone, staleName]) {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
      }
      await admin.end();
    }
  }, 120_000);
});

describeIfDb('package test database clones', () => {
  // Slot labels no Vitest pool slot (`w<n>`) uses, so these clones of the run's own template never
  // touch a database another test file is using.
  const slot = (label: string) => `t${label}${randomBytes(4).toString('hex')}`;
  const created: PackageTestDatabaseClone[] = [];
  let templateUrl: string;
  let admin: ReturnType<typeof postgres>;

  async function clone(label: string): Promise<PackageTestDatabaseClone> {
    const result = await clonePackageTestDatabase(templateUrl, slot(label));
    created.push(result);
    return result;
  }

  beforeAll(() => {
    if (!BASE_URL) throw new Error('test database was not configured');
    const provided = inject('squadPackageTemplateUrl');
    if (!provided) throw new Error('db package template was not provided');
    templateUrl = provided;
    admin = postgres(maintenanceUrl(BASE_URL), { max: 1, onnotice: () => undefined });
  });

  afterAll(async () => {
    for (const { name } of created) {
      await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
    await admin?.end();
  });

  it('copies the migrated schema and seed rows under a slot-scoped name', async () => {
    const copy = await clone('a');
    const template = new URL(templateUrl).pathname.slice(1);
    expect(copy.name).toMatch(new RegExp(`^${template}__ta[0-9a-f]{8}$`));
    expect(new URL(copy.url).pathname).toBe(`/${copy.name}`);

    const sql = postgres(copy.url, { max: 1, onnotice: () => undefined });
    try {
      const [migrations] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`;
      const [systemRoles] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM roles WHERE is_system_role`;
      expect(migrations?.count).toBeGreaterThan(100);
      expect(systemRoles?.count).toBeGreaterThan(0);
    } finally {
      await sql.end();
    }
  });

  it('reuses a slot clone and keeps concurrently used slots apart', async () => {
    const label = slot('b');
    const first = await clonePackageTestDatabase(templateUrl, label);
    created.push(first);
    const writer = postgres(first.url, { max: 1, onnotice: () => undefined });
    try {
      await writer`CREATE TABLE slot_marker (id int)`;
      await writer`INSERT INTO slot_marker VALUES (2)`;
    } finally {
      await writer.end();
    }

    const again = await clonePackageTestDatabase(templateUrl, label);
    const other = await clone('c');
    expect(again).toEqual(first);

    const reader = postgres(again.url, { max: 1, onnotice: () => undefined });
    const neighbour = postgres(other.url, { max: 1, onnotice: () => undefined });
    try {
      expect(await reader`SELECT id FROM slot_marker`).toEqual([{ id: 2 }]);
      const [row] = await neighbour<{ exists: boolean }[]>`
        SELECT to_regclass('slot_marker') IS NOT NULL AS exists`;
      expect(row?.exists).toBe(false);
    } finally {
      await reader.end();
      await neighbour.end();
    }
  });

  it('creates clones of one template concurrently', async () => {
    const clones = await Promise.all(['d', 'e', 'f'].map((label) => clone(label)));
    expect(
      await existingDatabases(
        admin,
        clones.map(({ name }) => name),
      ),
    ).toHaveLength(3);
  });

  it('rejects a template that is not an isolated package database', async () => {
    const url = new URL(templateUrl);
    url.pathname = '/admin';
    await expect(clonePackageTestDatabase(url.toString(), 'w1')).rejects.toThrow(
      'admin is not an isolated package test database',
    );
  });

  it('rejects a slot that could collide with another namespace', async () => {
    await expect(clonePackageTestDatabase(templateUrl, 'w_1')).rejects.toThrow(
      'clone slot must be lowercase alphanumeric',
    );
  });

  it('rejects a clone name beyond the PostgreSQL identifier limit', async () => {
    await expect(clonePackageTestDatabase(templateUrl, 'w'.repeat(40))).rejects.toThrow(
      'package test database clone name exceeds PostgreSQL limits',
    );
  });
});

describeIfDb('throughMigration checkpoints', () => {
  /** Columns, constraints and indexes of the `public` schema, in a stable order. */
  async function schemaShape(url: string): Promise<string[]> {
    const sql = postgres(url, { max: 1, onnotice: () => undefined });
    try {
      const rows = await sql<{ line: string }[]>`
        SELECT format('column %s.%s %s %s %s', table_name, column_name, data_type, is_nullable,
                      column_default) AS line
        FROM information_schema.columns WHERE table_schema = 'public'
        UNION ALL
        SELECT format('constraint %s %s', conrelid::regclass, pg_get_constraintdef(oid))
        FROM pg_constraint WHERE connamespace = 'public'::regnamespace
        UNION ALL
        SELECT format('index %s', indexdef) FROM pg_indexes WHERE schemaname = 'public'
        ORDER BY line`;
      return rows.map(({ line }) => line);
    } finally {
      await sql.end();
    }
  }

  async function appliedMigrations(url: string): Promise<string[]> {
    const sql = postgres(url, { max: 1, onnotice: () => undefined });
    try {
      const rows = await sql<{ created_at: string }[]>`
        SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY created_at`;
      return rows.map((row) => String(row.created_at));
    } finally {
      await sql.end();
    }
  }

  it('builds the same schema as the plain chain and reuses its checkpoints', async () => {
    if (!BASE_URL) throw new Error('test database was not configured');
    const journal = JSON.parse(
      await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: Array<{ tag: string; when: number }> };
    // Past two checkpoints (journal indexes 15 and 31) and between them and the next one.
    const target = journal.entries[40];
    if (!target) throw new Error('the journal is shorter than the test assumes');
    const admin = postgres(maintenanceUrl(BASE_URL), { max: 1, onnotice: () => undefined });
    const checkpointOids = async () =>
      admin<{ datname: string; oid: number }[]>`
        SELECT datname, oid FROM pg_database
        WHERE datname ~ '^sqsnap_[0-9]{8}_00(15|31)_[0-9a-f]{12}$' ORDER BY datname`;
    const plain = await createIsolatedPackageTestDatabase(BASE_URL, 'checkpoint_plain', {
      throughMigration: '0000_init',
    });
    let first: IsolatedPackageTestDatabase | undefined;
    let second: IsolatedPackageTestDatabase | undefined;
    try {
      const plainSql = postgres(plain.url, { max: 1, onnotice: () => undefined });
      try {
        await migrateThrough(plainSql, target.tag);
      } finally {
        await plainSql.end();
      }
      first = await createIsolatedPackageTestDatabase(BASE_URL, 'checkpoint_first', {
        throughMigration: target.tag,
      });
      const checkpoints = await checkpointOids();
      second = await createIsolatedPackageTestDatabase(BASE_URL, 'checkpoint_second', {
        throughMigration: target.tag,
      });

      expect(checkpoints.map(({ datname }) => datname.slice(16, 21))).toEqual(['0015_', '0031_']);
      expect(await checkpointOids()).toEqual(checkpoints);
      const expected = journal.entries.slice(0, 41).map((entry) => String(entry.when));
      expect(await appliedMigrations(first.url)).toEqual(expected);
      expect(await appliedMigrations(second.url)).toEqual(expected);
      const shape = await schemaShape(plain.url);
      expect(shape.length).toBeGreaterThan(100);
      expect(await schemaShape(first.url)).toEqual(shape);
      expect(await schemaShape(second.url)).toEqual(shape);
    } finally {
      await second?.drop();
      await first?.drop();
      await plain.drop();
      await admin.end();
    }
  }, 120_000);
});
