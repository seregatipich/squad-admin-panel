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
  const minutes = String(Math.floor(second / 60)).padStart(2, '0');
  const seconds = String(second % 60).padStart(2, '0');
  return `[2026.07.05-12.${minutes}.${seconds}:000][${1000 + second}]`;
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

interface Scenario {
  label: string;
  /** Whether the victim has a `players` row; without one the death can only be paired by name. */
  victimKnown: boolean;
  lines: (a: Member, b: Member, v: Member) => string[];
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

function commandsOf(serverId: string, lines: string[]): CombatRecordCommand[] {
  const commands: CombatRecordCommand[] = [];
  const ingestor = new LogIngestor({
    serverId,
    beaconPort: 15000,
    onCombat: (command) => commands.push(command),
  });
  for (const line of lines) ingestor.ingest(line);
  return commands;
}

async function record(commands: CombatRecordCommand[]): Promise<void> {
  await recordCombatBatch(
    db,
    null,
    commands.map((command) => ({ type: 'combat' as const, command })),
    { lookups: new CombatLookups() },
  );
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

      await record(commandsOf(live, lines));
      await record(
        commandsOf(legacy, lines).map(({ resolvedWeapon: _resolved, ...command }) => command),
      );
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
  });

  it('resolves at least the scenarios that should resolve, so equality is not vacuous', async () => {
    const [a, v] = [await member('Alice', true), await member('Victim', true)] as [Member, Member];
    const serverId = await newServer();
    await record(commandsOf(serverId, [wound(1, a, v, 'BP_AK74M'), die(11, a, v, PAWN)]));

    expect(await deathWeapons(serverId)).toEqual(['BP_AK74M']);
  });
});
