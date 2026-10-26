/**
 * Regression for #184 and #195: the `Die()` line of a downed player names the victim's own pawn
 * class after `caused by` (public real lines: `... caused by BP_Soldier_RU_Medic_C_2130417755`), so
 * kills were credited to `BP_Soldier_*` instead of the weapon on the preceding `Wound()` line. These
 * tests run raw lines through `LogIngestor` and the real write path and read back what the dossier
 * and the combat log see.
 */
import { randomBytes } from 'node:crypto';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { combatEvents, events, players, playerWeaponStats, servers } from '@squad/db/schema';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { CombatBatcher, flushCombatLines } from '../../src/log-ingest/combat/batcher.js';
import { CombatLookups } from '../../src/log-ingest/combat/lookups.js';
import {
  type CombatLine,
  type CombatRedis,
  recordCombatBatch,
} from '../../src/log-ingest/combat/store.js';
import type { CombatRecordCommand } from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';

const DATABASE_URL = process.env.DATABASE_URL;

let sql: postgres.Sql;
let db: DatabaseClient;

interface Cast {
  serverId: string;
  playerIds: string[];
  alice: Member;
  bob: Member;
  victim: Member;
}

interface Member {
  name: string;
  eos: string;
  steam: string;
}

const casts: Cast[] = [];

async function seedCast(): Promise<Cast> {
  const tag = randomBytes(4).toString('hex');
  const serverId = uuidv7();
  await db.insert(servers).values({
    id: serverId,
    displayName: 'Bleed Out Test Server',
    slug: `bleed-out-${tag}`,
  });
  const member = (index: number, label: string): Member & { id: string } => ({
    id: uuidv7(),
    name: `${label}${tag}`,
    eos: `${tag}${String(index).padStart(2, '0')}`.padEnd(32, 'd'),
    steam: String(76561198600000000n + BigInt(Number.parseInt(tag, 16) * 16 + index)),
  });
  const [alice, bob, victim] = [member(0, 'Alice'), member(1, 'Bob'), member(2, 'Victim')] as [
    Member & { id: string },
    Member & { id: string },
    Member & { id: string },
  ];
  await db.insert(players).values(
    [alice, bob, victim].map((m) => ({
      id: m.id,
      eosId: m.eos,
      steamId64: BigInt(m.steam),
      canonicalName: m.name,
      canonicalNameNormalized: m.name.toLowerCase(),
    })),
  );
  const cast = {
    serverId,
    playerIds: [alice.id, bob.id, victim.id],
    alice,
    bob,
    victim,
  };
  casts.push(cast);
  return cast;
}

function clock(second: number): string {
  const minutes = String(Math.floor(second / 60)).padStart(2, '0');
  const seconds = String(second % 60).padStart(2, '0');
  return `[2026.07.05-12.${minutes}.${seconds}:000][${1000 + second}]`;
}

function attackerSegment(attacker: Member): string {
  return `${attacker.name} (Online IDs: EOS: ${attacker.eos} steam: ${attacker.steam} | Contoller ID: BP_PlayerController_C_2131535015)`;
}

function wound(second: number, attacker: Member, victim: Member, weapon: string, damage = 42) {
  return `${clock(second)}LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player:${victim.name} KillingDamage=-${damage}.000000 from ${attackerSegment(attacker)} caused by ${weapon}_C_2140000001`;
}

function die(second: number, attacker: Member, victim: Member, cause: string) {
  return `${clock(second)}LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:${victim.name} KillingDamage=-300.000000 from ${attackerSegment(attacker)} caused by ${cause}_C_2130417755`;
}

function damage(second: number, attacker: Member, victim: Member, weapon: string) {
  return `${clock(second)}LogSquad: Player:${victim.name} ActualDamage=12.500000 from ${attackerSegment(attacker)}caused by ${weapon}_C_2140000001`;
}

function revive(second: number, medic: Member, revived: Member) {
  return `${clock(second)}LogSquad: ${medic.name} (Online IDs: EOS: ${medic.eos} steam: ${medic.steam}) has revived ${revived.name} (Online IDs: EOS: ${revived.eos} steam: ${revived.steam}).`;
}

