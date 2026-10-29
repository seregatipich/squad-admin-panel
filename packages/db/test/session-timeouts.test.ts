import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import {
  createDatabaseClient,
  type DatabaseClient,
  LONG_JOB_SESSION_TIMEOUTS,
  migrationSessionTimeouts,
  NO_SESSION_TIMEOUTS,
  type SessionTimeouts,
  sessionTimeoutParameters,
} from '../src/client.js';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

async function withClient<T>(
  timeouts: SessionTimeouts | undefined,
  run: (db: DatabaseClient) => Promise<T>,
): Promise<T> {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
  const db = createDatabaseClient(DATABASE_URL, timeouts ? { timeouts } : {});
  try {
    return await run(db);
  } finally {
    await db.$client.end({ timeout: 5 });
  }
}

async function settings(db: DatabaseClient): Promise<Record<string, string>> {
  const [row] = (await db.execute(sql`
    SELECT current_setting('statement_timeout') AS statement,
           current_setting('lock_timeout') AS lock,
           current_setting('idle_in_transaction_session_timeout') AS idle
  `)) as unknown as Array<Record<string, string>>;
  return row ?? {};
}

const tiny = (overrides: Partial<SessionTimeouts>): SessionTimeouts => ({
  ...NO_SESSION_TIMEOUTS,
  ...overrides,
});

it('renders the timeouts as string startup parameters, so a disabling 0 is still sent', () => {
  // postgres.js drops falsy startup parameters: a numeric 0 would never reach the server.
  expect(sessionTimeoutParameters(LONG_JOB_SESSION_TIMEOUTS)).toEqual({
    statement_timeout: '0',
    lock_timeout: '0',
    idle_in_transaction_session_timeout: '600000',
    client_connection_check_interval: '10000',
  });
});

it('gives the migrator a 30 s lock timeout by default and nothing else', () => {
  expect(migrationSessionTimeouts({})).toEqual({
    statementTimeoutMs: 0,
    lockTimeoutMs: 30_000,
    idleInTransactionSessionTimeoutMs: 0,
  });
  expect(migrationSessionTimeouts({ MIGRATE_LOCK_TIMEOUT_MS: '' }).lockTimeoutMs).toBe(30_000);
});

it('takes the migrator lock timeout from MIGRATE_LOCK_TIMEOUT_MS, where 0 disables it', () => {
  expect(migrationSessionTimeouts({ MIGRATE_LOCK_TIMEOUT_MS: '10000' }).lockTimeoutMs).toBe(10_000);
  expect(migrationSessionTimeouts({ MIGRATE_LOCK_TIMEOUT_MS: '0' }).lockTimeoutMs).toBe(0);
});

it('rejects a MIGRATE_LOCK_TIMEOUT_MS that is not a non-negative integer', () => {
  for (const value of ['abc', '-1', '1.5', '10s', ' ']) {
    expect(() => migrationSessionTimeouts({ MIGRATE_LOCK_TIMEOUT_MS: value }), value).toThrow(
      /MIGRATE_LOCK_TIMEOUT_MS/,
    );
  }
});

describeIfDb('createDatabaseClient session timeouts', () => {
  it('applies the worker timeouts by default', async () => {
    await withClient(undefined, async (db) => {
      expect(await settings(db)).toEqual({ statement: '10min', lock: '1min', idle: '10min' });
    });
  });

  it('cancels a statement that outlives the statement timeout', async () => {
    await withClient(tiny({ statementTimeoutMs: 200 }), async (db) => {
      await expect(db.execute(sql`SELECT pg_sleep(2)`)).rejects.toMatchObject({
        cause: { code: '57014' },
      });
      // The pool stays usable after the cancellation.
      expect(await settings(db)).toMatchObject({ statement: '200ms' });
    });
  });

  it('lets one transaction raise its own budget with SET LOCAL', async () => {
    await withClient(tiny({ statementTimeoutMs: 200 }), async (db) => {
      await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = 0`);
        // 400 ms exceeds the 200 ms session budget, so this only completes under the raised one.
        await tx.execute(sql`SELECT pg_sleep(0.4)`);
        const [inside] = (await tx.execute(
          sql`SELECT current_setting('statement_timeout') AS statement`,
        )) as unknown as Array<{ statement: string }>;
        expect(inside?.statement).toBe('0');
      });
      // SET LOCAL ends with the transaction: the session budget is back.
      expect(await settings(db)).toMatchObject({ statement: '200ms' });
    });
  });

  it('cancels a statement that waits for a lock longer than the lock timeout', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const holder = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
    const key = Math.floor(Math.random() * 1_000_000_000);
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holding = holder.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${key})`;
      locked();
      await released;
    });
    try {
      await isLocked;
      await withClient(tiny({ lockTimeoutMs: 200 }), async (db) => {
        await expect(db.execute(sql`SELECT pg_advisory_xact_lock(${key})`)).rejects.toMatchObject({
          cause: { code: '55P03' },
        });
      });
    } finally {
      release();
      await holding;
      await holder.end({ timeout: 5 });
    }
  });

  it('ends a session left idle inside a transaction', async () => {
    await withClient(tiny({ idleInTransactionSessionTimeoutMs: 200 }), async (db) => {
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`SELECT 1`);
          await new Promise((resolve) => setTimeout(resolve, 800));
          await tx.execute(sql`SELECT 1`);
        }),
      ).rejects.toThrow();
    });
  });
});

