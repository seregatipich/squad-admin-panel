import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { adminsCfgLockName, withAdminsCfgServerLock } from '../src/admins-cfg-sync.js';

const SERVER_ID = '019f7800-0000-7000-8000-000000000002';

// config-sync and the API's Admins.cfg writer exclude each other only while both derive this key.
describe('Admins.cfg server lock key', () => {
  it('derives the lock name from the server id', () => {
    expect(adminsCfgLockName(SERVER_ID)).toBe(`admins-cfg-sync:${SERVER_ID}`);
  });

  it('takes the transaction-scoped advisory lock on hashtextextended of that name', async () => {
    const executed: ReturnType<PgDialect['sqlToQuery']>[] = [];
    const tx = {
      execute: async (query: Parameters<PgDialect['sqlToQuery']>[0]) => {
        executed.push(new PgDialect().sqlToQuery(query));
      },
    };
    const db = { transaction: async (work: (tx: unknown) => Promise<unknown>) => work(tx) };

    await expect(withAdminsCfgServerLock(db as never, SERVER_ID, async () => 'done')).resolves.toBe(
      'done',
    );

    expect(executed).toMatchObject([
      {
        sql: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        params: [`admins-cfg-sync:${SERVER_ID}`],
      },
    ]);
  });
});