/** Feeds raw lines through one ingestor and returns the commands the worker would queue. */
function parseThroughIngestor(cast: Cast, lines: string[]): CombatRecordCommand[] {
  const commands: CombatRecordCommand[] = [];
  const ingestor = new LogIngestor({
    serverId: cast.serverId,
    beaconPort: 15000,
    onCombat: (command) => commands.push(command),
  });
  for (const line of lines) ingestor.ingest(line);
  return commands;
}

/** A roster that puts every given member on the same team, as `worker-rcon` publishes it. */
function rosterRedis(cast: Cast, members: Member[]): CombatRedis {
  const roster = JSON.stringify({
    server_id: cast.serverId,
    players: members.map((m) => ({
      eos_id: m.eos,
      steam_id64: m.steam,
      name: m.name,
      team_id: 1,
    })),
  });
  return {
    get: async (key: string) => (key === `rcon:roster:${cast.serverId}` ? roster : null),
    publish: async () => 1,
  };
}

/** Feeds raw lines through one ingestor and records the resulting commands like the worker does. */
async function ingest(
  cast: Cast,
  lines: string[],
  redis: CombatRedis | null = null,
): Promise<CombatRecordCommand[]> {
  const commands = parseThroughIngestor(cast, lines);
  await recordCombatBatch(
    db,
    redis,
    commands.map((command) => ({ type: 'combat' as const, command })),
    { lookups: new CombatLookups() },
  );
  return commands;
}

async function deathRows(cast: Cast) {
  return db
    .select()
    .from(combatEvents)
    .where(and(eq(combatEvents.serverId, cast.serverId), eq(combatEvents.eventType, 'death')))
    .orderBy(asc(combatEvents.occurredAt));
}

async function killsOf(playerId: string) {
  const rows = await db
    .select()
    .from(playerWeaponStats)
    .where(eq(playerWeaponStats.playerId, playerId));
  return Object.fromEntries(rows.map((row) => [row.weapon, row.kills]));
}

beforeAll(() => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, prepare: false, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

afterAll(async () => {
  if (!sql) return;
  for (const cast of casts) {
    await db.delete(combatEvents).where(eq(combatEvents.serverId, cast.serverId));
    await db.delete(events).where(eq(events.serverId, cast.serverId));
    await db.delete(playerWeaponStats).where(inArray(playerWeaponStats.playerId, cast.playerIds));
    await db.delete(players).where(inArray(players.id, cast.playerIds));
    await db.delete(servers).where(eq(servers.id, cast.serverId));
  }
  await sql.end({ timeout: 5 });
});

describeIfDb('a kill resolved to the weapon that downed the victim (#184)', () => {
  it('credits the kill to the wound weapon, not to the victim pawn', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    const [death] = await deathRows(cast);
    expect(death?.weapon).toBe('BP_AK74M');
    expect(await killsOf(cast.playerIds[0] as string)).toEqual({ BP_AK74M: 1 });
  });

  it('keeps the raw cause in the events payload so the change is reversible', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    const [row] = await db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.serverId, cast.serverId), eq(events.kind, 'combat_death')));
    expect(row?.payload).toMatchObject({ weapon: 'BP_AK74M', cause: 'BP_Soldier_RU_Medic' });
  });

  it('does not borrow the wound of a different attacker', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.bob, cast.victim, 'BP_M4'),
      die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    const [death] = await deathRows(cast);
    expect(death?.weapon).toBe('BP_Soldier_RU_Medic');
    expect(await killsOf(cast.playerIds[0] as string)).toEqual({ BP_Soldier_RU_Medic: 1 });
  });

  it('does not attribute a death after the victim was revived', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      revive(5, cast.bob, cast.victim),
      die(60, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    const [death] = await deathRows(cast);
    expect(death?.weapon).toBe('BP_Soldier_RU_Medic');
  });

  it('keeps the raw cause when the wound is older than the window', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      die(1 + 301, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_Soldier_RU_Medic');
  });

  it('counts a kill with no wound on record and keeps the raw cause', async () => {
    const cast = await seedCast();

    await ingest(cast, [die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic')]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_Soldier_RU_Medic');
    expect(await killsOf(cast.playerIds[0] as string)).toEqual({ BP_Soldier_RU_Medic: 1 });
  });

  it('leaves a death caused by a real weapon untouched', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      die(11, cast.alice, cast.victim, 'BP_M67Frag'),
    ]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_M67Frag');
  });

  it('resolves a victim whose name differs in case and spacing between the two lines', async () => {
    const cast = await seedCast();
    const spaced = { ...cast.victim, name: ` ${cast.victim.name.toUpperCase()}` };

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      die(11, cast.alice, spaced, 'BP_Soldier_RU_Medic'),
    ]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_AK74M');
  });

  it('never borrows a pawn class from a pawn-cause wound', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_Soldier_RU_Medic', 0),
      die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_Soldier_RU_Medic');
  });

  it('is a no-op on replay: the event id is built from the raw cause', async () => {
    const cast = await seedCast();
    const lines = [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ];

    await ingest(cast, lines);
    await ingest(cast, lines);

    expect(await deathRows(cast)).toHaveLength(1);
    expect(await killsOf(cast.playerIds[0] as string)).toEqual({ BP_AK74M: 1 });
  });
});

