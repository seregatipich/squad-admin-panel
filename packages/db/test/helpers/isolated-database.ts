import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

const ADVISORY_LOCK_NAMESPACE = 0x5351_0000;
/** Joins a package database name to a clone's slot label. */
const CLONE_SEPARATOR = '__';
const CLONE_SLOT_RE = /^[a-z0-9]+$/;
const PACKAGE_DATABASE_NAME_RE = /^sqworker_[0-9a-f]{12}_[a-z0-9]+(?:_[a-z0-9]+)*$/;
// SQLSTATE 42P04: the slot's clone already exists, created by an earlier file that ran in the same
// Vitest worker slot.
const DUPLICATE_DATABASE = '42P04';
// SQLSTATE 55006: another session is connected to the template.
const OBJECT_IN_USE = '55006';
const CLONE_ATTEMPTS = 3;
/** The package's real migration folder, as applied in production. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle/', import.meta.url));

type SqlClient = ReturnType<typeof postgres>;

/** A per-worker copy of a package database, dropped together with its template. */
export interface PackageTestDatabaseClone {
  /** `<template name>__<slot>`, recognized by the template's own sweeps. */
  name: string;
  /** Connection URL targeting the clone. */
  url: string;
}

/** A migrated database owned exclusively by one package test run. */
export interface IsolatedPackageTestDatabase {
  /** Strict ephemeral database name recognized by the API stale-resource sweeper. */
  name: string;
  /** Connection URL targeting the isolated database. */
  url: string;
  /** Drops the database and its clones, then releases its crash-recovery advisory lock. */
  drop(): Promise<void>;
}

function databaseUrl(baseUrl: string, databaseName: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${databaseName}`;
  url.searchParams.delete('options');
  return url.toString();
}

function signedInt32(value: number): number {
  return value > 0x7fff_ffff ? value - 0x1_0000_0000 : value;
}

function advisoryLockKeys(runId: string): readonly [number, number] {
  const high = Number.parseInt(runId.slice(0, 4), 16);
  const low = Number.parseInt(runId.slice(4), 16);
  return [ADVISORY_LOCK_NAMESPACE + high, signedInt32(low)];
}

async function releaseLock(sql: SqlClient, keys: readonly [number, number]): Promise<void> {
  const [row] = await sql<{ released: boolean }[]>`
    SELECT pg_advisory_unlock(${keys[0]}, ${keys[1]}) AS released`;
  if (!row?.released) throw new Error('isolated package test database lock was lost');
}

/** Removes a crashed run's template and clones. */
async function sweepStalePackageDatabases(sql: SqlClient, namespace: string): Promise<void> {
  const pattern = `^sqworker_([0-9a-f]{12})_${namespace}(?:${CLONE_SEPARATOR}[a-z0-9]+)?$`;
  const rows = await sql<{ datname: string; run_id: string }[]>`
    SELECT datname, substring(datname FROM ${pattern}) AS run_id
    FROM pg_database
    WHERE datname ~ ${pattern}`;

  for (const { datname, run_id: runId } of rows) {
    const keys = advisoryLockKeys(runId);
    const [lock] = await sql<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_lock(${keys[0]}, ${keys[1]}) AS acquired`;
    if (!lock?.acquired) continue;

    try {
      await sql.unsafe(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    } finally {
      await releaseLock(sql, keys);
    }
  }
}

/**
 * Copies the migration folder into a temporary directory whose journal stops at `lastTag`, so a
 * test can build the schema a production database had before a later migration and then apply the
 * real folder on top of it.
 *
 * @param lastTag - Journal tag of the last migration to keep, e.g. `0114_chat_source_rcon`.
 * @returns The truncated folder and a cleanup that removes it.
 * @throws If `lastTag` is not in the journal.
 */
