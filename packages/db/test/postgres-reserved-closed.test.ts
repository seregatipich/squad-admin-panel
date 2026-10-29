/**
 * Regression for postgres.js writing to the null socket of a reserved connection whose backend was
 * terminated: the query handler of `reserve()` keeps the closed connection, so `execute` called
 * `socket.write` on `null` from a timer and the process saw an uncaught `TypeError` instead of a
 * rejected query. The patched driver rejects with `CONNECTION_CLOSED`.
 */
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

let sql: ReturnType<typeof postgres>;

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
});

describeIfDb('postgres.js reserved connection whose backend was terminated', () => {
  it('rejects every later query with CONNECTION_CLOSED, throws nothing uncaught, and leaves the pool usable', async () => {
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    try {
      const reserved = await sql.reserve();
      const [backend] = await reserved<{ pid: number }[]>`select pg_backend_pid() as pid`;
      await sql`select pg_terminate_backend(${backend?.pid ?? 0})`;
      await new Promise((resolve) => setTimeout(resolve, 300));

      for (const attempt of [1, 2]) {
        const outcome = await reserved`select ${attempt}::int as x`.then(
          () => 'resolved',
          (error: { code?: string }) => error.code,
        );
        expect(outcome).toBe('CONNECTION_CLOSED');
      }

      const [row] = await sql<{ x: number }[]>`select 1 as x`;
      expect(row?.x).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });
});