describeIfDb('which hit a bleed-out is credited to (#184)', () => {
  it('credits the killer when someone else wounded the victim in between', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      wound(5, cast.bob, cast.victim, 'BP_M4'),
      die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_AK74M');
  });

  it('credits the wound that downed the victim, not damage dealt to the downed victim', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_AK74M'),
      damage(8, cast.alice, cast.victim, 'BP_Glock17'),
      die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_AK74M');
    expect(await killsOf(cast.playerIds[0] as string)).toEqual({ BP_AK74M: 1, BP_Glock17: 0 });
  });

  it('credits the damage of the killer dealt before someone else downed the victim', async () => {
    const cast = await seedCast();

    await ingest(cast, [
      damage(1, cast.alice, cast.victim, 'BP_Glock17'),
      wound(3, cast.bob, cast.victim, 'BP_M4'),
      damage(8, cast.alice, cast.victim, 'BP_AK74M'),
      die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
    ]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_Glock17');
  });

  it('keeps the teamkill flag and credits the teamkill to the wound weapon', async () => {
    const cast = await seedCast();
    const redis = rosterRedis(cast, [cast.alice, cast.victim]);

    await ingest(
      cast,
      [
        wound(1, cast.alice, cast.victim, 'BP_AK74M'),
        die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic'),
      ],
      redis,
    );

    const [death] = await deathRows(cast);
    expect(death?.isTeamkill).toBe(true);
    expect(death?.weapon).toBe('BP_AK74M');
    const [stats] = await db
      .select()
      .from(playerWeaponStats)
      .where(eq(playerWeaponStats.playerId, cast.playerIds[0] as string));
    expect(stats).toMatchObject({ weapon: 'BP_AK74M', kills: 0, teamkills: 1 });
  });

  it('keeps the raw cause and still counts the kill when the ingestor is new after the wound', async () => {
    const cast = await seedCast();

    await ingest(cast, [wound(1, cast.alice, cast.victim, 'BP_AK74M')]);
    await ingest(cast, [die(11, cast.alice, cast.victim, 'BP_Soldier_RU_Medic')]);

    expect((await deathRows(cast))[0]?.weapon).toBe('BP_Soldier_RU_Medic');
    expect(await killsOf(cast.playerIds[0] as string)).toEqual({ BP_Soldier_RU_Medic: 1 });
  });
});