async function truncatedMigrationsFolder(
  lastTag: string,
): Promise<{ folder: string; cleanup: () => Promise<void> }> {
  const journal = JSON.parse(
    await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ tag: string }> };
  const lastIndex = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (lastIndex === -1) throw new Error(`migration ${lastTag} is not in the journal`);
  journal.entries = journal.entries.slice(0, lastIndex + 1);

  // The migrator reads only the journal and the kept `.sql` files; the drizzle-kit snapshots in
  // `meta/` (14 MB) cost seconds to copy on a loaded host, so the SQL is linked, not copied.
  const folder = await mkdtemp(join(tmpdir(), 'squad-db-migrations-'));
  try {
    await mkdir(join(folder, 'meta'));
    await writeFile(join(folder, 'meta', '_journal.json'), JSON.stringify(journal));
    for (const { tag } of journal.entries) {
      await symlink(join(MIGRATIONS_FOLDER, `${tag}.sql`), join(folder, `${tag}.sql`));
    }
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  return { folder, cleanup: () => rm(folder, { recursive: true, force: true }) };
}

/** Applies the migrations through `lastTag` (every migration when it is null) to the database at `url`. */
async function migrateDatabase(url: string, lastTag: string | null): Promise<void> {
  // Loaded here, not at module scope: every test file's setup imports this module for
  // clonePackageTestDatabase(), and drizzle's migrator alone costs it about 0.3 s per file.
  const [{ drizzle }, { migrate }] = await Promise.all([
    import('drizzle-orm/postgres-js'),
    import('drizzle-orm/postgres-js/migrator'),
  ]);
  const migrationSql = postgres(url, { max: 1, onnotice: () => undefined });
  const truncated = lastTag ? await truncatedMigrationsFolder(lastTag) : null;
  try {
    await migrate(drizzle(migrationSql), {
      migrationsFolder: truncated?.folder ?? MIGRATIONS_FOLDER,
    });
  } finally {
    await migrationSql.end().catch(() => undefined);
    await truncated?.cleanup();
  }
}

/**
 * Every this many migrations the chain keeps a migrated copy (a checkpoint), so a database built
 * `throughMigration` clones the newest checkpoint before it and applies at most this many
 * migrations instead of the whole chain.
 */
const CHECKPOINT_EVERY = 16;
const CHECKPOINT_PREFIX = 'sqsnap_';
/**
 * Held while checkpoints are built, so two workers never build the same one. Below every per-run
 * key (`advisoryLockKeys`).
 */
const CHECKPOINT_LOCK = [ADVISORY_LOCK_NAMESPACE - 1, 0] as const;

interface MigrationChain {
  tags: string[];
  /** Per journal index, a hash of every migration up to and including it. */
  prefixHashes: string[];
}

let migrationChain: Promise<MigrationChain> | undefined;

/** Hashes each prefix of the migration chain, so a checkpoint is reused only for the migrations it holds. */
function loadMigrationChain(): Promise<MigrationChain> {
  migrationChain ??= (async () => {
    const journal = JSON.parse(
      await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: Array<{ tag: string }> };
    const tags = journal.entries.map((entry) => entry.tag);
    const hash = createHash('sha256');
    const prefixHashes: string[] = [];
    for (const tag of tags) {
      hash.update(`${tag}\0${await readFile(join(MIGRATIONS_FOLDER, `${tag}.sql`), 'utf8')}\0`);
      prefixHashes.push(hash.copy().digest('hex').slice(0, 12));
    }
    return { tags, prefixHashes };
  })();
  return migrationChain;
}

async function existingCheckpoints(admin: SqlClient): Promise<string[]> {
  const rows = await admin<{ datname: string }[]>`
    SELECT datname FROM pg_database WHERE starts_with(datname, ${CHECKPOINT_PREFIX})`;
  return rows.map(({ datname }) => datname);
}

/**
 * Creates `name` migrated through `lastTag`: a copy of the newest checkpoint at or before it
 * (building the missing checkpoints first), with the remaining migrations applied. Only a build
 * takes the lock; a finished checkpoint has no connections, so cloning it needs none.
 *
 * Migrations create date partitions around `now()`, so a checkpoint is named
 * `sqsnap_<UTC day>_<index>_<prefix hash>` and serves only the day it was built on; a build drops
 * the checkpoints of earlier days.
 */
