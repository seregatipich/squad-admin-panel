import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { runPartitionTick } from '../../src/event-partition/index.js';
import { pruneMonthlyTable } from '../../src/event-partition/monthly-retention.js';
import { DEFAULT_RETENTION } from '../../src/event-partition/retention-config.js';

/**
 * `chat_messages`, `combat_events` and `player_sessions` grew for ever. Each now
 * has an opt-in window in months: expired monthly partitions are dropped whole
 * and expired rows parked in the DEFAULT partition are deleted in batches. A
 * window of 0 (the default) keeps everything.
 *
 * The fixtures use 2019 partitions so that the partitions the migrations and the
 * rotation create for the current year are never touched.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const PLAYER_STEAM_ID = '76561190000088801';

interface MonthlyTable {
  name: string;
  keyColumn: string;
  /** SQL inserting `count` rows with the key `at` (a timestamptz literal). */
  insert: (serverId: string, playerId: string, at: string, count?: number) => string;
  /** The tick-level setting that enables the window. */
  window: 'chatMessagesMonths' | 'combatEventsMonths' | 'playerSessionsMonths';
}

const TABLES: MonthlyTable[] = [
  {
    name: 'chat_messages',
    keyColumn: 'sent_at',
    window: 'chatMessagesMonths',
    insert: (serverId, playerId, at, count = 1) => `
      INSERT INTO chat_messages (player_id, server_id, sent_at, scope, message)
      SELECT '${playerId}', '${serverId}', '${at}', 'all', 'retention' FROM generate_series(1, ${count})`,
  },
  {
    name: 'combat_events',
    keyColumn: 'occurred_at',
    window: 'combatEventsMonths',
    insert: (serverId, _playerId, at, count = 1) => `
      INSERT INTO combat_events (event_type, server_id, occurred_at)
      SELECT 'death', '${serverId}', '${at}' FROM generate_series(1, ${count})`,
  },
  {
    name: 'player_sessions',
    keyColumn: 'connected_at',
    window: 'playerSessionsMonths',
    insert: (serverId, playerId, at, count = 1) => `
      INSERT INTO player_sessions (player_id, server_id, connected_at)
      SELECT '${playerId}', '${serverId}', '${at}' FROM generate_series(1, ${count})`,
  },
];

let sql: ReturnType<typeof postgres>;
let serverId: string;
let playerId: string;

/** Partitions of 2019-01 .. 2019-04 plus 2019-12 of `table`. */
const MONTHS_2019 = ['01', '02', '03', '04', '12'] as const;

function partition(table: MonthlyTable, month: string): string {
  return `${table.name}_2019_${month}`;
}

async function createPartitions(table: MonthlyTable): Promise<void> {
  for (const month of MONTHS_2019) {
    const next =
      month === '12' ? '2020-01-01' : `2019-${String(Number(month) + 1).padStart(2, '0')}-01`;
    await sql.unsafe(
      `CREATE TABLE IF NOT EXISTS ${partition(table, month)} PARTITION OF ${table.name}
       FOR VALUES FROM ('2019-${month}-01') TO ('${next}')`,
    );
  }
}

async function dropPartitions(table: MonthlyTable): Promise<void> {
  for (const month of MONTHS_2019) {
    await sql.unsafe(`DROP TABLE IF EXISTS ${partition(table, month)}`);
  }
}

async function partitionNames(table: MonthlyTable): Promise<string[]> {
  const rows = await sql<{ name: string }[]>`
    SELECT p.relname AS name
    FROM pg_inherits
    JOIN pg_class p  ON p.oid = inhrelid
    JOIN pg_class pp ON pp.oid = inhparent
    WHERE pp.relname = ${table.name} AND p.relname LIKE ${`${table.name}_2019_%`}
    ORDER BY p.relname`;
  return rows.map((row) => row.name);
}