describeIfDb('the resolved weapon does not depend on how the batcher cuts the lines (#184)', () => {
  /** Runs the lines through the ingestor and a real batcher, then returns the stored death weapon. */
  async function deathWeaponThroughBatcher(
    cast: Cast,
    lines: string[],
    options: { maxBatch: number; maxQueuedDamage: number },
  ): Promise<{ weapon: string | null | undefined; dropped: number }> {
    const lookups = new CombatLookups();
    let dropped = 0;
    const batcher = new CombatBatcher({
      ...options,
      maxWaitMs: 5,
      flush: (batch) =>
        flushCombatLines(batch, {
          db,
          redis: null,
          lookups,
          onLineError: (_line, err) => {
            throw err;
          },
          onPublishError: () => undefined,
        }),
      onDrop: () => {
        dropped++;
      },
      onFlushError: (err) => {
        throw err;
      },
    });
    const added = parseThroughIngestor(cast, lines).map((command) =>
      batcher.add({ type: 'combat', command } satisfies CombatLine),
    );
    await Promise.all(added);
    return { weapon: (await deathRows(cast))[0]?.weapon, dropped };
  }

  const lines = (cast: Cast) => [
    damage(0, cast.bob, cast.victim, 'BP_M4'),
    wound(1, cast.alice, cast.victim, 'BP_AK74M'),
    damage(4, cast.alice, cast.victim, 'BP_Glock17'),
    die(11, cast.bob, cast.victim, 'BP_Soldier_RU_Medic'),
  ];

  it('gives the same weapon when every line is its own batch', async () => {
    const cast = await seedCast();

    const result = await deathWeaponThroughBatcher(cast, lines(cast), {
      maxBatch: 1,
      maxQueuedDamage: 500,
    });

    expect(result).toEqual({ weapon: 'BP_M4', dropped: 0 });
  });

  it('gives the same weapon when the batcher sheds the damage lines before they are stored', async () => {
    const cast = await seedCast();

    const result = await deathWeaponThroughBatcher(cast, lines(cast), {
      maxBatch: 100,
      maxQueuedDamage: 1,
    });

    expect(result.dropped).toBeGreaterThan(0);
    expect(result.weapon).toBe('BP_M4');
  });
});

describeIfDb('an attacker-less death names its cause (#195 b)', () => {
  const nullptrDie = (second: number, victim: Member, cause: string) =>
    `${clock(second)}LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:${victim.name} KillingDamage=-300.000000 from nullptr (Online IDs: INVALID | Contoller ID: None) caused by ${cause}_C_2143572153`;
  const botDie = (second: number, victim: Member) =>
    `${clock(second)}LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:${victim.name} KillingDamage=-300.000000 from SquidBotAIController_C_2145161476 (Online IDs: INVALID | Contoller ID: SquidBotAIController_C_2145161476) caused by BP_Soldier_RU_Medic_C_2143572153`;

  async function causeKinds(cast: Cast): Promise<unknown[]> {
    const rows = await db
      .select({ payload: events.payload })
      .from(events)
      .where(and(eq(events.serverId, cast.serverId), eq(events.kind, 'combat_death')))
      .orderBy(asc(events.occurredAt));
    return rows.map((row) => (row.payload as { cause_kind?: string }).cause_kind);
  }

  it('records a nullptr death caused by the victim pawn as a bleed-out and credits nobody', async () => {
    const cast = await seedCast();

    await ingest(cast, [nullptrDie(11, cast.victim, 'BP_Soldier_RU_Medic')]);

    expect(await causeKinds(cast)).toEqual(['bleedout']);
    const [death] = await deathRows(cast);
    expect(death?.attackerPlayerId).toBeNull();
  });

  it('records a nullptr death caused by the world as world', async () => {
    const cast = await seedCast();

    await ingest(cast, [nullptrDie(11, cast.victim, 'CPV_Burning')]);

    expect(await causeKinds(cast)).toEqual(['world']);
  });

  it('records a death from an AI controller as ai, not as an unresolved player', async () => {
    const cast = await seedCast();

    await ingest(cast, [botDie(11, cast.victim)]);

    expect(await causeKinds(cast)).toEqual(['ai']);
  });

  it('records a death by a player as player', async () => {
    const cast = await seedCast();

    await ingest(cast, [die(11, cast.alice, cast.victim, 'BP_M67Frag')]);

    expect(await causeKinds(cast)).toEqual(['player']);
  });
});

describeIfDb('a wound caused by a pawn class is not a weapon wound (#195)', () => {
  it('records no weapon and no teamkill for a zero-damage pawn wound', async () => {
    const cast = await seedCast();

    const [command] = await ingest(cast, [
      wound(1, cast.alice, cast.victim, 'BP_Soldier_RU_Medic', 0),
    ]);

    const rows = await db
      .select()
      .from(combatEvents)
      .where(and(eq(combatEvents.serverId, cast.serverId), eq(combatEvents.eventType, 'wound')));
    expect(command?.weapon).toBe('BP_Soldier_RU_Medic');
    expect(rows[0]?.weapon).toBeNull();
    expect(rows[0]?.isTeamkill).toBe(false);
  });
});
