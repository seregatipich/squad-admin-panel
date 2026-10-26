/**
 * Step H of `docs/operations/log-ingest-data-repair.md` repairs the `cause_kind` of old deaths with
 * SQL, while live ingest writes it with `classifyDeathCause`. This test runs the statement as it is
 * written in the document over deaths written by live ingest, with the key removed, and requires
 * the value that live ingest wrote.
 */
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { events, players, servers } from '@squad/db/schema';
import { and, asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  type IsolatedPackageTestDatabase,
} from '../../../../packages/db/test/helpers/isolated-database.js';
import { CombatLookups } from '../../src/log-ingest/combat/lookups.js';
import { recordCombatBatch } from '../../src/log-ingest/combat/store.js';
import type { CombatRecordCommand } from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';

const DATABASE_URL = process.env.DATABASE_URL;
const REPAIR_DOC = new URL(
  '../../../../docs/operations/log-ingest-data-repair.md',
  import.meta.url,
);

let database: IsolatedPackageTestDatabase | undefined;
let sql: postgres.Sql;
let db: DatabaseClient;

/** The `UPDATE events ...` statement of step H, exactly as the document gives it. */
async function stepHStatement(): Promise<string> {
  const doc = await readFile(REPAIR_DOC, 'utf8');
  const section = doc.slice(doc.indexOf('## H. '));
  const block = section.slice(section.indexOf('```sql') + '```sql'.length).split('```')[0] ?? '';
  const statement = block.slice(block.indexOf('UPDATE events')).split(';')[0];
  if (!statement) throw new Error('step H has no UPDATE events statement');
  return statement;
}

const clock = (second: number) =>
  `[2026.09.15-12.${String(Math.floor(second / 60)).padStart(2, '0')}.${String(second % 60).padStart(2, '0')}:000][${1000 + second}]`;

const die = (second: number, victim: string, from: string, cause: string) =>
  `${clock(second)}LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:${victim} KillingDamage=-300.000000 from ${from} caused by ${cause}_C_2130417755`;

async function causeKinds(serverId: string): Promise<Array<string | undefined>> {
  const rows = await db
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.serverId, serverId), eq(events.kind, 'combat_death')))
    .orderBy(asc(events.occurredAt));
  return rows.map((row) => (row.payload as { cause_kind?: string }).cause_kind);
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  database = await createIsolatedPackageTestDatabase(DATABASE_URL, 'cause_kind_repair');
  sql = postgres(database.url, { max: 2, prepare: false, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await database?.drop();
});

describeIfDb('step H gives old deaths the cause_kind live ingest writes (#195 b)', () => {
  it('matches live ingest for every kind, and a second run changes nothing', async () => {
    const tag = randomBytes(3).toString('hex');
    const serverId = uuidv7();
    await db.insert(servers).values({ id: serverId, displayName: 'Cause', slug: `cause-${tag}` });
    const alice = {
      name: `Alice${tag}`,
      eos: `${tag}0001`.padEnd(32, 'a'),
      steam: '76561198700000101',
    };
    await db.insert(players).values({
      id: uuidv7(),
      eosId: alice.eos,
      steamId64: BigInt(alice.steam),
      canonicalName: alice.name,
      canonicalNameNormalized: alice.name.toLowerCase(),
    });
    const human = `${alice.name} (Online IDs: EOS: ${alice.eos} steam: ${alice.steam} | Contoller ID: BP_PlayerController_C_1)`;
    const nullptr = 'nullptr (Online IDs: INVALID | Contoller ID: None)';
    const bot =
      'SquidBotAIController_C_2145161476 (Online IDs: INVALID | Contoller ID: SquidBotAIController_C_2145161476)';
    const stranger = 'Mystery_C_7 (Online IDs: INVALID | Contoller ID: Mystery_C_7)';
    const pawn = 'BP_Soldier_RU_Medic';
    const lines = [
      die(1, 'V1', human, 'BP_M67Frag'),
      die(2, 'V2', nullptr, pawn),
      die(3, 'V3', nullptr, 'CPV_Burning'),
      die(4, 'V4', bot, pawn),
      die(5, 'V5', stranger, pawn),
      die(6, 'V6', human, pawn),
      die(7, 'V7', nullptr, 'BP_Soldiers_WPMC_LAT_01'),
    ];
    const parsed: CombatRecordCommand[] = [];
    const ingestor = new LogIngestor({
      serverId,
      beaconPort: 15000,
      onCombat: (command) => parsed.push(command),
    });
    for (const line of lines) ingestor.ingest(line);
    await recordCombatBatch(
      db,
      null,
      parsed.map((command) => ({ type: 'combat' as const, command })),
      { lookups: new CombatLookups() },
    );
    const live = await causeKinds(serverId);
    expect(live).toEqual(['player', 'bleedout', 'world', 'ai', 'unknown', 'player', 'bleedout']);

    await sql`UPDATE events SET payload = payload - 'cause_kind' WHERE kind = 'combat_death' AND server_id = ${serverId}`;
    await sql`UPDATE events SET payload = jsonb_set(payload, '{cause_kind}', '"kept"')
              WHERE kind = 'combat_death' AND server_id = ${serverId} AND payload->>'victim_name' = 'V6'`;
    const statement = await stepHStatement();

    const first = await sql.unsafe(statement);
    const second = await sql.unsafe(statement);

    expect(await causeKinds(serverId)).toEqual([...live.slice(0, 5), 'kept', live[6]]);
    expect(first.count).toBe(6);
    expect(second.count).toBe(0);
  });

  it('draws the line between a bot and an unknown attacker where live ingest does', async () => {
    const serverId = uuidv7();
    await db
      .insert(servers)
      .values({ id: serverId, displayName: 'Boundary', slug: `boundary-${serverId}` });
    const attackers: Array<[name: string, expected: string]> = [
      ['SquidBotAIController_C_2145161476', 'ai'],
      ['AIController_C_7', 'ai'],
      ['SquidBotAIController_C_abc', 'unknown'],
      ['SquidBotAIController_C_', 'unknown'],
      ['SquidBotAIController_C_123_x', 'unknown'],
      ['SquidBotAIController_C_12x', 'unknown'],
      ['Foo_AIControllerBar_C_5', 'unknown'],
      ['AIController_C_5_Spectator', 'unknown'],
      ['BP_PlayerController_C_2130401015', 'unknown'],
    ];
    const parsed: CombatRecordCommand[] = [];
    const ingestor = new LogIngestor({
      serverId,
      beaconPort: 15000,
      onCombat: (command) => parsed.push(command),
    });
    attackers.forEach(([name], index) => {
      ingestor.ingest(
        die(
          index + 1,
          `V${index}`,
          `${name} (Online IDs: INVALID | Contoller ID: ${name})`,
          'BP_Soldier_RU_Medic',
        ),
      );
    });
    await recordCombatBatch(
      db,
      null,
      parsed.map((command) => ({ type: 'combat' as const, command })),
      { lookups: new CombatLookups() },
    );
    const live = await causeKinds(serverId);
    expect(live).toEqual(attackers.map(([, expected]) => expected));

    await sql`UPDATE events SET payload = payload - 'cause_kind' WHERE kind = 'combat_death' AND server_id = ${serverId}`;
    await sql.unsafe(await stepHStatement());

    expect(await causeKinds(serverId)).toEqual(live);
  });
});
