import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { explainCoplayWindow, recomputeCoplayWindow } from '../src/coplay/aggregate.js';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const SERVER = '00000011-0000-4000-8000-000000000000';
const SEEDED_DAY = '2026-10-20';
const UNANALYZED_DAY = '2026-10-21';
const PLAYERS = 400;
const NEW_DAY_PLAYERS = 3000;

let isolated: Awaited<ReturnType<typeof createIsolatedPackageTestDatabase>> | undefined;
let sql: ReturnType<typeof postgres>;
/** Rows the seeding rebuild wrote, under the default statement timeout. */
let seededRows = 0;

/** Inserts `PLAYERS` overlapping sessions on `day`, all on SERVER. */
async function seedDay(day: string, players: number): Promise<void> {
  await sql`
    INSERT INTO player_sessions
      (player_id, server_id, connected_at, disconnected_at, duration_seconds, closed_reason, mode)
    SELECT p.id, ${SERVER}, ${day}::date + interval '10 hours',
           ${day}::date + interval '12 hours', 7200, 'disconnect', 'online'
    FROM (SELECT id FROM players ORDER BY id LIMIT ${players}) p
  `;
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_coplay_plan');
  sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
  await sql`INSERT INTO servers (id, display_name, slug) VALUES (${SERVER}, 'srv', 'srv')`;
  await sql`
    INSERT INTO players (canonical_name, canonical_name_normalized)
    SELECT 'p' || n, 'p' || n FROM generate_series(1, ${NEW_DAY_PLAYERS}) AS n
  `;
  // An auto-analyze between seeding and EXPLAIN would refresh the statistics the test relies on.
  await sql`
    DO $$
    DECLARE rel regclass;
    BEGIN
      FOR rel IN
        SELECT c.oid FROM pg_class c
        WHERE c.relkind = 'r' AND c.relname ~ '^(player_sessions|player_coplay)(_|$)'
      LOOP
        EXECUTE format('ALTER TABLE %s SET (autovacuum_enabled = false)', rel);
      END LOOP;
    END $$
  `;
  await seedDay(SEEDED_DAY, PLAYERS);
  seededRows = await recomputeCoplayWindow(sql, { fromDay: SEEDED_DAY, toDay: SEEDED_DAY });
  await sql`ANALYZE player_sessions`;
  await sql`ANALYZE player_coplay`;
  await seedDay(UNANALYZED_DAY, NEW_DAY_PLAYERS);
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await isolated?.drop();
});

/**
 * D-026: sessions of the newest day had no statistics, so the planner estimated a huge `new_rows`
 * and chose a quadratic Merge Anti Join for the `removed` step, which ran for hours.
 */
describeIfDb('coplay rebuild plan shape', () => {
  it('uses no merge join when the newest day has no statistics', async () => {
    const plan = await explainCoplayWindow(sql, {
      fromDay: SEEDED_DAY,
      toDay: UNANALYZED_DAY,
      now: new Date('2026-10-22T00:00:00.000Z'),
    });

    const mergeJoins = plan.filter((line) =>
      /Merge (Anti |Semi |Left |Right |Full )?Join/.test(line),
    );
    expect(mergeJoins).toEqual([]);
  });

  // `recomputeCoplayWindow` and `explainCoplayWindow` share `pinCoplayPlan`, so the plan asserted
  // above is the plan the rebuild runs; the timeout pin is asserted on the rebuild itself below.
  it('cancels a rebuild that exceeds the statement timeout', async () => {
    const error = await recomputeCoplayWindow(sql, {
      fromDay: SEEDED_DAY,
      toDay: SEEDED_DAY,
      statementTimeout: '1ms',
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ code: '57014' });
  });

  // The seeding rebuild in `beforeAll` ran with the default timeout; a second rebuild of the same
  // day would only repeat it.
  it('completes under the default statement timeout', () => {
    expect(seededRows).toBeGreaterThan(0);
  });
});

// A window whose last day precedes its first day is empty: both functions return before they
// touch the connection, so a client that fails on any use proves no query was issued.
const unusedSql = new Proxy(() => undefined, {
  get() {
    throw new Error('the connection must not be used for an empty window');
  },
  apply() {
    throw new Error('the connection must not be used for an empty window');
  },
}) as unknown as postgres.Sql;

const EMPTY_WINDOW = { fromDay: '2026-07-05', toDay: '2026-07-04' };

it('recomputeCoplayWindow writes nothing for an empty window', async () => {
  await expect(recomputeCoplayWindow(unusedSql, EMPTY_WINDOW)).resolves.toBe(0);
});

it('explainCoplayWindow returns no plan for an empty window', async () => {
  await expect(explainCoplayWindow(unusedSql, EMPTY_WINDOW)).resolves.toEqual([]);
});
