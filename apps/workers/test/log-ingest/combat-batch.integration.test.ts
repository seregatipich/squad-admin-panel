/**
 * Combat ingest write path against a real database: a damage line used to cost
 * a roster GET, up to six player lookups, a match lookup and its own
 * transaction with two inserts and one or two stat upserts. These tests pin
 * what batching must not change (recorded rows, aggregates, idempotency, the
 * order of results and live frames, isolation of one bad line) and count the
 * statements and Redis commands per line before (`handleCombat` per line, no
 * shared caches) and after (one `flushCombatLines` batch with shared caches).
 */
import { randomBytes } from 'node:crypto';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import {
  combatEvents,
  events,
  matches,
  players,
  playerVehicleStats,
  playerWeaponStats,
  servers,
} from '@squad/db/schema';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { CombatBatcher, flushCombatLines } from '../../src/log-ingest/combat/batcher.js';
import { CombatLookups } from '../../src/log-ingest/combat/lookups.js';
import {
  type CombatLine,
  handleCombat,
  LIVE_BUS_CHANNEL,
  recordCombatBatch,
} from '../../src/log-ingest/combat/store.js';
import { type CombatRecordCommand, parseCombat } from '../../src/log-ingest/parser/combat.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';

const DATABASE_URL = process.env.DATABASE_URL;

const statements: string[] = [];
let sql: postgres.Sql;
let db: DatabaseClient;

interface Crew {
  serverId: string;
  playerIds: string[];
  roster: Array<{
    eos_id: string;
    steam_id64: string;
    name: string;
    team_id: number;
  }>;
  /** Name, eos and steam of crew member `index`. */
  member(index: number): { name: string; eos: string; steam: string };
}

const crews: Crew[] = [];

/** Five attackers (team 1) and five victims (team 2) that exist in `players` and on the roster. */
async function seedCrew(): Promise<Crew> {
  const tag = randomBytes(4).toString('hex');
  const serverId = uuidv7();
  await db.insert(servers).values({
    id: serverId,
    displayName: 'Combat Batch Test Server',
    slug: `combat-batch-${tag}`,
  });
  const members = Array.from({ length: 10 }, (_, index) => ({
    id: uuidv7(),
    name: `${index < 5 ? 'Attacker' : 'Victim'}${index}${tag}`,
    eos: `${tag}${String(index).padStart(2, '0')}`.padEnd(32, 'c'),
    steam: String(76561198500000000n + BigInt(Number.parseInt(tag, 16) * 16 + index)),
    team: index < 5 ? 1 : 2,
  }));
  await db.insert(players).values(
    members.map((m) => ({
      id: m.id,
      eosId: m.eos,
      steamId64: BigInt(m.steam),
      canonicalName: m.name,
      canonicalNameNormalized: m.name.toLowerCase(),
    })),
  );
  const crew: Crew = {
    serverId,
    playerIds: members.map((m) => m.id),
    roster: members.map((m) => ({
      eos_id: m.eos,
      steam_id64: m.steam,
      name: m.name,
      team_id: m.team,
    })),
    member: (index) => ({
      name: members[index]?.name ?? '',
      eos: members[index]?.eos ?? '',
      steam: members[index]?.steam ?? '',
    }),
  };
  crews.push(crew);
  return crew;
}

function timestamp(second: number): string {
  const minutes = String(Math.floor(second / 60)).padStart(2, '0');
  const seconds = String(second % 60).padStart(2, '0');
  return `[2026.07.05-12.${minutes}.${seconds}:000]`;
}

/** A damage line from attacker `attackerIndex` (0-4) to victim `victimIndex` (5-9); the log names the victim without ids. */
function damageLine(crew: Crew, second: number, attackerIndex: number, victimIndex: number) {
  const attacker = crew.member(attackerIndex);
  const victim = crew.member(victimIndex);
  return `${timestamp(second)}[${1000 + second}]LogSquad: Player:${victim.name} ActualDamage=${10 + (second % 7)}.500000 from ${attacker.name} (Online IDs: EOS: ${attacker.eos} steam: ${attacker.steam} | Controller ID: BP_PlayerController_C_21474810${attackerIndex}) caused by BP_Projectile_762x54_C`;
}

