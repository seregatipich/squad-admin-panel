import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { boundedCount } from '../src/lib/bounded-count.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  makeFakeBridge,
} from './integration/harness.js';

let h: IntegrationHarness;

beforeAll(async () => {
  h = await buildIntegrationApp({ bridge: makeFakeBridge() });
});

afterAll(async () => {
  await h.cleanup();
});

describeIfDb('boundedCount', () => {
  it('returns the count when it finishes within the timeout', async () => {
    const total = await boundedCount(h.db, 5_000, async (tx) => {
      const rows = await tx.execute<{ n: number }>(sql`SELECT 42::int AS n`);
      return rows[0]?.n ?? 0;
    });
    expect(total).toBe(42);
  });

  it('answers null when the count outlives the timeout', async () => {
    const total = await boundedCount(h.db, 50, async (tx) => {
      await tx.execute(sql`SELECT pg_sleep(2)`);
      return 1;
    });
    expect(total).toBeNull();
  });

  it('answers null when the count fails for any other reason', async () => {
    const total = await boundedCount(h.db, 5_000, async (tx) => {
      await tx.execute(sql`SELECT 1 FROM table_that_does_not_exist`);
      return 1;
    });
    expect(total).toBeNull();
  });

  it('does not leave the timeout on the connection it used', async () => {
    await boundedCount(h.db, 50, async () => 1);
    const rows = await h.db.execute<{ statement_timeout: string }>(sql`SHOW statement_timeout`);
    expect(rows[0]?.statement_timeout).toBe('0');
  });
});