async function createThroughMigration(
  admin: SqlClient,
  baseUrl: string,
  name: string,
  lastTag: string,
): Promise<void> {
  const chain = await loadMigrationChain();
  const lastIndex = chain.tags.indexOf(lastTag);
  if (lastIndex === -1) throw new Error(`migration ${lastTag} is not in the journal`);
  const [today] = await admin<{ day: string }[]>`
    SELECT to_char(timezone('UTC', now()), 'YYYYMMDD') AS day`;
  if (!today) throw new Error('the server did not return the current day');
  const { day } = today;
  const checkpoints: Array<{ name: string; tag: string }> = [];
  for (let index = CHECKPOINT_EVERY - 1; index <= lastIndex; index += CHECKPOINT_EVERY) {
    const number = String(index).padStart(4, '0');
    checkpoints.push({
      name: `${CHECKPOINT_PREFIX}${day}_${number}_${chain.prefixHashes[index]}`,
      tag: chain.tags[index] as string,
    });
  }

  const present = new Set(await existingCheckpoints(admin));
  if (checkpoints.some((checkpoint) => !present.has(checkpoint.name))) {
    await admin`SELECT pg_advisory_lock(${CHECKPOINT_LOCK[0]}, ${CHECKPOINT_LOCK[1]})`;
    try {
      const all = await existingCheckpoints(admin);
      for (const stale of all.filter(
        (datname) => datname.slice(CHECKPOINT_PREFIX.length, CHECKPOINT_PREFIX.length + 8) < day,
      )) {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${stale}" WITH (FORCE)`);
      }
      const built = new Set(all);
      let source: string | null = null;
      for (const checkpoint of checkpoints) {
        if (!built.has(checkpoint.name)) {
          // Built under another name and renamed when complete, so a crashed build is never cloned.
          const build = `${checkpoint.name}_b`;
          await admin.unsafe(`DROP DATABASE IF EXISTS "${build}" WITH (FORCE)`);
          await createDatabase(admin, build, source);
          await migrateDatabase(databaseUrl(baseUrl, build), checkpoint.tag);
          await admin.unsafe(`ALTER DATABASE "${build}" RENAME TO "${checkpoint.name}"`);
        }
        source = checkpoint.name;
      }
    } finally {
      await admin`SELECT pg_advisory_unlock(${CHECKPOINT_LOCK[0]}, ${CHECKPOINT_LOCK[1]})`;
    }
  }
  await createDatabase(admin, name, checkpoints.at(-1)?.name ?? null);
  await migrateDatabase(databaseUrl(baseUrl, name), lastTag);
}

/** `CREATE DATABASE`, as a copy of `template` when one is given, retried while it is in use. */
async function createDatabase(
  admin: SqlClient,
  name: string,
  template: string | null,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await admin.unsafe(`CREATE DATABASE "${name}"${template ? ` TEMPLATE "${template}"` : ''}`);
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== OBJECT_IN_USE || attempt >= CLONE_ATTEMPTS) {
        throw error;
      }
    }
  }
}

/**
 * Applies the real migrations up to and including `lastTag` to a database built with
 * `throughMigration`, so an upgrade test checks its migration at its own point in the chain. A
 * later migration may drop what the test asserts on (#254 drops the economy that 0115, 0117,
 * 0159 and 0163 touch); the test of each later migration covers the chain past that point.
 *
 * @param sql - Connection to the database under test.
 * @param lastTag - Journal tag of the last migration to apply, e.g. `0159_drop_removed_features`.
 * @throws If `lastTag` is not in the journal, or a migration fails.
 */
export async function migrateThrough(sql: SqlClient, lastTag: string): Promise<void> {
  const [{ drizzle }, { migrate }] = await Promise.all([
    import('drizzle-orm/postgres-js'),
    import('drizzle-orm/postgres-js/migrator'),
  ]);
  const truncated = await truncatedMigrationsFolder(lastTag);
  try {
    await migrate(drizzle(sql), { migrationsFolder: truncated.folder });
  } finally {
    await truncated.cleanup();
  }
}

/**
 * Creates and migrates a database isolated from every other Turbo package.
 *
 * @param baseUrl - Any URL on the target PostgreSQL server.
 * @param namespace - Lowercase snake_case suffix naming the owning test.
 * @param options.throughMigration - Journal tag to stop at instead of applying
 *   every migration, for upgrade tests.
 * @returns The database and a `drop()` that removes it and its clones.
 */