describeIfDb('migrator session timeouts', () => {
  it(
    'applies migrations even when the database defaults to a 1 ms statement timeout',
    { timeout: 180_000 },
    async () => {
      if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
      const isolated = await createIsolatedPackageTestDatabase(
        DATABASE_URL,
        'db_migrator_timeouts',
        {
          throughMigration: '0118_clan_members_release_disbanded',
        },
      );
      const admin = postgres(isolated.url, { max: 1, onnotice: () => undefined });
      try {
        await admin.unsafe(
          `ALTER DATABASE "${isolated.name}" SET statement_timeout = '1ms'; ` +
            `ALTER DATABASE "${isolated.name}" SET lock_timeout = '1ms'`,
        );
        const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/migrate.ts'], {
          cwd: PACKAGE_ROOT,
          env: { ...process.env, DATABASE_URL: isolated.url },
          encoding: 'utf8',
        });
        expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
        expect(run.stdout).toContain('migrations applied');

        const [latest] = await admin<{ n: number }[]>`
          SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`;
        expect(latest?.n).toBeGreaterThan(118);
      } finally {
        await admin.end({ timeout: 5 });
        await isolated.drop();
      }
    },
  );
});

describeIfDb('migrator lock timeout', () => {
  async function migrateWhileTableIsLocked(env: NodeJS.ProcessEnv) {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_migrator_lock');
    const holder = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked: () => void = () => undefined;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    // The journal table is read first by every migrate() run, whatever is pending, so an open
    // ACCESS EXCLUSIVE lock on it stands in for an api/worker transaction the migration queues
    // behind.
    const holding = holder.begin(async (tx) => {
      await tx.unsafe('LOCK TABLE drizzle.__drizzle_migrations IN ACCESS EXCLUSIVE MODE');
      locked();
      await released;
    });
    try {
      await isLocked;
      const startedAt = Date.now();
      const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/migrate.ts'], {
        cwd: PACKAGE_ROOT,
        env: { ...process.env, DATABASE_URL: isolated.url, ...env },
        encoding: 'utf8',
        timeout: 60_000,
      });
      return { run, elapsedMs: Date.now() - startedAt };
    } finally {
      release();
      await holding;
      await holder.end({ timeout: 5 });
      await isolated.drop();
    }
  }

  it(
    'fails fast instead of waiting forever behind a lock held by another transaction',
    { timeout: 120_000 },
    async () => {
      const { run, elapsedMs } = await migrateWhileTableIsLocked({
        MIGRATE_LOCK_TIMEOUT_MS: '1000',
      });
      expect(run.status, `${run.stdout}\n${run.stderr}`).not.toBe(0);
      expect(run.stderr).toMatch(/lock timeout/);
      expect(run.stdout).not.toContain('migrations applied');
      expect(elapsedMs).toBeLessThan(30_000);
    },
  );

  it('rejects an invalid MIGRATE_LOCK_TIMEOUT_MS before connecting', { timeout: 60_000 }, () => {
    const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/migrate.ts'], {
      cwd: PACKAGE_ROOT,
      env: {
        ...process.env,
        DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
        MIGRATE_LOCK_TIMEOUT_MS: 'soon',
      },
      encoding: 'utf8',
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toMatch(/MIGRATE_LOCK_TIMEOUT_MS/);
  });
});
