import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createOperatorSql } from '../src/operator-sql.js';
import { describeIfDb } from './helpers/describe-if.js';

type OperatorSql = ReturnType<typeof createOperatorSql>;

// D-025: the operator CLIs built `postgres()` themselves and so never got the connection check
// every pooled session has; a CLI stopped with Ctrl-C left its long statement running.
describeIfDb('createOperatorSql', () => {
  let sql: OperatorSql;

  beforeAll(() => {
    sql = createOperatorSql(process.env.DATABASE_URL as string);
  });

  afterAll(async () => {
    await sql?.end({ timeout: 5 });
  });

  it('asks the server to check every 10 s that the client is still there', async () => {
    const [row] = await sql<{ client_connection_check_interval: string }[]>`
      SHOW client_connection_check_interval`;
    expect(row?.client_connection_check_interval).toBe('10s');
  });

  it('holds one connection, so concurrent statements share a backend', async () => {
    const [first, second] = await Promise.all([
      sql<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`,
      sql<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`,
    ]);
    expect(first[0]?.pid).toBeTypeOf('number');
    expect(second[0]?.pid).toBe(first[0]?.pid);
  });

  it('keeps server notices out of the JSON report the CLIs print to stdout', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await sql`DO $$ BEGIN RAISE NOTICE 'operator-sql notice'; END $$`;
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
