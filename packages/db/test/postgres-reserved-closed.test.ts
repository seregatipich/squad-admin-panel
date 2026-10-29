/**
 * Regressions for postgres.js reserved connections whose backend was terminated (patched in
 * `patches/postgres@3.4.9.patch`, upstream porsager/postgres#1199 and #1208):
 *
 * - the query handler of `reserve()` kept the closed connection, so a later query called
 *   `socket.write` on `null` from a timer (an uncaught `TypeError`), or, once the pool had
 *   reconnected the slot for another client, ran on that other client's session;
 * - `release()` of such a handle gave the pool a connection someone else had reserved;
 * - the error of a query the termination interrupted survived the close and failed the first query
 *   of the slot's next connection.
 *
 * The patched driver rejects every query of a dead reserved handle with `CONNECTION_CLOSED` and
 * makes its `release()` a no-op.
 */
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

let observer: ReturnType<typeof postgres>;
const pools: ReturnType<typeof postgres>[] = [];
const uncaught: unknown[] = [];
const onUncaught = (error: unknown) => uncaught.push(error);

function pool(max: number): ReturnType<typeof postgres> {
  const sql = postgres(DATABASE_URL ?? '', { max, onnotice: () => undefined });
  pools.push(sql);
  return sql;
}

async function backendPid(sql: ReturnType<typeof postgres>): Promise<number> {
  const [row] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;
  if (!row) throw new Error('pg_backend_pid returned no row');
  return row.pid;
}

/** Terminates `pid` and waits until the server no longer lists it. */
async function terminate(pid: number): Promise<void> {
  await observer`select pg_terminate_backend(${pid})`;
  for (let attempt = 0; attempt < 100; attempt++) {
    const rows = await observer`select 1 from pg_stat_activity where pid = ${pid}`;
    if (rows.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`backend ${pid} still listed in pg_stat_activity`);
}

function outcome(query: Promise<unknown>): Promise<string> {
  return query.then(
    () => 'resolved',
    (error: { code?: string }) => error.code ?? 'rejected',
  );
}

beforeAll(() => {
  if (!DATABASE_URL) return;
  observer = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  process.on('uncaughtException', onUncaught);
});

afterEach(async () => {
  await Promise.all(pools.splice(0).map((sql) => sql.end({ timeout: 5 })));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(uncaught).toEqual([]);
});

afterAll(async () => {
  process.off('uncaughtException', onUncaught);
  await observer?.end({ timeout: 5 });
});

describeIfDb('postgres.js reserved connection whose backend was terminated', () => {
  it('rejects every later query with CONNECTION_CLOSED and leaves both slots reservable', async () => {
    const sql = pool(2);
    const reserved = await sql.reserve();
    await terminate(await backendPid(reserved));

    for (const attempt of [1, 2]) {
      expect(await outcome(reserved`select ${attempt}::int as x`)).toBe('CONNECTION_CLOSED');
    }

    const [first, second] = await Promise.all([sql.reserve(), sql.reserve()]);
    if (!first || !second) throw new Error('reserve returned no handle');
    const pids = await Promise.all([backendPid(first), backendPid(second)]);
    expect(new Set(pids).size).toBe(2);
    first.release();
    second.release();
  });

  it('never runs a stale handle query on the session the pool reconnected the slot for', async () => {
    const sql = pool(1);
    const stale = await sql.reserve();
    const oldPid = await backendPid(stale);
    await terminate(oldPid);

    const newPid = await backendPid(sql);
    expect(newPid).not.toBe(oldPid);

    const staleAnswer = await stale<{ pid: number }[]>`select pg_backend_pid() as pid`.then(
      (rows) => rows[0]?.pid,
      (error: { code?: string }) => error.code,
    );
    expect(staleAnswer).toBe('CONNECTION_CLOSED');
  });

  it('ignores release() of a stale handle while another client holds the reconnected slot', async () => {
    const sql = pool(1);
    const stale = await sql.reserve();
    await terminate(await backendPid(stale));
    // Once a stale query has been rejected the driver has seen the close, so the pool reconnects
    // the slot for the next reserve() rather than shifting a waiting one out of its queue.
    expect(await outcome(stale`select 1`)).toBe('CONNECTION_CLOSED');
    const holder = await sql.reserve();
    const holderPid = await backendPid(holder);

    stale.release();
    const pooled = backendPid(sql);
    const raced = await Promise.race([
      pooled.then(() => 'ran on the reserved session'),
      new Promise((resolve) => setTimeout(() => resolve('waiting'), 300)),
    ]);
    expect(raced).toBe('waiting');

    holder.release();
    expect(await pooled).toBe(holderPid);
  });

  it('does not fail the next connection with the error of an interrupted query', async () => {
    const sql = pool(1);
    const reserved = await sql.reserve();
    const pid = await backendPid(reserved);
    const sleeping = outcome(reserved`select pg_sleep(30)`);
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = await observer`
        select 1 from pg_stat_activity where pid = ${pid} and wait_event = 'PgSleep'`;
      if (rows.length > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await terminate(pid);
    expect(await sleeping).toBe('CONNECTION_CLOSED');

    const next = await sql.reserve();
    expect(await backendPid(next)).not.toBe(pid);
    next.release();
  });
});
