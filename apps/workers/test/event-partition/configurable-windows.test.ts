import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  ensureDiagPartitions,
  ensureMonthlyPartitions,
  ensureRconJournalPartitions,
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

function utcDayName(daysAgo: number, table = 'diagnostic_events'): string {
  const day = new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
  return `${table}_${day.replace(/-/g, '')}`;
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

  it('keeps an rcon_command_journal partition for 90 days by default and drops it beyond', async () => {
    const inside = utcDayName(40, 'rcon_command_journal');
    const beyond = utcDayName(95, 'rcon_command_journal');
    for (const [name, daysAgo] of [
      [inside, 40],
      [beyond, 95],
    ] as const) {
      const from = new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
      const to = new Date(Date.now() - (daysAgo - 1) * DAY_MS).toISOString().slice(0, 10);
      await sql.unsafe(
        `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF rcon_command_journal
         FOR VALUES FROM ('${from}T00:00:00Z') TO ('${to}T00:00:00Z')`,
      );
    }

    await ensureRconJournalPartitions(sql);

    expect(await relationExists(inside)).toBe(true);
    expect(await relationExists(beyond)).toBe(false);

    await ensureRconJournalPartitions(sql, 30);
    expect(await relationExists(inside)).toBe(false);
  });

  it('prunes scheduled_task_runs by the configured age', async () => {
    const taskId = randomUUID();
    await sql`
      INSERT INTO scheduled_tasks (id, server_id, name, task_type, recurrence)
      VALUES (${taskId}, ${serverId}, 'configurable', 'restart', '0 * * * *')`;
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
    const ruleId = randomUUID();
    await sql`
      INSERT INTO automation_rules (id, name, condition_type, action_type)
      VALUES (${ruleId}, 'configurable windows', 'chat_keyword', 'notify_admin')`;
    await sql`
      INSERT INTO automation_runs (rule_id, fired_at, matched, status)
      VALUES (${ruleId}, now() - interval '20 days', '{}', 'executed'),
             (${ruleId}, now() - interval '2 days', '{}', 'executed')`;

    // Other files of the suite leave rows in the shared database, so the
    // assertions look at this test's own rows rather than at the run totals.
    const mine = async () => {
      const [runs] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM automation_runs WHERE rule_id = ${ruleId}`;
      return { runs: runs?.n };
    };

    await pruneJournalTables(sql);
    expect(await mine()).toEqual({ runs: 2 });

    await pruneJournalTables(sql, { ...DEFAULT_RETENTION, automationRunsDays: 15 });
    expect(await mine()).toEqual({ runs: 1 });

    await sql`DELETE FROM automation_rules WHERE id = ${ruleId}`;
  });
});
