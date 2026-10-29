import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { MIGRATION_ADVISORY_LOCK_KEY, withMigrationLock } from '../src/migration-lock.js';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const JOURNAL = fileURLToPath(new URL('../drizzle/meta/_journal.json', import.meta.url));
const JOURNAL_LENGTH = (JSON.parse(readFileSync(JOURNAL, 'utf8')) as { entries: unknown[] }).entries
  .length;
const LOCK_KEY = MIGRATION_ADVISORY_LOCK_KEY.toString();

interface MigratorRun {
  process: ChildProcess;
  output(): string;
  exit: Promise<number | null>;
}

function startMigrator(databaseUrl: string): MigratorRun {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/migrate.ts'], {
    cwd: PACKAGE_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  const exit = new Promise<number | null>((resolve) => child.on('close', resolve));
  return { process: child, output: () => output, exit };
}

async function until(condition: () => boolean | Promise<boolean>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function appliedMigrations(sql: postgres.Sql): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
  return row?.n ?? 0;
}

describeIfDb('migrator mutual exclusion', () => {
  it(
    'makes a second migrator wait for the lock holder, then find nothing pending',
    { timeout: 120_000 },
    async () => {
      if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
      const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_migrator_wait', {
        throughMigration: '0000_init',
      });
      const holder = postgres(isolated.url, { max: 1, onnotice: () => undefined });
      let migrator: MigratorRun | undefined;
      try {
        await holder`SELECT pg_advisory_lock(${LOCK_KEY}::bigint)`;
        migrator = startMigrator(isolated.url);
        await until(() => migrator?.output().includes('waiting') ?? false, 60_000);

        // Held: the waiting migrator has applied nothing and is still running.
        expect(await appliedMigrations(holder)).toBe(1);
        expect(migrator.process.exitCode).toBeNull();

        await holder`SELECT pg_advisory_unlock(${LOCK_KEY}::bigint)`;
        expect(await migrator.exit).toBe(0);
        expect(migrator.output()).toContain('migrations applied');
        expect(await appliedMigrations(holder)).toBe(JOURNAL_LENGTH);
      } finally {
        migrator?.process.kill();
        await holder.end({ timeout: 5 });
        await isolated.drop();
      }
    },
  );

  it(
    'lets two migrators started together both succeed and apply every migration once',
    { timeout: 180_000 },
    async () => {
      if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
      const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_migrator_race', {
        throughMigration: '0000_init',
      });
      const observer = postgres(isolated.url, { max: 1, onnotice: () => undefined });
      try {
        const runs = [startMigrator(isolated.url), startMigrator(isolated.url)];
        const codes = await Promise.all(runs.map((run) => run.exit));
        expect(codes, runs.map((run) => run.output()).join('\n---\n')).toEqual([0, 0]);
        expect(await appliedMigrations(observer)).toBe(JOURNAL_LENGTH);
      } finally {
        await observer.end({ timeout: 5 });
        await isolated.drop();
      }
    },
  );

  it('releases the lock when the guarded work throws', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const probe = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
    try {
      await expect(
        withMigrationLock(DATABASE_URL, async () => {
          const [held] = await probe<{ acquired: boolean }[]>`
            SELECT pg_try_advisory_lock(${LOCK_KEY}::bigint) AS acquired`;
          expect(held?.acquired).toBe(false);
          throw new Error('migration failed');
        }),
      ).rejects.toThrow('migration failed');

      const [free] = await probe<{ acquired: boolean }[]>`
        SELECT pg_try_advisory_lock(${LOCK_KEY}::bigint) AS acquired`;
      expect(free?.acquired).toBe(true);
      await probe`SELECT pg_advisory_unlock(${LOCK_KEY}::bigint)`;
    } finally {
      await probe.end({ timeout: 5 });
    }
  });
});
