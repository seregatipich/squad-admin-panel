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
  await seedDay(SEEDED_DAY, PLAYERS);
  await recomputeCoplayWindow(sql, { fromDay: SEEDED_DAY, toDay: SEEDED_DAY });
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
});