function deathLine(crew: Crew, second: number, attackerIndex: number, victimIndex: number) {
  const attacker = crew.member(attackerIndex);
  const victim = crew.member(victimIndex);
  return `${timestamp(second)}[${1000 + second}]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:${victim.name} KillingDamage=-100.000000 from ${attacker.name} (Online IDs: EOS: ${attacker.eos} steam: ${attacker.steam} | Controller ID: BP_PlayerController_C_21474810${attackerIndex}) caused by BP_AK74_C`;
}

function lineOf(crew: Crew, raw: string): CombatLine {
  const parsed = parseLine(raw);
  const combat = parsed ? parseCombat(parsed) : null;
  if (!combat) throw new Error(`fixture did not parse: ${raw}`);
  return { type: 'combat', command: { ...combat, serverId: crew.serverId } };
}

/** 95 damage lines spread over five attackers and five victims, then five kills. */
function firefight(crew: Crew): CombatLine[] {
  const lines: CombatLine[] = [];
  for (let second = 0; second < 95; second++) {
    lines.push(lineOf(crew, damageLine(crew, second, second % 5, 5 + ((second * 3) % 5))));
  }
  for (let kill = 0; kill < 5; kill++) {
    lines.push(lineOf(crew, deathLine(crew, 95 + kill, kill, 5 + kill)));
  }
  return lines;
}

/** Redis stand-in that counts commands; the roster key serves the crew's roster. */
function countingRedis(crew: Crew) {
  const commands: string[] = [];
  const published: Array<{ channel: string; frame: Record<string, unknown> }> = [];
  return {
    commands,
    published,
    get: vi.fn(async (key: string) => {
      commands.push('GET');
      return key === `rcon:roster:${crew.serverId}`
        ? JSON.stringify({ server_id: crew.serverId, players: crew.roster })
        : null;
    }),
    publish: vi.fn(async (channel: string, message: string) => {
      commands.push('PUBLISH');
      published.push({ channel, frame: JSON.parse(message) });
      return 1;
    }),
  };
}

async function counts(crew: Crew) {
  const rows = await db.select().from(events).where(eq(events.serverId, crew.serverId));
  const typed = await db
    .select()
    .from(combatEvents)
    .where(eq(combatEvents.serverId, crew.serverId));
  return { events: rows.length, combatEvents: typed.length };
}

/** The dossier rows of a crew keyed by member index, so two crews can be compared. */
async function aggregatesOf(crew: Crew) {
  const rows = await db
    .select()
    .from(playerWeaponStats)
    .where(inArray(playerWeaponStats.playerId, crew.playerIds));
  return rows
    .map((row) => ({
      member: crew.playerIds.indexOf(row.playerId),
      weapon: row.weapon,
      kills: row.kills,
      teamkills: row.teamkills,
      shots: row.shotsEvents,
      damage: row.damage === null ? null : Number(row.damage),
    }))
    .sort((a, b) => a.member - b.member || a.weapon.localeCompare(b.weapon));
}

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, {
    max: 1,
    prepare: false,
    onnotice: () => undefined,
    debug: (_connection, query) => statements.push(query),
  });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

afterAll(async () => {
  if (!sql) return;
  for (const crew of crews) {
    await db.delete(combatEvents).where(eq(combatEvents.serverId, crew.serverId));
    await db.delete(events).where(eq(events.serverId, crew.serverId));
    await db.delete(matches).where(eq(matches.serverId, crew.serverId));
    await db.delete(playerVehicleStats).where(inArray(playerVehicleStats.playerId, crew.playerIds));
    await db.delete(playerWeaponStats).where(inArray(playerWeaponStats.playerId, crew.playerIds));
    await db.delete(players).where(inArray(players.id, crew.playerIds));
    await db.delete(servers).where(eq(servers.id, crew.serverId));
  }
  await sql.end({ timeout: 5 });
});

