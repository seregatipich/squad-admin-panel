import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  ensureDiagPartitions,
  ensureMonthlyPartitions,
  pruneScheduledTaskRuns,
} from '../../src/event-partition/index.js';
import { pruneJournalTables } from '../../src/event-partition/retention.js';
import { DEFAULT_RETENTION } from '../../src/event-partition/retention-config.js';

/**
 * The retention windows of the worker are configuration, not constants: a
 * shorter window than the default prunes what the default keeps.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const DAY_MS = 86_400_000;

let sql: ReturnType<typeof postgres>;
let serverId: string;

function utcDayName(daysAgo: number): string {
  const day = new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
  return `diagnostic_events_${day.replace(/-/g, '')}`;
}

async function relationExists(name: string): Promise<boolean> {
  const rows = await sql`SELECT 1 FROM pg_class WHERE relname = ${name}`;
  return rows.length > 0;
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });
  serverId = randomUUID();
  await sql`
    INSERT INTO servers (id, display_name, slug)
    VALUES (${serverId}, 'configurable windows', ${`configurable-windows-${serverId}`})`;
});

afterAll(async () => {
  if (!sql) return;
  await sql`DELETE FROM servers WHERE id = ${serverId}`;
  await sql.end({ timeout: 5 });
});

describeIfDb('configurable retention windows against a real database', () => {
  it('drops an events partition that a shorter window expires and the default keeps', async () => {
    const start = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 12, 1));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const name = `events_${start.getUTCFullYear()}_${String(start.getUTCMonth() + 1).padStart(2, '0')}`;
    await sql.unsafe(
      `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF events
       FOR VALUES FROM ('${start.toISOString()}') TO ('${end.toISOString()}')`,
    );

    await ensureMonthlyPartitions(sql);
    expect(await relationExists(name)).toBe(true);

    await ensureMonthlyPartitions(sql, 6);
    expect(await relationExists(name)).toBe(false);
  });

  it('keeps a diagnostic_events partition inside a longer window and drops it beyond', async () => {
    const name = utcDayName(2);
    const from = new Date(Date.now() - 2 * DAY_MS).toISOString().slice(0, 10);
    const to = new Date(Date.now() - DAY_MS).toISOString().slice(0, 10);
    await sql.unsafe(
      `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF diagnostic_events
       FOR VALUES FROM ('${from}T00:00:00Z') TO ('${to}T00:00:00Z')`,
    );

    await ensureDiagPartitions(sql, 3);
    expect(await relationExists(name)).toBe(true);

    await ensureDiagPartitions(sql);
    expect(await relationExists(name)).toBe(false);
  });

  it('prunes scheduled_task_runs by the configured age', async () => {
    const taskId = randomUUID();
    await sql`
      INSERT INTO scheduled_tasks (id, server_id, name, task_type, recurrence)
      VALUES (${taskId}, ${serverId}, 'configurable', 'broadcast', '0 * * * *')`;
    await sql`
      INSERT INTO scheduled_task_runs (task_id, executed_at, status)
      VALUES (${taskId}, now() - interval '20 days', 'executed'),
             (${taskId}, now() - interval '2 days', 'executed')`;

    await pruneScheduledTaskRuns(sql);
    const [defaultWindow] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM scheduled_task_runs WHERE task_id = ${taskId}`;
    expect(defaultWindow?.n).toBe(2);

    await pruneScheduledTaskRuns(sql, 10);
    const [shortWindow] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM scheduled_task_runs WHERE task_id = ${taskId}`;
    expect(shortWindow?.n).toBe(1);
  });

  it('prunes the journal tables by the configured windows', async () => {
    await sql`
      INSERT INTO chat_command_invocations (server_id, command, args, created_at)
      VALUES (${serverId}, 'stats', '', now() - interval '20 days')`;
    await sql.unsafe(`
      INSERT INTO ban_appeals
        (steam_id64, body, status, tracking_token_hash, submitter_ip, created_at, decided_at)
      VALUES (76561190000088811, 'appeal', 'rejected', 'cw-${serverId}', '203.0.113.9',
              now() - interval '20 days', now() - interval '10 days')`);

    // Other files of the suite leave rows in the shared database, so the
    // assertions look at this test's own rows rather than at the run totals.
    const mine = async () => {
      const [invocations] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM chat_command_invocations WHERE server_id = ${serverId}`;
      const [appeal] = await sql<{ ip: string | null }[]>`
        SELECT host(submitter_ip) AS ip FROM ban_appeals
        WHERE tracking_token_hash = ${`cw-${serverId}`}`;
      return { invocations: invocations?.n, ip: appeal?.ip };
    };

    await pruneJournalTables(sql);
    expect(await mine()).toEqual({ invocations: 1, ip: '203.0.113.9' });

    await pruneJournalTables(sql, {
      ...DEFAULT_RETENTION,
      chatCommandInvocationsDays: 15,
      banAppealIpAfterDecisionDays: 5,
    });
    expect(await mine()).toEqual({ invocations: 0, ip: null });

    await sql`DELETE FROM ban_appeals WHERE tracking_token_hash = ${`cw-${serverId}`}`;
  });
});
