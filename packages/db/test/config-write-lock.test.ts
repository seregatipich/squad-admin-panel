/**
 * `withConfigWriteLock` decides what to do with its reserved connection from the connection's
 * state: a server that answered gets the connection back, a lost connection is dropped, and only a
 * live session whose unlock failed is ended. A committed `work` result survives a lost connection.
 */
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createDatabaseClient, type DatabaseClient } from '../src/client.js';
import { withConfigWriteLock } from '../src/config-versions.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL ?? '';

let observer: ReturnType<typeof postgres>;
const clients: DatabaseClient[] = [];

function singleConnectionClient(lockTimeoutMs = 0): DatabaseClient {
  vi.stubEnv('DATABASE_POOL_MAX', '1');
  const db = createDatabaseClient(DATABASE_URL, {
    timeouts: { statementTimeoutMs: 0, lockTimeoutMs, idleInTransactionSessionTimeoutMs: 0 },
    warn: () => undefined,
  });
  vi.unstubAllEnvs();
  clients.push(db);
  return db;
}

async function backendPid(db: DatabaseClient): Promise<number> {
  const [row] = await db.$client<{ pid: number }[]>`select pg_backend_pid() as pid`;
  if (!row) throw new Error('pg_backend_pid returned no row');
  return row.pid;
}

async function lockIsFree(lockName: string): Promise<boolean> {
  const [row] = await observer<{ acquired: boolean }[]>`
    select pg_try_advisory_lock(hashtextextended(${lockName}, 0)) as acquired`;
  if (row?.acquired) await observer`select pg_advisory_unlock(hashtextextended(${lockName}, 0))`;
  return Boolean(row?.acquired);
}

/** A client whose reserved connection answers `pg_advisory_unlock` with a server error. */
function failingUnlockClient(db: DatabaseClient): DatabaseClient {
  const reserve = async () => {
    const connection = await db.$client.reserve();
    return new Proxy(connection, {
      apply(target, self, args: [TemplateStringsArray, ...unknown[]]) {
        if (args[0].join('').includes('pg_advisory_unlock')) {
          return Promise.reject(new postgres.PostgresError({ message: 'unlock failed' } as never));
        }
        return Reflect.apply(target, self, args);
      },
    });
  };
  return { $client: Object.assign(Object.create(db.$client), { reserve }) } as DatabaseClient;
}

beforeAll(() => {
  if (!DATABASE_URL) return;
  observer = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((db) => db.$client.end({ timeout: 5 })));
});

afterAll(async () => {
  await observer?.end({ timeout: 5 });
});

describeIfDb('withConfigWriteLock', () => {
  it('returns the result of work whose connection was lost before the unlock', async () => {
    const db = singleConnectionClient();
    const lockName = `lock-lost-after-work-${process.pid}`;

    const result = await withConfigWriteLock(db, lockName, async (lockedDb) => {
      await (lockedDb as unknown as Pick<DatabaseClient, 'execute'>)
        .execute(sql`select pg_terminate_backend(pg_backend_pid())`)
        .catch(() => undefined);
      return 'committed';
    });

    expect(result).toBe('committed');
    expect(await lockIsFree(lockName)).toBe(true);
    expect(await backendPid(db)).toBeGreaterThan(0);
  });

  it('releases the connection, not its session, when the lock itself times out', async () => {
    const db = singleConnectionClient(100);
    const lockName = `lock-timeout-${process.pid}`;
    const pidBefore = await backendPid(db);
    await observer`select pg_advisory_lock(hashtextextended(${lockName}, 0))`;
    const work = vi.fn(async () => 'unreachable');
    try {
      await expect(withConfigWriteLock(db, lockName, work)).rejects.toMatchObject({
        code: '55P03',
      });
    } finally {
      await observer`select pg_advisory_unlock(hashtextextended(${lockName}, 0))`;
    }

    expect(work).not.toHaveBeenCalled();
    expect(await backendPid(db)).toBe(pidBefore);
    expect(await withConfigWriteLock(db, lockName, async () => 'next')).toBe('next');
  });

  it('ends a live session whose unlock failed and throws the unlock error', async () => {
    const db = singleConnectionClient();
    const lockName = `lock-unlock-fails-${process.pid}`;
    const pidBefore = await backendPid(db);

    await expect(
      withConfigWriteLock(failingUnlockClient(db), lockName, async () => 'written'),
    ).rejects.toThrow('unlock failed');

    expect(await lockIsFree(lockName)).toBe(true);
    expect(await backendPid(db)).not.toBe(pidBefore);
  });

  it('throws the error of work over a failed unlock', async () => {
    const db = singleConnectionClient();
    const lockName = `lock-work-error-wins-${process.pid}`;

    await expect(
      withConfigWriteLock(failingUnlockClient(db), lockName, async () => {
        throw new Error('work failed');
      }),
    ).rejects.toThrow('work failed');

    expect(await lockIsFree(lockName)).toBe(true);
  });
});