export async function createIsolatedPackageTestDatabase(
  baseUrl: string,
  namespace: string,
  options: { throughMigration?: string } = {},
): Promise<IsolatedPackageTestDatabase> {
  if (!/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(namespace)) {
    throw new Error('package test database namespace must be lowercase alphanumeric snake_case');
  }

  const runId = randomBytes(6).toString('hex');
  const name = `sqworker_${runId}_${namespace}`;
  if (name.length > 63) throw new Error('package test database name exceeds PostgreSQL limits');

  const maintenanceUrl = databaseUrl(baseUrl, 'postgres');
  const keys = advisoryLockKeys(runId);
  const admin = postgres(maintenanceUrl, {
    idle_timeout: 0,
    max: 1,
    max_lifetime: 0,
    onnotice: () => undefined,
  });
  let lockAcquired = false;

  try {
    const [lock] = await admin<{ acquired: boolean }[]>`
      SELECT pg_try_advisory_lock(${keys[0]}, ${keys[1]}) AS acquired`;
    if (!lock?.acquired) throw new Error(`package test database namespace ${runId} is active`);
    lockAcquired = true;
    await sweepStalePackageDatabases(admin, namespace);
    const url = databaseUrl(baseUrl, name);
    if (options.throughMigration) {
      await createThroughMigration(admin, baseUrl, name, options.throughMigration);
    } else {
      await admin.unsafe(`CREATE DATABASE "${name}"`);
      await migrateDatabase(url, null);
    }

    let dropped = false;
    return {
      name,
      url,
      async drop() {
        if (dropped) return;
        dropped = true;
        const errors: unknown[] = [];
        try {
          const clones = await admin<{ datname: string }[]>`
            SELECT datname FROM pg_database
            WHERE datname ~ ${`^${name}${CLONE_SEPARATOR}[a-z0-9]+$`}`;
          for (const { datname } of clones) {
            await admin.unsafe(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
          }
          await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
        } catch (error) {
          errors.push(error);
        }
        try {
          await releaseLock(admin, keys);
          lockAcquired = false;
        } catch (error) {
          errors.push(error);
        }
        await admin.end().catch((error) => errors.push(error));
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) {
          throw new AggregateError(errors, `failed to drop isolated package database ${name}`);
        }
      },
    };
  } catch (error) {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
    if (lockAcquired) await releaseLock(admin, keys).catch(() => undefined);
    await admin.end().catch(() => undefined);
    throw error;
  }
}

/**
 * Gives one Vitest worker slot its own copy of a migrated package database.
 *
 * @param templateUrl - URL of a database created by
 *   {@link createIsolatedPackageTestDatabase}.
 * @param slot - Lowercase alphanumeric label unique among the template's
 *   concurrently used clones, e.g. `w3` for Vitest pool slot 3.
 * @returns The slot's clone, created on first use and reused afterwards.
 * @throws If the template name or slot is malformed, the clone name exceeds
 *   PostgreSQL's 63-byte limit, or the template stays in use by another session.
 */
export async function clonePackageTestDatabase(
  templateUrl: string,
  slot: string,
): Promise<PackageTestDatabaseClone> {
  const template = decodeURIComponent(new URL(templateUrl).pathname.slice(1));
  if (!PACKAGE_DATABASE_NAME_RE.test(template)) {
    throw new Error(`${template} is not an isolated package test database`);
  }
  if (!CLONE_SLOT_RE.test(slot)) throw new Error('clone slot must be lowercase alphanumeric');
  const name = `${template}${CLONE_SEPARATOR}${slot}`;
  if (name.length > 63) {
    throw new Error('package test database clone name exceeds PostgreSQL limits');
  }

  const admin = postgres(databaseUrl(templateUrl, 'postgres'), {
    max: 1,
    onnotice: () => undefined,
  });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await admin.unsafe(`CREATE DATABASE "${name}" TEMPLATE "${template}"`);
        break;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === DUPLICATE_DATABASE) break;
        if (code !== OBJECT_IN_USE || attempt >= CLONE_ATTEMPTS) throw error;
      }
    }
  } finally {
    await admin.end();
  }
  return { name, url: databaseUrl(templateUrl, name) };
}
