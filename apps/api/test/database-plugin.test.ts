import { sql } from 'drizzle-orm';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import type { AppConfig } from '../src/config.js';
import databasePlugin from '../src/plugins/database.js';

const databaseUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

// First in the file on purpose: the warning is logged once per process and role, so a
// plugin registered earlier (with logging off) would use it up.
describeIfDb('database plugin privileged role warning', () => {
  it('logs a warning through the app logger when the API connects as a superuser or table owner', async () => {
    const lines: string[] = [];
    const app = Fastify({
      logger: { level: 'warn', stream: { write: (line: string) => lines.push(line) } },
    });
    await app.register(databasePlugin, {
      config: { DATABASE_URL: databaseUrl } as AppConfig,
    });
    await app.ready();
    try {
      await vi.waitFor(() => expect(lines.join('')).toContain('Least-privilege database role'), {
        timeout: 15_000,
      });
    } finally {
      await app.close();
    }
  });
});

describeIfDb('database plugin', () => {
  it('closes its Postgres pool when the app closes (#71)', async () => {
    const app = Fastify({ logger: false });
    await app.register(databasePlugin, {
      config: { DATABASE_URL: databaseUrl } as AppConfig,
    });
    await app.ready();
    await app.db.execute(sql`SELECT 1`);
    const db = app.db;

    await app.close();

    await expect(db.execute(sql`SELECT 1`)).rejects.toMatchObject({
      cause: { code: 'CONNECTION_ENDED' },
    });
  });
});

describeIfDb('database plugin session timeouts', () => {
  it('runs every pooled connection under the API statement, lock and idle budgets', async () => {
    const app = Fastify({ logger: false });
    await app.register(databasePlugin, {
      config: { DATABASE_URL: databaseUrl } as AppConfig,
    });
    await app.ready();
    try {
      const [row] = (await app.db.execute(sql`
        SELECT current_setting('statement_timeout') AS statement,
               current_setting('lock_timeout') AS lock,
               current_setting('idle_in_transaction_session_timeout') AS idle
      `)) as unknown as Array<{ statement: string; lock: string; idle: string }>;
      expect(row).toEqual({ statement: '30s', lock: '20s', idle: '1min' });

      // A route that needs longer raises its own budget inside a transaction.
      const raised = await app.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = 600000`);
        const [setting] = (await tx.execute(
          sql`SELECT current_setting('statement_timeout') AS value`,
        )) as unknown as Array<{ value: string }>;
        return setting?.value;
      });
      expect(raised).toBe('10min');
    } finally {
      await app.close();
    }
  });
});