describeIfDb('combat batch recording', () => {
  it('records the same rows and aggregates as one line at a time, with one statement per table', async () => {
    const batchCrew = await seedCrew();
    const singleCrew = await seedCrew();

    const batchRedis = countingRedis(batchCrew);
    const batchResults = await recordCombatBatch(db, batchRedis, firefight(batchCrew), {
      lookups: new CombatLookups(),
    });
    const singleRedis = countingRedis(singleCrew);
    for (const line of firefight(singleCrew)) {
      await handleCombat(db, singleRedis, (line as { command: CombatRecordCommand }).command);
    }

    expect(batchResults.every((result) => result.inserted)).toBe(true);
    expect(await counts(batchCrew)).toEqual({ events: 100, combatEvents: 100 });
    expect(await counts(singleCrew)).toEqual({ events: 100, combatEvents: 100 });
    const batched = await aggregatesOf(batchCrew);
    expect(batched).toEqual(await aggregatesOf(singleCrew));
    // The comparison is not vacuous: damage and kills reached the dossier.
    expect(batched.reduce((sum, row) => sum + row.shots, 0)).toBe(95);
    expect(batched.reduce((sum, row) => sum + row.kills, 0)).toBe(5);
    expect(batchRedis.published).toHaveLength(100);
    expect(batchRedis.published.every((p) => p.channel === LIVE_BUS_CHANNEL)).toBe(true);
  }, 60_000);

  it('publishes the live frames in line order and results in line order', async () => {
    const crew = await seedCrew();
    const redis = countingRedis(crew);
    const lines = firefight(crew).slice(0, 20);

    const results = await recordCombatBatch(db, redis, lines, { lookups: new CombatLookups() });

    expect(results.map((r) => r.kind)).toEqual(
      lines.map((line) => (line as { command: CombatRecordCommand }).command.kind),
    );
    expect(
      redis.published.map((p) => (p.frame.data as { occurred_at: string }).occurred_at),
    ).toEqual(
      lines.map((line) =>
        new Date((line as { command: CombatRecordCommand }).command.ts).toISOString(),
      ),
    );
  });

  it('counts a replayed batch, and a line repeated inside a batch, only once', async () => {
    const crew = await seedCrew();
    const redis = countingRedis(crew);
    const lines = firefight(crew).slice(0, 30);

    await recordCombatBatch(db, redis, lines, { lookups: new CombatLookups() });
    const afterFirst = await aggregatesOf(crew);
    const replay = await recordCombatBatch(db, redis, [...lines, ...lines.slice(0, 5)], {
      lookups: new CombatLookups(),
    });

    expect(replay.every((result) => !result.inserted)).toBe(true);
    expect(await counts(crew)).toEqual({ events: 30, combatEvents: 30 });
    expect(await aggregatesOf(crew)).toEqual(afterFirst);
    expect(redis.published).toHaveLength(30);

    const crew2 = await seedCrew();
    const redis2 = countingRedis(crew2);
    const duplicated = firefight(crew2).slice(0, 4);
    const results = await recordCombatBatch(
      db,
      redis2,
      [...duplicated, duplicated[0] as CombatLine],
      {
        lookups: new CombatLookups(),
      },
    );
    expect(results.map((r) => r.inserted)).toEqual([true, true, true, true, false]);
    expect(await counts(crew2)).toEqual({ events: 4, combatEvents: 4 });
  });

  it('records only the new lines of a partly replayed batch', async () => {
    const crew = await seedCrew();
    const redis = countingRedis(crew);
    const lines = firefight(crew).slice(0, 10);
    await recordCombatBatch(db, redis, lines.slice(0, 4), { lookups: new CombatLookups() });

    const results = await recordCombatBatch(db, redis, lines, { lookups: new CombatLookups() });

    expect(results.map((r) => r.inserted)).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(await counts(crew)).toEqual({ events: 10, combatEvents: 10 });
    const shots = (await aggregatesOf(crew)).reduce((sum, row) => sum + row.shots, 0);
    expect(shots).toBe(10);
  });

  it('keeps a bad line from costing the rest of its batch', async () => {
    const crew = await seedCrew();
    const redis = countingRedis(crew);
    const good = firefight(crew).slice(0, 6);
    // A server the database does not know violates the events foreign key.
    const orphan: CombatLine = {
      type: 'combat',
      command: {
        ...(good[0] as { command: CombatRecordCommand }).command,
        serverId: uuidv7(),
        tick: 9999,
      },
    };
    const onLineError = vi.fn();

    await flushCombatLines([...good.slice(0, 3), orphan, ...good.slice(3)], {
      db,
      redis,
      lookups: new CombatLookups(),
      onLineError,
      onPublishError: vi.fn(),
    });

    expect(onLineError).toHaveBeenCalledTimes(1);
    expect(onLineError.mock.calls[0]?.[0]).toBe(orphan);
    expect(await counts(crew)).toEqual({ events: 6, combatEvents: 6 });
  });

  it('reports a failed live publish without undoing the recorded events', async () => {
    const crew = await seedCrew();
    const redis = countingRedis(crew);
    redis.publish.mockRejectedValueOnce(new Error('redis down'));
    const onPublishError = vi.fn();

    await recordCombatBatch(db, redis, firefight(crew).slice(0, 3), {
      lookups: new CombatLookups(),
      onPublishError,
    });

    expect(onPublishError).toHaveBeenCalledTimes(1);
    expect(await counts(crew)).toEqual({ events: 3, combatEvents: 3 });
    expect(redis.published).toHaveLength(2);
  });

  it('records every line handed to a batcher, in batches, and resolves their promises', async () => {
    const crew = await seedCrew();
    const redis = countingRedis(crew);
    const lookups = new CombatLookups();
    const batchSizes: number[] = [];
    const batcher = new CombatBatcher({
      flush: async (lines) => {
        batchSizes.push(lines.length);
        await flushCombatLines(lines, {
          db,
          redis,
          lookups,
          onLineError: (_line, err) => {
            throw err;
          },
          onPublishError: (err) => {
            throw err;
          },
        });
      },
      onDrop: (queued) => {
        throw new Error(`dropped at ${queued}`);
      },
      onFlushError: (err) => {
        throw err;
      },
      maxBatch: 10,
      maxWaitMs: 20,
    });

    await Promise.all(firefight(crew).map((line) => batcher.add(line)));

    expect(await counts(crew)).toEqual({ events: 100, combatEvents: 100 });
    expect(batchSizes.reduce((sum, size) => sum + size, 0)).toBe(100);
    expect(Math.max(...batchSizes)).toBeLessThanOrEqual(10);
    expect(redis.published).toHaveLength(100);
  });

  it('binds lines to a match that opened after earlier lines were cached, once the cache is invalidated', async () => {
    const crew = await seedCrew();
    const redis = countingRedis(crew);
    const lookups = new CombatLookups();
    const [first, second] = firefight(crew);

    const [before] = await recordCombatBatch(db, redis, [first as CombatLine], { lookups });
    const matchId = uuidv7();
    await db.insert(matches).values({
      id: matchId,
      serverId: crew.serverId,
      startedAt: new Date('2026-07-05T11:00:00.000Z'),
      endedAt: null,
    });
    lookups.invalidateMatch(crew.serverId);
    const [after] = await recordCombatBatch(db, redis, [second as CombatLine], { lookups });

    expect((before as { matchId: string | null }).matchId).toBeNull();
    expect((after as { matchId: string | null }).matchId).toBe(matchId);
  });

  it('statements and Redis commands per damage line: per-line handling vs one batch', async () => {
    const before = await seedCrew();
    const beforeRedis = countingRedis(before);
    const damageOnly = (crew: Crew) => firefight(crew).slice(0, 95);

    statements.length = 0;
    for (const line of damageOnly(before)) {
      await handleCombat(db, beforeRedis, (line as { command: CombatRecordCommand }).command);
    }
    const statementsBefore = statements.length;
    const redisBefore = beforeRedis.commands.length;

    const after = await seedCrew();
    const afterRedis = countingRedis(after);
    statements.length = 0;
    await flushCombatLines(damageOnly(after), {
      db,
      redis: afterRedis,
      lookups: new CombatLookups(),
      onLineError: (_line, err) => {
        throw err;
      },
      onPublishError: (err) => {
        throw err;
      },
    });
    const statementsAfter = statements.length;
    const redisAfter = afterRedis.commands.length;

    console.info(
      `95 damage lines: ${statementsBefore} statements and ${redisBefore} Redis commands one line at a time; ` +
        `${statementsAfter} statements and ${redisAfter} Redis commands as one batch`,
    );
    // Before: BEGIN + 2 inserts + 2 upserts + COMMIT per line, plus identity and match lookups.
    expect(statementsBefore).toBeGreaterThan(95 * 6);
    expect(redisBefore).toBe(95 * 2);
    // After: BEGIN, events insert, combat_events insert, one upsert per
    // (attacker, weapon), COMMIT, and a handful of cached lookups.
    expect(statementsAfter).toBeLessThanOrEqual(25);
    expect(redisAfter).toBe(1 + 95);
  }, 60_000);
});