async function countRows(relation: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM ${sql(relation)} WHERE server_id = ${serverId}`;
  return row?.n ?? 0;
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 2, onnotice: () => undefined });
  serverId = randomUUID();
  await sql`
    INSERT INTO servers (id, display_name, slug)
    VALUES (${serverId}, 'monthly retention', ${`monthly-retention-${serverId}`})`;
  const [player] = await sql<{ id: string }[]>`
    INSERT INTO players (steam_id64, canonical_name, canonical_name_normalized)
    VALUES (${PLAYER_STEAM_ID}, 'Monthly Retention', 'monthly retention')
    RETURNING id`;
  if (!player) throw new Error('player insert returned no row');
  playerId = player.id;
});

afterAll(async () => {
  if (!sql) return;
  await sql`DELETE FROM servers WHERE id = ${serverId}`;
  await sql`DELETE FROM players WHERE steam_id64 = ${PLAYER_STEAM_ID}`;
  await sql.end({ timeout: 5 });
});

for (const table of TABLES) {
  describeIfDb(`monthly retention of ${table.name}`, () => {
    const NOW = new Date('2019-06-15T12:00:00Z');
    const DEFAULT_PARTITION = `${table.name}_default`;

    beforeEach(async () => {
      await sql.unsafe(
        `DELETE FROM ${DEFAULT_PARTITION} WHERE server_id = '${serverId}' AND ${table.keyColumn} < '2020-01-01'`,
      );
      await createPartitions(table);
    });

    afterEach(async () => {
      await sql`DELETE FROM ${sql(DEFAULT_PARTITION)} WHERE server_id = ${serverId}`;
      await dropPartitions(table);
    });

    it('drops whole partitions older than the window and keeps the others', async () => {
      for (const month of MONTHS_2019) {
        await sql.unsafe(table.insert(serverId, playerId, `2019-${month}-10T00:00:00Z`));
      }

      // Three months back from June 2019: March onwards is kept.
      const result = await pruneMonthlyTable(sql, table.name, table.keyColumn, 3, undefined, NOW);

      expect(result.droppedPartitions).toEqual([partition(table, '01'), partition(table, '02')]);
      expect(await partitionNames(table)).toEqual([
        partition(table, '03'),
        partition(table, '04'),
        partition(table, '12'),
      ]);
      expect(await countRows(table.name)).toBe(3);
    });

    it('deletes expired rows parked in the DEFAULT partition and keeps recent ones', async () => {
      await dropPartitions(table);
      await sql.unsafe(table.insert(serverId, playerId, '2018-12-31T00:00:00Z', 3));
      await sql.unsafe(table.insert(serverId, playerId, '2019-07-01T00:00:00Z', 2));
      expect(await countRows(DEFAULT_PARTITION)).toBe(5);

      const result = await pruneMonthlyTable(sql, table.name, table.keyColumn, 3, undefined, NOW);

      expect(result.deletedDefaultRows).toBe(3);
      expect(await countRows(DEFAULT_PARTITION)).toBe(2);
    });

    it('deletes the DEFAULT partition backlog in bounded batches', async () => {
      await dropPartitions(table);
      await sql.unsafe(table.insert(serverId, playerId, '2018-12-31T00:00:00Z', 7));
      const statements: string[] = [];
      const counting = postgres(DATABASE_URL as string, {
        max: 1,
        onnotice: () => undefined,
        debug: (_connection, query) => {
          if (/^\s*DELETE FROM/.test(query)) statements.push(query);
        },
      });
      try {
        const result = await pruneMonthlyTable(counting, table.name, table.keyColumn, 3, 3, NOW);

        expect(result.deletedDefaultRows).toBe(7);
        // 3 + 3 + 1: the loop ends on the first batch smaller than the bound.
        expect(statements).toHaveLength(3);
        expect(await countRows(DEFAULT_PARTITION)).toBe(0);
      } finally {
        await counting.end({ timeout: 5 });
      }
    });

    it('keeps everything when the window is 0', async () => {
      await sql.unsafe(table.insert(serverId, playerId, '2019-01-10T00:00:00Z'));
      await sql.unsafe(table.insert(serverId, playerId, '2018-12-31T00:00:00Z'));

      const result = await pruneMonthlyTable(sql, table.name, table.keyColumn, 0, undefined, NOW);

      expect(result).toEqual({ droppedPartitions: [], deletedDefaultRows: 0 });
      expect(await partitionNames(table)).toHaveLength(MONTHS_2019.length);
      expect(await countRows(table.name)).toBe(2);
    });

    it('is applied by the hourly tick only once its window is set', async () => {
      await sql.unsafe(table.insert(serverId, playerId, '2019-01-10T00:00:00Z'));
      const diag = { emit: vi.fn(async () => undefined) };

      await runPartitionTick({ sql, diag });
      expect(await partitionNames(table)).toContain(partition(table, '01'));
      expect(await countRows(table.name)).toBe(1);

      await runPartitionTick({
        sql,
        diag,
        retention: { ...DEFAULT_RETENTION, [table.window]: 12 },
      });
      expect(await partitionNames(table)).toEqual([]);
      expect(await countRows(table.name)).toBe(0);
    });
  });
}
