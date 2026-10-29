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

/** A client whose reserved connections run every tagged query through `rewrite` and count releases. */
function intercepted(
  db: DatabaseClient,
  rewrite: (text: string, run: () => Promise<unknown>) => Promise<unknown> = (_text, run) => run(),
): { client: DatabaseClient; releases: () => number } {
  let releases = 0;
  const reserve = async () => {
    const connection = await db.$client.reserve();
    return new Proxy(connection, {
      apply(target, self, args: [TemplateStringsArray, ...unknown[]]) {
        return rewrite(args[0].join('?'), () => Reflect.apply(target, self, args));
      },
      get(target, key, receiver) {
        if (key !== 'release') return Reflect.get(target, key, receiver);
        return () => {
          releases++;
          target.release();
        };
      },
    });
  };
  const client = {
    $client: Object.assign(Object.create(db.$client), { reserve }),
  } as DatabaseClient;
  return { client, releases: () => releases };
}

function serverError(message: string, code = 'XX000'): postgres.PostgresError {
  return new postgres.PostgresError({ message, code } as never);
}

/** Answers `pg_advisory_unlock` (and `pg_terminate_backend` when asked) with a server error. */
function failingUnlock(db: DatabaseClient, terminateFails = false) {
  return intercepted(db, (text, run) => {
    if (text.includes('pg_advisory_unlock')) return Promise.reject(serverError('unlock failed'));
    if (terminateFails && text.includes('pg_terminate_backend')) {
      return Promise.reject(serverError('terminate failed'));
    }
    return run();
  });
}

/** The pid of the session holding or waiting for `lockName`. */
async function lockSession(lockName: string, granted: boolean): Promise<number> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const [row] = await observer<{ pid: number }[]>`
      select pid from pg_locks
       where locktype = 'advisory' and granted = ${granted} and pid <> pg_backend_pid()
         and ((classid::bigint << 32) | objid::bigint) = hashtextextended(${lockName}, 0)`;
    if (row) return row.pid;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`no session ${granted ? 'holds' : 'waits for'} ${lockName}`);
}

/** Lock names whose keys are negative and positive, so the `pg_locks` key match covers both. */
async function lockNamesOfBothSigns(prefix: string): Promise<string[]> {
  const found = new Map<boolean, string>();
  for (let n = 0; found.size < 2; n++) {
    const name = `${prefix}-${process.pid}-${n}`;
    const [row] = await observer<{ negative: boolean }[]>`
      select hashtextextended(${name}, 0) < 0 as negative`;
    if (row && !found.has(row.negative)) found.set(row.negative, name);
  }
  return [...found.values()];
}

/** The PostgreSQL WARNING notices postgres.js logged through `console.log`. */
function warningsLogged(log: { mock: { calls: unknown[][] } }): unknown[] {
  return log.mock.calls.filter(
    ([entry]) => (entry as { severity?: string } | undefined)?.severity === 'WARNING',
  );
}

beforeAll(() => {
  if (!DATABASE_URL) return;
  observer = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
});

afterEach(async () => {
  vi.restoreAllMocks();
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

  it('drops a connection lost while it waits for the lock, and the slot reconnects', async () => {
    const db = singleConnectionClient();
    const tracked = intercepted(db);
    const lockName = `lock-lost-while-waiting-${process.pid}`;
    await observer`select pg_advisory_lock(hashtextextended(${lockName}, 0))`;
    const work = vi.fn(async () => 'unreachable');
    let waiterPid = 0;
    try {
      const locking = withConfigWriteLock(tracked.client, lockName, work).then(
        () => 'resolved',
        (error: { code?: string }) => error.code,
      );
      waiterPid = await lockSession(lockName, false);
      await observer`select pg_terminate_backend(${waiterPid})`;
      expect(await locking).toBe('CONNECTION_CLOSED');
    } finally {
      await observer`select pg_advisory_unlock(hashtextextended(${lockName}, 0))`;
    }

    expect(work).not.toHaveBeenCalled();
    expect(tracked.releases()).toBe(0);
    const pid = await backendPid(db);
    expect(pid).not.toBe(waiterPid);
  });

  it('releases the connection, not its session, when the lock itself times out', async () => {
    const log = vi.spyOn(console, 'log');
    const db = singleConnectionClient(100);
    const tracked = intercepted(db);
    const lockName = `lock-timeout-${process.pid}`;
    const pidBefore = await backendPid(db);
    await observer`select pg_advisory_lock(hashtextextended(${lockName}, 0))`;
    const work = vi.fn(async () => 'unreachable');
    try {
      await expect(withConfigWriteLock(tracked.client, lockName, work)).rejects.toMatchObject({
        code: '55P03',
      });
    } finally {
      await observer`select pg_advisory_unlock(hashtextextended(${lockName}, 0))`;
    }

    expect(work).not.toHaveBeenCalled();
    expect(tracked.releases()).toBe(1);
    expect(warningsLogged(log)).toEqual([]);
    expect(await backendPid(db)).toBe(pidBefore);
    expect(await withConfigWriteLock(db, lockName, async () => 'next')).toBe('next');
  });

  it('unlocks a lock granted just before the lock statement failed', async () => {
    const log = vi.spyOn(console, 'log');
    for (const lockName of await lockNamesOfBothSigns('lock-granted-then-cancelled')) {
      const db = singleConnectionClient();
      const pidBefore = await backendPid(db);
      const tracked = intercepted(db, (text, run) =>
        text.includes('pg_advisory_lock(')
          ? run().then(() => Promise.reject(serverError('canceling statement', '57014')))
          : run(),
      );

      await expect(
        withConfigWriteLock(tracked.client, lockName, async () => 'unreachable'),
      ).rejects.toMatchObject({ code: '57014' });

      expect(await lockIsFree(lockName)).toBe(true);
      expect(tracked.releases()).toBe(1);
      expect(await backendPid(db)).toBe(pidBefore);
    }
    expect(warningsLogged(log)).toEqual([]);
  });

  it('ends a live session whose unlock failed and returns the result of work', async () => {
    const db = singleConnectionClient();
    const tracked = failingUnlock(db);
    const lockName = `lock-unlock-fails-${process.pid}`;
    const pidBefore = await backendPid(db);

    await expect(
      withConfigWriteLock(tracked.client, lockName, async () => 'written'),
    ).resolves.toBe('written');

    expect(tracked.releases()).toBe(0);
    expect(await lockIsFree(lockName)).toBe(true);
    expect(await backendPid(db)).not.toBe(pidBefore);
  });

  it('throws the unlock error when the session cannot be ended, leaving it holding the lock', async () => {
    const db = singleConnectionClient();
    const tracked = failingUnlock(db, true);
    const lockName = `lock-orphaned-${process.pid}`;

    await expect(
      withConfigWriteLock(tracked.client, lockName, async () => 'written'),
    ).rejects.toThrow('unlock failed');

    expect(tracked.releases()).toBe(0);
    expect(await lockIsFree(lockName)).toBe(false);
    await observer`select pg_terminate_backend(${await lockSession(lockName, true)})`;
    expect(await backendPid(db)).toBeGreaterThan(0);
    expect(await lockIsFree(lockName)).toBe(true);
  });

  it('throws the error of work over a failed unlock', async () => {
    const db = singleConnectionClient();
    const lockName = `lock-work-error-wins-${process.pid}`;

    await expect(
      withConfigWriteLock(failingUnlock(db, true).client, lockName, async () => {
        throw new Error('work failed');
      }),
    ).rejects.toThrow('work failed');

    await observer`select pg_terminate_backend(${await lockSession(lockName, true)})`;
  });
});
