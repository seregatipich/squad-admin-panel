/**
 * The backfill of old deaths (`backfillBleedOutWeapons`, packages/db) and live ingest (`WoundTracker`)
 * implement one rule in two places, SQL and TypeScript. These tests run the same raw log lines both
 * ways, on a private database: through the current ingestor, and through an ingestor that never
 * resolves a weapon (the release before #184) followed by the backfill. Every scenario must end with
 * the same weapon on every death.
 */
import { randomBytes } from 'node:crypto';
import { BLEED_OUT_WINDOW_SECONDS, backfillBleedOutWeapons, type DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import { combatEvents, players, servers } from '@squad/db/schema';
import type { EventEnvelope } from '@squad/shared-types';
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
import { persistEventEnvelope } from '../../src/log-ingest/event-store.js';
import {
  DEFAULT_SEED_ONLINE_THRESHOLD,
  handleMatchCommand,
} from '../../src/log-ingest/match/store.js';
import type { CombatRecordCommand } from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import type { MatchCommand } from '../../src/log-ingest/parser/match.js';
import { WOUND_ATTRIBUTION_WINDOW_MS } from '../../src/log-ingest/parser/wounds.js';

const DATABASE_URL = process.env.DATABASE_URL;
const PAWN = 'BP_Soldier_RU_Medic';

let database: IsolatedPackageTestDatabase | undefined;
let sql: postgres.Sql;
let db: DatabaseClient;

interface Member {
  name: string;
  eos: string;
  steam: string;
}

let memberCounter = 0;

/** A player the log can name; `known` rows exist in `players`, the others only appear by name. */
async function member(label: string, known: boolean): Promise<Member> {
  const tag = randomBytes(3).toString('hex');
  const index = ++memberCounter;
  const result = {
    name: `${label}${tag}`,
    eos: `${tag}${String(index).padStart(4, '0')}`.padEnd(32, 'e'),
    steam: String(76561198700000000n + BigInt(index)),
  };
  if (known) {
    await db.insert(players).values({
      id: uuidv7(),
      eosId: result.eos,
      steamId64: BigInt(result.steam),
      canonicalName: result.name,
      canonicalNameNormalized: result.name.toLowerCase(),
    });
  }
  return result;
}

function clock(second: number): string {
  const hours = 12 + Math.floor(second / 3600);
  const minutes = String(Math.floor((second % 3600) / 60)).padStart(2, '0');
  const seconds = String(second % 60).padStart(2, '0');
  return `[2026.07.05-${hours}.${minutes}.${seconds}:000][${1000 + second}]`;
}

const segment = (m: Member) =>
  `${m.name} (Online IDs: EOS: ${m.eos} steam: ${m.steam} | Contoller ID: BP_PlayerController_C_1)`;

const wound = (second: number, by: Member, victim: Member, weapon: string) =>
  `${clock(second)}LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player:${victim.name} KillingDamage=-42.000000 from ${segment(by)} caused by ${weapon}_C_2140000001`;

const damage = (second: number, by: Member, victim: Member, weapon: string) =>
  `${clock(second)}LogSquad: Player:${victim.name} ActualDamage=12.500000 from ${segment(by)}caused by ${weapon}_C_2140000001`;

const die = (second: number, by: Member, victim: Member, cause: string) =>
  `${clock(second)}LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:${victim.name} KillingDamage=-300.000000 from ${segment(by)} caused by ${cause}_C_2130417755`;

const revive = (second: number, medic: Member, revived: Member) =>
  `${clock(second)}LogSquad: ${medic.name} (Online IDs: EOS: ${medic.eos} steam: ${medic.steam}) has revived ${revived.name} (Online IDs: EOS: ${revived.eos} steam: ${revived.steam}).`;

const worldChange = (second: number) =>
  `${clock(second)}LogWorld: Bringing World /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1 up for play (max tick rate 50) at 2026.07.05`;

const roundStarts = (second: number) =>
  `${clock(second)}LogGameMode: Match State Changed from WaitingToStart to InProgress`;

const roundEnds = (second: number) =>
  `${clock(second)}LogGameMode: Match State Changed from InProgress to WaitingPostMatch`;

const serverExit = (second: number) =>
  `${clock(second)}LogCore: FUnixPlatformMisc::RequestExit(bForce=false, ReturnCode=0)`;

interface Scenario {
  label: string;
  /** Whether the victim has a `players` row; without one the death can only be paired by name. */
  victimKnown: boolean;
  lines: (a: Member, b: Member, v: Member) => string[];
  /** Seconds of the lines whose victim id the roster lag leaves empty in the old release's rows. */
  lagged?: number[];
}

const scenarios: Scenario[] = [
  {
    label: 'a plain bleed-out',
    victimKnown: true,
    lines: (a, _b, v) => [wound(1, a, v, 'BP_AK74M'), die(11, a, v, PAWN)],
  },
  {
    label: 'a damage line after the wound',
    victimKnown: true,
    lines: (a, _b, v) => [
      wound(1, a, v, 'BP_AK74M'),
      damage(5, a, v, 'BP_Glock17'),
      die(11, a, v, PAWN),
    ],
  },
  {
    label: 'a damage line of the killer before someone else downed the victim',
    victimKnown: true,
    lines: (a, b, v) => [
      damage(1, a, v, 'BP_Glock17'),
      wound(3, b, v, 'BP_M4'),
      damage(5, a, v, 'BP_AK74M'),
      die(11, a, v, PAWN),
    ],
  },
  {
    label: 'a damage line of the killer exactly at the end of the downing window',
    victimKnown: true,
    lines: (a, b, v) => [
      wound(1, b, v, 'BP_M4'),
      damage(1 + BLEED_OUT_WINDOW_SECONDS, a, v, 'BP_Glock17'),
      die(5 + BLEED_OUT_WINDOW_SECONDS, a, v, PAWN),
    ],
  },
  {
    label: 'a damage line of the killer after the downing window has passed',
    victimKnown: true,
    lines: (a, b, v) => [
      wound(1, b, v, 'BP_M4'),
      damage(2 + BLEED_OUT_WINDOW_SECONDS, a, v, 'BP_Glock17'),
      die(6 + BLEED_OUT_WINDOW_SECONDS, a, v, PAWN),
    ],
  },
  {
    label: 'a damage line of the killer after a revive',
    victimKnown: true,
    lines: (a, b, v) => [
      wound(1, b, v, 'BP_M4'),
      revive(5, b, v),
      damage(8, a, v, 'BP_Glock17'),
      die(12, a, v, PAWN),
    ],
  },
  {
    label: 'a damage line after a wound caused by a pawn class',
    victimKnown: true,
    lines: (a, _b, v) => [wound(1, a, v, PAWN), damage(5, a, v, 'BP_Glock17'), die(11, a, v, PAWN)],
  },
  {
    label: 'a damage line of the killer after a wound of a victim the panel does not know',
    victimKnown: false,
    lines: (a, _b, v) => [
      wound(1, a, v, 'BP_AK74M'),
      damage(5, a, v, 'BP_Glock17'),
      die(11, a, v, PAWN),
    ],
  },
  {
    label: 'a self-inflicted wound and death',
    victimKnown: true,
    lines: (_a, _b, v) => [wound(1, v, v, 'BP_M67Frag'), die(11, v, v, PAWN)],
  },
  {
    label: 'a wound of the killer hidden behind a later wound of someone else',
    victimKnown: true,
    lines: (a, b, v) => [wound(1, a, v, 'BP_AK74M'), wound(4, b, v, 'BP_M4'), die(11, a, v, PAWN)],
  },
  {
    label: 'a death by someone who did not hit the victim',
    victimKnown: true,
    lines: (a, b, v) => [wound(1, b, v, 'BP_M4'), die(11, a, v, PAWN)],
  },
  {
    label: 'a revive between wound and death',
    victimKnown: true,
    lines: (a, b, v) => [wound(1, a, v, 'BP_AK74M'), revive(5, b, v), die(60, a, v, PAWN)],
  },
  {
    label: 'a wound exactly at the end of the window',
    victimKnown: true,
    lines: (a, _b, v) => [
      wound(1, a, v, 'BP_AK74M'),
      die(1 + BLEED_OUT_WINDOW_SECONDS, a, v, PAWN),
    ],
  },
  {
    label: 'a wound just outside the window',
    victimKnown: true,
    lines: (a, _b, v) => [
      wound(1, a, v, 'BP_AK74M'),
      die(2 + BLEED_OUT_WINDOW_SECONDS, a, v, PAWN),
    ],
  },
  {
    label: 'a victim the panel does not know',
    victimKnown: false,
    lines: (a, _b, v) => [wound(1, a, v, 'BP_AK74M'), die(11, a, v, PAWN)],
  },
  {
    label: 'an earlier death of the victim by a real weapon',
    victimKnown: true,
    lines: (a, _b, v) => [
      wound(1, a, v, 'BP_AK74M'),
      die(5, a, v, 'BP_M67Frag'),
      die(20, a, v, PAWN),
    ],
  },
  {
    label: 'a wound that is itself caused by a pawn class',
    victimKnown: true,
    lines: (a, _b, v) => [wound(1, a, v, PAWN), die(11, a, v, PAWN)],
  },
  {
    label: 'a world change between the wound and the death',
    victimKnown: true,
    lines: (a, _b, v) => [
      wound(10, a, v, 'BP_AK74M'),
      worldChange(30),
      roundStarts(31),
      die(120, a, v, PAWN),
    ],
  },
  {
    label: 'a world change before the wound',
    victimKnown: true,
    lines: (a, _b, v) => [
      worldChange(0),
      roundStarts(1),
      wound(10, a, v, 'BP_AK74M'),
      die(120, a, v, PAWN),
    ],
  },
  {
    label: 'a world change between the wound and the death of a victim the panel does not know',
    victimKnown: false,
    lines: (a, _b, v) => [
      wound(10, a, v, 'BP_AK74M'),
      worldChange(30),
      roundStarts(31),
      die(120, a, v, PAWN),
    ],
  },
  {
    label: 'a server exit between the wound and the death',
    victimKnown: true,
    lines: (a, _b, v) => [wound(10, a, v, 'BP_AK74M'), serverExit(30), die(120, a, v, PAWN)],
  },
  {
    label: 'a world change in the middle of a round',
    victimKnown: true,
    lines: (a, _b, v) => [
      roundStarts(0),
      wound(10, a, v, 'BP_AK74M'),
      worldChange(30),
      roundStarts(31),
      die(120, a, v, PAWN),
    ],
  },
  {
    label: 'the end of a round without a world change',
    victimKnown: true,
    lines: (a, _b, v) => [
      roundStarts(0),
      wound(10, a, v, 'BP_AK74M'),
      roundEnds(30),
      die(120, a, v, PAWN),
    ],
  },
  {
    label: 'damage after a world change that wiped the downing wound',
    victimKnown: true,
    lines: (a, b, v) => [
      wound(0, b, v, 'BP_M4'),
      worldChange(30),
      roundStarts(31),
      damage(60, a, v, 'BP_Glock17'),
      die(80, a, v, PAWN),
    ],
  },
  {
    label: 'a damage line, a wound without a victim id and a death (roster lag)',
    victimKnown: true,
    lines: (a, _b, v) => [
      damage(0, a, v, 'BP_Glock17'),
      wound(5, a, v, 'BP_AK74M'),
      die(20, a, v, PAWN),
    ],
    lagged: [5],
  },
  {
    label: 'a downing wound without a victim id and damage after it (roster lag)',
    victimKnown: true,
    lines: (a, b, v) => [
      wound(0, b, v, 'BP_M4'),
      damage(3, a, v, 'BP_Glock17'),
      die(20, a, v, PAWN),
    ],
    lagged: [0],
  },
  {
    label: 'a revive without a victim id between the wound and the death (roster lag)',
    victimKnown: true,
    lines: (a, b, v) => [wound(0, a, v, 'BP_AK74M'), revive(5, b, v), die(60, a, v, PAWN)],
    lagged: [5],
  },
  {
    label: 'two bleed-outs of one victim in a row',
    victimKnown: true,
    lines: (a, _b, v) => [
      wound(1, a, v, 'BP_AK74M'),
      die(11, a, v, PAWN),
      wound(30, a, v, 'BP_M4'),
      die(40, a, v, PAWN),
    ],
  },
];

/** A small seeded generator (mulberry32), so a failing scenario reproduces from its number. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const RANDOM_SCENARIOS = 300;
const GAPS_SECONDS = [1, 1, 2, 3, 5, 10, 30, 60, 120, 298, 299, 300, 301, 302];
const WEAPONS = ['BP_AK74M', 'BP_M4', 'BP_Glock17', 'BP_M67Frag', 'BP_RPG7'];

interface RandomScenario {
  label: string;
  victimKnown: boolean;
  lines: string[];
  lagged: number[];
}

/**
 * One random timeline of a victim and three attackers: hits, revives, deaths, world changes,
 * server exits and round ends, ending with a bleed-out. Every line has a second of its own, so no
 * two lines tie (a tie is a documented difference), and a world change is followed by the start of
 * its round one second later (the one case the repair document names as different).
 */
function randomScenario(
  index: number,
  [a, b, c]: [Member, Member, Member],
  known: Member,
  unknown: Member,
): RandomScenario {
  const random = seededRandom(index + 1);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const victimKnown = random() < 0.7;
  const v = victimKnown ? known : unknown;
  const attackers: Member[] = victimKnown ? [a, b, c, v] : [a, b, c];
  const lines: string[] = [];
  const lagged: number[] = [];
  const lag = (second: number) => {
    if (random() < 0.25) lagged.push(second);
  };
  let second = 0;
  if (random() < 0.5) {
    lines.push(roundStarts(second));
  }
  const steps = 2 + Math.floor(random() * 9);
  for (let step = 0; step <= steps; step++) {
    second += pick(GAPS_SECONDS);
    const by = pick(attackers);
    const roll = random() * 100;
    if (step === steps) {
      lines.push(die(second, by, v, PAWN));
      lag(second);
    } else if (roll < 25) {
      lines.push(wound(second, by, v, random() < 0.1 ? PAWN : pick(WEAPONS)));
      lag(second);
    } else if (roll < 50) {
      lines.push(damage(second, by, v, pick(WEAPONS)));
      lag(second);
    } else if (roll < 58) {
      lines.push(revive(second, pick([a, b, c]), v));
      lag(second);
    } else if (roll < 64) {
      lines.push(die(second, by, v, pick(WEAPONS)));
      lag(second);
    } else if (roll < 84) {
      lines.push(die(second, by, v, PAWN));
      lag(second);
    } else if (roll < 92) {
      lines.push(worldChange(second), roundStarts(second + 1));
      second += 1;
    } else if (roll < 96) {
      lines.push(serverExit(second));
    } else {
      lines.push(roundEnds(second));
    }
  }
  return { label: `random scenario ${index}`, victimKnown, lines, lagged };
}

interface Run {
  combat: CombatRecordCommand[];
  matches: MatchCommand[];
  envelopes: EventEnvelope[];
}

function ingest(serverId: string, lines: string[]): Run {
  const run: Run = { combat: [], matches: [], envelopes: [] };
  const ingestor = new LogIngestor({
    serverId,
    beaconPort: 15000,
    onCombat: (command) => run.combat.push(command),
    onMatch: (command) => run.matches.push(command),
  });
  for (const line of lines) run.envelopes.push(...ingestor.ingest(line));
  return run;
}

/**
 * Stores what the pipeline stores for the lines: the rounds, the events, then the combat rows.
 * The `old` release is the one before #184: it never resolves the weapon of a bleed-out.
 */
async function record(run: Run, release: 'current' | 'old'): Promise<void> {
  for (const command of run.matches) {
    await handleMatchCommand(db, null, command, { seedThreshold: DEFAULT_SEED_ONLINE_THRESHOLD });
  }
  for (const envelope of run.envelopes) await persistEventEnvelope(db, envelope);
  await recordCombatBatch(
    db,
    null,
    run.combat.map((command) => {
      const { resolvedWeapon: _resolved, ...unresolved } = command;
      return { type: 'combat' as const, command: release === 'old' ? unresolved : command };
    }),
    { lookups: new CombatLookups() },
  );
}

/**
 * Empties the victim id of the rows logged at `seconds`, as the roster lag of the old release did:
 * the combat row and the payload of its `events` row both lose it.
 */
async function loseVictimIds(serverId: string, seconds: number[]): Promise<void> {
  for (const second of seconds) {
    const at = new Date(Date.parse('2026-07-05T12:00:00Z') + second * 1000).toISOString();
    await sql`UPDATE combat_events SET victim_player_id = NULL WHERE server_id = ${serverId} AND occurred_at = ${at}`;
    await sql`
      UPDATE events SET payload = payload || '{"victim_player_id": null, "revived_player_id": null}'::jsonb
      WHERE server_id = ${serverId} AND occurred_at = ${at} AND kind LIKE 'combat\\_%'`;
  }
}

async function newServer(): Promise<string> {
  const id = uuidv7();
  await db.insert(servers).values({ id, displayName: 'Equivalence', slug: `eq-${id}` });
  return id;
}

async function deathWeapons(serverId: string): Promise<(string | null)[]> {
  const rows = await db
    .select({ weapon: combatEvents.weapon })
    .from(combatEvents)
    .where(and(eq(combatEvents.serverId, serverId), eq(combatEvents.eventType, 'death')))
    .orderBy(asc(combatEvents.occurredAt), asc(combatEvents.id));
  return rows.map((row) => row.weapon);
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  database = await createIsolatedPackageTestDatabase(DATABASE_URL, 'bleed_out_equivalence');
  sql = postgres(database.url, { max: 2, prepare: false, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  await database?.drop();
});

describeIfDb('live resolution and the backfill agree (#184)', () => {
  it('uses the same window', () => {
    expect(WOUND_ATTRIBUTION_WINDOW_MS).toBe(BLEED_OUT_WINDOW_SECONDS * 1000);
  });

  it('gives every scenario the same weapons on both paths', async () => {
    const pairs: Array<{ scenario: Scenario; liveWeapons: (string | null)[]; legacy: string }> = [];
    for (const scenario of scenarios) {
      const [a, b] = [await member('Alice', true), await member('Bob', true)] as [Member, Member];
      const v = await member('Victim', scenario.victimKnown);
      const lines = scenario.lines(a, b, v);
      const [live, legacy] = [await newServer(), await newServer()] as [string, string];

      await record(ingest(live, lines), 'current');
      await record(ingest(legacy, lines), 'old');
      await loseVictimIds(legacy, scenario.lagged ?? []);
      pairs.push({ scenario, liveWeapons: await deathWeapons(live), legacy });
    }

    const report = await backfillBleedOutWeapons(sql, { apply: true, writeDump: async () => {} });

    expect(report.rowsChanged).toBeGreaterThan(0);
    for (const { scenario, liveWeapons, legacy } of pairs) {
      expect({ scenario: scenario.label, weapons: await deathWeapons(legacy) }).toEqual({
        scenario: scenario.label,
        weapons: liveWeapons,
      });
    }
  }, 60_000);

  it('resolves at least the scenarios that should resolve, so equality is not vacuous', async () => {
    const [a, v] = [await member('Alice', true), await member('Victim', true)] as [Member, Member];
    const serverId = await newServer();
    await record(ingest(serverId, [wound(1, a, v, 'BP_AK74M'), die(11, a, v, PAWN)]), 'current');

    expect(await deathWeapons(serverId)).toEqual(['BP_AK74M']);
  });

  it('differs on one case only, which the repair document names: a world change that no round start follows', async () => {
    const [a, v] = [await member('Alice', true), await member('Victim', true)] as [Member, Member];
    const [live, legacy] = [await newServer(), await newServer()] as [string, string];
    const lines = [wound(10, a, v, 'BP_AK74M'), worldChange(30), die(120, a, v, PAWN)];

    await record(ingest(live, lines), 'current');
    await record(ingest(legacy, lines), 'old');
    const liveWeapons = await deathWeapons(live);
    await backfillBleedOutWeapons(sql, { apply: true, writeDump: async () => {} });

    expect(liveWeapons).toEqual([PAWN]);
    expect(await deathWeapons(legacy)).toEqual(['BP_AK74M']);
  });

  it(`gives ${RANDOM_SCENARIOS} random timelines the same weapons on both paths`, async () => {
    const attackers: [Member, Member, Member] = [
      await member('Alice', true),
      await member('Bob', true),
      await member('Carol', true),
    ];
    const known = await member('Victim', true);
    const unknown = await member('Ghost', false);
    const runs: Array<{
      scenario: RandomScenario;
      liveWeapons: (string | null)[];
      legacy: string;
    }> = [];
    for (let index = 0; index < RANDOM_SCENARIOS; index++) {
      const scenario = randomScenario(index, attackers, known, unknown);
      const [live, legacy] = [await newServer(), await newServer()] as [string, string];
      await record(ingest(live, scenario.lines), 'current');
      await record(ingest(legacy, scenario.lines), 'old');
      await loseVictimIds(legacy, scenario.lagged);
      runs.push({ scenario, liveWeapons: await deathWeapons(live), legacy });
    }

    const dry = await backfillBleedOutWeapons(sql);
    const applied = await backfillBleedOutWeapons(sql, { apply: true, writeDump: async () => {} });

    expect(applied.rowsChanged).toBe(dry.rowsChanged);
    const disagreements = [];
    for (const { scenario, liveWeapons, legacy } of runs) {
      const weapons = await deathWeapons(legacy);
      if (JSON.stringify(weapons) !== JSON.stringify(liveWeapons)) {
        disagreements.push({
          scenario: scenario.label,
          lines: scenario.lines,
          liveWeapons,
          weapons,
        });
      }
    }
    expect(disagreements).toEqual([]);
    // Equality is not vacuous: many bleed-outs get a weapon, and many stay on the pawn class.
    expect(applied.rowsChanged).toBeGreaterThanOrEqual(50);
    const kept = runs.flatMap(({ liveWeapons }) => liveWeapons).filter((weapon) => weapon === PAWN);
    expect(kept.length).toBeGreaterThanOrEqual(200);
  }, 240_000);
});
