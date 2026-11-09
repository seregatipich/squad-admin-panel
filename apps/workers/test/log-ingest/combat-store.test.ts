import {
  combatEvents,
  createDatabaseClient,
  events,
  matches,
  playerNameHistory,
  players,
  playerVehicleStats,
  playerWeaponStats,
  servers,
} from '@squad/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { handleCombat, LIVE_BUS_CHANNEL } from '../../src/log-ingest/combat/store.js';
import { type CombatRecordCommand, parseCombat } from '../../src/log-ingest/parser/combat.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');

const SERVER_ID = uuidv7();
const ALICE_ID = uuidv7();
const BOB_ID = uuidv7();
const MEDIC_ID = uuidv7();
const REVIVED_ID = uuidv7();

const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const BOB_EOS = '0002bbbb0002bbbb0002bbbb0002bbbb';
const CAROL_EOS = '0002cccc0002cccc0002cccc0002cccc';
const DAVE_EOS = '0002dddd0002dddd0002dddd0002dddd';
const NEWCOMER_EOS = '0002eeee0002eeee0002eeee0002eeee';
const ALICE_STEAM = '76561198000000001';
const CAROL_STEAM = '76561198000000003';
const DAVE_STEAM = '76561198000000004';
const NEWCOMER_STEAM = '76561198000000005';

function command(raw: string): CombatRecordCommand {
  const parsed = parseLine(raw);
  if (!parsed) throw new Error(`fixture did not parse: ${raw}`);
  const combat = parseCombat(parsed);
  if (!combat) throw new Error(`fixture did not match a combat rule: ${raw}`);
  return { ...combat, serverId: SERVER_ID };
}

function makeRedis(rosterPlayers?: unknown[]) {
  return {
    get: vi.fn(async (key: string) => {
      if (key === `rcon:roster:${SERVER_ID}` && rosterPlayers) {
        return JSON.stringify({ server_id: SERVER_ID, players: rosterPlayers });
      }
      return null;
    }),
    publish: vi.fn().mockResolvedValue(1),
  };
}

const DEATH_LINE = `[2026.07.05-12.00.02:000][102]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} | Controller ID: BP_PlayerController_C_2147481000) caused by BP_AK74_C`;
const DAMAGE_LINE = `[2026.07.05-12.00.00:000][100]LogSquad: Player:VictimBob ActualDamage=54.321000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} | Controller ID: BP_PlayerController_C_2147481000) caused by BP_Projectile_762x54_C`;
const REVIVE_LINE = `[2026.07.05-12.00.03:000][103]LogSquad: MedicCarol (Online IDs: EOS: ${CAROL_EOS} steam: ${CAROL_STEAM}) has revived RevivedDave (Online IDs: EOS: ${DAVE_EOS} steam: ${DAVE_STEAM}).`;
const SUICIDE_LINE = `[2026.07.05-12.10.00:000][300]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:AttackerAlice KillingDamage=-100.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}) caused by BP_Grenade_C`;
// Same physical player as VictimBob (Bob's own EOS/steam in the attacker's
// "Online IDs" segment, i.e. self-damage), but the attacker text is a
// controller-style name that never equals the victim's display name — the
// name-comparison isSuicide check misses this (#63 finding 922).
const SELF_DAMAGE_NAME_MISMATCH_LINE = `[2026.07.05-12.11.00:000][301]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from BP_PlayerController_C_2147481777 (Online IDs: EOS: ${BOB_EOS}) caused by BP_Grenade_C`;
const ENV_LINE = `[2026.07.05-12.11.00:000][301]LogSquad: Player:VictimBob ActualDamage=15.000000 from nullptr caused by BP_FallDamage_C`;
const EOS_ONLY_KILL = `[2026.07.05-12.05.00:000][200]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from Newcomer (Online IDs: EOS: ${NEWCOMER_EOS}) caused by BP_M4_C`;
const CONTROLLER_WOUND_LINE = `[2026.07.05-12.00.01:000][101]LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player:VictimBob KillingDamage=-50.000000 from BP_PlayerController_C_2130401015 (Online IDs: EOS: ${NEWCOMER_EOS} steam: ${NEWCOMER_STEAM}) caused by BP_AK74_C`;
const WOUND_LINE = `[2026.07.05-12.00.01:000][101]LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player:VictimBob KillingDamage=-50.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}) caused by BP_AK74_C`;

const AGGREGATE_PLAYER_IDS = [ALICE_ID, BOB_ID, MEDIC_ID, REVIVED_ID];

const ROSTER_SAME_TEAM = [
  { eos_id: ALICE_EOS, steam_id64: ALICE_STEAM, name: 'AttackerAlice', team_id: 1 },
  { eos_id: BOB_EOS, steam_id64: null, name: 'VictimBob', team_id: 1 },
];
const ROSTER_ENEMY = [
  { eos_id: ALICE_EOS, steam_id64: ALICE_STEAM, name: 'AttackerAlice', team_id: 1 },
  { eos_id: BOB_EOS, steam_id64: null, name: 'VictimBob', team_id: 2 },
];

beforeAll(async () => {
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'Combat Test Server',
    slug: `combat-test-${SERVER_ID.slice(0, 8)}`,
  });
  await db.insert(players).values([
    {
      id: ALICE_ID,
      eosId: ALICE_EOS,
      steamId64: BigInt(ALICE_STEAM),
      canonicalName: 'AttackerAlice',
      canonicalNameNormalized: 'attackeralice',
    },
    {
      id: BOB_ID,
      eosId: BOB_EOS,
      steamId64: null,
      canonicalName: 'VictimBob',
      canonicalNameNormalized: 'victimbob',
    },
    {
      id: MEDIC_ID,
      eosId: CAROL_EOS,
      steamId64: BigInt(CAROL_STEAM),
      canonicalName: 'MedicCarol',
      canonicalNameNormalized: 'mediccarol',
    },
    {
      id: REVIVED_ID,
      eosId: DAVE_EOS,
      steamId64: BigInt(DAVE_STEAM),
      canonicalName: 'RevivedDave',
      canonicalNameNormalized: 'reviveddave',
    },
  ]);
});

afterAll(async () => {
  await db.delete(combatEvents).where(eq(combatEvents.serverId, SERVER_ID));
  await db.delete(events).where(eq(events.serverId, SERVER_ID));
  await db.delete(matches).where(eq(matches.serverId, SERVER_ID));
  // Aggregates cascade on player delete; the shared test:cov DB keeps these
  // scoped to this run's unique player uuids.
  await db.delete(players).where(eq(players.id, ALICE_ID));
  await db.delete(players).where(eq(players.id, BOB_ID));
  await db.delete(players).where(eq(players.id, MEDIC_ID));
  await db.delete(players).where(eq(players.id, REVIVED_ID));
  await db.delete(players).where(eq(players.eosId, NEWCOMER_EOS));
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

beforeEach(async () => {
  await db.delete(combatEvents).where(eq(combatEvents.serverId, SERVER_ID));
  await db
    .delete(playerWeaponStats)
    .where(inArray(playerWeaponStats.playerId, AGGREGATE_PLAYER_IDS));
  await db
    .delete(playerVehicleStats)
    .where(inArray(playerVehicleStats.playerId, AGGREGATE_PLAYER_IDS));
  await db.delete(events).where(eq(events.serverId, SERVER_ID));
  await db.delete(matches).where(eq(matches.serverId, SERVER_ID));
  await db.delete(players).where(eq(players.eosId, NEWCOMER_EOS));
});

async function eventsOfKind(kind: string) {
  return db
    .select()
    .from(events)
    .where(and(eq(events.serverId, SERVER_ID), eq(events.kind, kind)));
}

async function combatEventsOfType(eventType: string) {
  return db
    .select()
    .from(combatEvents)
    .where(and(eq(combatEvents.serverId, SERVER_ID), eq(combatEvents.eventType, eventType)));
}

async function weaponStat(playerId: string, weapon: string) {
  const rows = await db
    .select()
    .from(playerWeaponStats)
    .where(and(eq(playerWeaponStats.playerId, playerId), eq(playerWeaponStats.weapon, weapon)));
  return rows[0] ?? null;
}

describeIfDb('handleCombat envelope writes', () => {
  it('writes a death event with resolved attacker/victim uuids, weapon and damage', async () => {
    const result = await handleCombat(db, makeRedis(), command(DEATH_LINE));
    expect(result.inserted).toBe(true);
    expect(result.attackerPlayerId).toBe(ALICE_ID);
    expect(result.victimPlayerId).toBe(BOB_ID);

    const rows = await eventsOfKind('combat_death');
    expect(rows).toHaveLength(1);
    const payload = rows[0]!.payload as Record<string, unknown>;
    expect(payload.attacker_player_id).toBe(ALICE_ID);
    expect(payload.victim_player_id).toBe(BOB_ID);
    expect(payload.weapon).toBe('BP_AK74');
    expect(payload.damage).toBeCloseTo(100);
    expect(payload.is_teamkill).toBe(false);
    expect(rows[0]!.actorId).toBe(ALICE_ID);
  });

  it('writes a damage event with the numeric damage amount', async () => {
    await handleCombat(db, makeRedis(), command(DAMAGE_LINE));
    const rows = await eventsOfKind('combat_damage');
    expect(rows).toHaveLength(1);
    const payload = rows[0]!.payload as Record<string, unknown>;
    expect(payload.damage).toBeCloseTo(54.321);
    expect(payload.weapon).toBe('BP_Projectile_762x54');
  });

  it('writes a revive event with resolved medic/revived uuids', async () => {
    const result = await handleCombat(db, makeRedis(), command(REVIVE_LINE));
    expect(result.attackerPlayerId).toBe(MEDIC_ID);
    expect(result.victimPlayerId).toBe(REVIVED_ID);
    const rows = await eventsOfKind('combat_revive');
    expect(rows).toHaveLength(1);
    const payload = rows[0]!.payload as Record<string, unknown>;
    expect(payload.medic_player_id).toBe(MEDIC_ID);
    expect(payload.revived_player_id).toBe(REVIVED_ID);
  });

  it('publishes a combat.event frame on the live-bus channel', async () => {
    const redis = makeRedis();
    await handleCombat(db, redis, command(DEATH_LINE));
    expect(redis.publish).toHaveBeenCalledTimes(1);
    const [channel, raw] = redis.publish.mock.calls[0]!;
    expect(channel).toBe(LIVE_BUS_CHANNEL);
    const frame = JSON.parse(raw as string);
    expect(frame.type).toBe('combat.event');
    expect(frame.data.kind).toBe('combat_death');
    expect(frame.data.attacker_player_id).toBe(ALICE_ID);
  });
});

describeIfDb('handleCombat kits of the attacker and the victim', () => {
  async function deathRow() {
    const [row] = await combatEventsOfType('death');
    return row;
  }

  it('settles a pawn shared by several roles with the roster role, and a one-role pawn alone', async () => {
    const roster = [
      { ...ROSTER_ENEMY[0], role: 'ADF_Raider_01' },
      { ...ROSTER_ENEMY[1], role: 'RGF_Rifleman_01' },
    ];
    const redis = makeRedis(roster);
    await handleCombat(db, redis, {
      ...command(DEATH_LINE),
      attackerSoldier: 'BP_Soldier_ADF_MachineGunner',
      victimSoldier: 'BP_Soldier_RU_LAT',
    });
    const row = await deathRow();
    expect(row?.attackerKit).toBe('ADF_Raider_01');
    expect(row?.victimKit).toBe('RGF_LAT_01');
    const frame = JSON.parse(redis.publish.mock.calls[0]![1] as string);
    expect(frame.data.attacker_kit).toBe('ADF_Raider_01');
    expect(frame.data.victim_kit).toBe('RGF_LAT_01');
  });

  it('keeps the pawn class of a shared pawn when the roster does not settle it', async () => {
    await handleCombat(db, makeRedis(), {
      ...command(DEATH_LINE),
      attackerSoldier: 'BP_Soldier_ADF_MachineGunner',
    });
    const row = await deathRow();
    expect(row?.attackerKit).toBe('BP_Soldier_ADF_MachineGunner');
    expect(row?.victimKit).toBeNull();
  });

  it('falls back to the roster role when no possess line was seen, matching the victim by name', async () => {
    const roster = [
      { ...ROSTER_ENEMY[0], role: 'RGF_Medic_01' },
      { eos_id: null, steam_id64: null, name: 'VictimBob', team_id: 2, role: 'RGF_SL_01' },
    ];
    await handleCombat(db, makeRedis(roster), command(DEATH_LINE));
    const row = await deathRow();
    expect(row?.attackerKit).toBe('RGF_Medic_01');
    expect(row?.victimKit).toBe('RGF_SL_01');
  });

  it('records no attacker kit for damage from the environment', async () => {
    await handleCombat(db, makeRedis(), {
      ...command(ENV_LINE),
      victimSoldier: 'BP_Soldier_RU_LAT',
    });
    const [row] = await combatEventsOfType('damage');
    expect(row?.attackerKit).toBeNull();
    expect(row?.victimKit).toBe('RGF_LAT_01');
  });
});

describeIfDb('handleCombat teamkill detection', () => {
  it('flags a same-team kill from the roster snapshot', async () => {
    const result = await handleCombat(db, makeRedis(ROSTER_SAME_TEAM), command(DEATH_LINE));
    expect(result.isTeamkill).toBe(true);
    const rows = await eventsOfKind('combat_death');
    expect((rows[0]!.payload as Record<string, unknown>).is_teamkill).toBe(true);
  });

  it('does not flag an enemy kill', async () => {
    const result = await handleCombat(db, makeRedis(ROSTER_ENEMY), command(DEATH_LINE));
    expect(result.isTeamkill).toBe(false);
  });

  it('does not flag when the roster cache is missing', async () => {
    const result = await handleCombat(db, makeRedis(), command(DEATH_LINE));
    expect(result.isTeamkill).toBe(false);
  });
});

describeIfDb('handleCombat player resolution edge cases', () => {
  it('creates an EOS-only attacker that is not yet known', async () => {
    const result = await handleCombat(db, makeRedis(), command(EOS_ONLY_KILL));
    expect(result.attackerPlayerId).not.toBeNull();
    const created = await db.select().from(players).where(eq(players.eosId, NEWCOMER_EOS));
    expect(created).toHaveLength(1);
    expect(created[0]!.id).toBe(result.attackerPlayerId);
    expect(created[0]!.steamId64).toBeNull();
  });

  // #267: Wound()/Die() name the attacker's PlayerController, not the player.
  it('names a new wound attacker after the roster entry instead of its controller', async () => {
    const roster = [
      { eos_id: NEWCOMER_EOS, steam_id64: NEWCOMER_STEAM, name: 'Alice', team_id: 1 },
    ];
    const result = await handleCombat(db, makeRedis(roster), command(CONTROLLER_WOUND_LINE));
    const created = await db.select().from(players).where(eq(players.eosId, NEWCOMER_EOS));
    expect(created).toHaveLength(1);
    expect(created[0]!.id).toBe(result.attackerPlayerId);
    expect(created[0]!.canonicalName).toBe('Alice');
    expect(created[0]!.canonicalNameNormalized).toBe('alice');
    const history = await db
      .select()
      .from(playerNameHistory)
      .where(eq(playerNameHistory.playerId, created[0]!.id));
    expect(history.map((row) => row.name)).toEqual(['Alice']);
  });

  it('matches the roster entry by SteamID when the roster lacks the EOS id', async () => {
    const roster = [{ eos_id: null, steam_id64: NEWCOMER_STEAM, name: 'Alice', team_id: 1 }];
    await handleCombat(db, makeRedis(roster), command(CONTROLLER_WOUND_LINE));
    const created = await db.select().from(players).where(eq(players.eosId, NEWCOMER_EOS));
    expect(created[0]!.canonicalName).toBe('Alice');
  });

  it('uses the EOS id as a provisional name when the controller attacker is not on the roster', async () => {
    await handleCombat(db, makeRedis(), command(CONTROLLER_WOUND_LINE));
    const created = await db.select().from(players).where(eq(players.eosId, NEWCOMER_EOS));
    expect(created).toHaveLength(1);
    expect(created[0]!.canonicalName).toBe(NEWCOMER_EOS);
    const history = await db
      .select()
      .from(playerNameHistory)
      .where(eq(playerNameHistory.playerId, created[0]!.id));
    expect(history.map((row) => row.name)).toEqual([NEWCOMER_EOS]);
  });

  it('keeps the controller token in the event payload and the event id', async () => {
    await handleCombat(db, makeRedis(), command(CONTROLLER_WOUND_LINE));
    const rows = await eventsOfKind('combat_wound');
    const payload = rows[0]!.payload as Record<string, unknown>;
    expect(payload.attacker_name).toBe('BP_PlayerController_C_2130401015');
  });

  it('records a suicide without a teamkill flag', async () => {
    const result = await handleCombat(db, makeRedis(ROSTER_SAME_TEAM), command(SUICIDE_LINE));
    expect(result.isTeamkill).toBe(false);
    const rows = await eventsOfKind('combat_death');
    const payload = rows[0]!.payload as Record<string, unknown>;
    expect(payload.is_suicide).toBe(true);
    expect(payload.is_teamkill).toBe(false);
  });

  it('never counts self-damage as a teamkill when the attacker text differs from the victim name (#63 finding 922)', async () => {
    const result = await handleCombat(
      db,
      makeRedis(ROSTER_SAME_TEAM),
      command(SELF_DAMAGE_NAME_MISMATCH_LINE),
    );
    expect(result.attackerPlayerId).toBe(BOB_ID);
    expect(result.victimPlayerId).toBe(BOB_ID);
    expect(result.isTeamkill).toBe(false);
    const rows = await eventsOfKind('combat_death');
    const payload = rows[0]!.payload as Record<string, unknown>;
    expect(payload.is_suicide).toBe(true);
    expect(payload.is_teamkill).toBe(false);
  });

  it('stores a self death and a self wound seen through the controller as suicides, never as teamkills (#195 a)', async () => {
    const selfWound = SELF_DAMAGE_NAME_MISMATCH_LINE.replace(
      'Die(): Player',
      'Wound(): Player',
    ).replace('KillingDamage=-100.000000', 'KillingDamage=100.000000');
    for (const raw of [selfWound, SELF_DAMAGE_NAME_MISMATCH_LINE]) {
      const result = await handleCombat(db, makeRedis(ROSTER_SAME_TEAM), command(raw));
      expect(result.attackerPlayerId).toBe(BOB_ID);
      expect(result.victimPlayerId).toBe(BOB_ID);
    }

    for (const [eventType, kind] of [
      ['death', 'combat_death'],
      ['wound', 'combat_wound'],
    ] as const) {
      const [row] = await combatEventsOfType(eventType);
      expect(row?.attackerPlayerId).toBe(BOB_ID);
      expect(row?.victimPlayerId).toBe(BOB_ID);
      expect(row?.isTeamkill).toBe(false);
      const [event] = await eventsOfKind(kind);
      expect(event?.payload).toMatchObject({ is_suicide: true, is_teamkill: false });
    }
  });

  it('records environmental damage with a null attacker', async () => {
    const result = await handleCombat(db, makeRedis(), command(ENV_LINE));
    expect(result.attackerPlayerId).toBeNull();
    const rows = await eventsOfKind('combat_damage');
    expect(rows).toHaveLength(1);
    expect((rows[0]!.payload as Record<string, unknown>).attacker_player_id).toBeNull();
  });
});

describeIfDb('handleCombat match association and dedup', () => {
  it('binds the event to the open match', async () => {
    const matchId = uuidv7();
    await db.insert(matches).values({
      id: matchId,
      serverId: SERVER_ID,
      startedAt: new Date('2026-07-05T11:00:00.000Z'),
      endedAt: null,
    });
    const result = await handleCombat(db, makeRedis(), command(DEATH_LINE));
    expect(result.matchId).toBe(matchId);
    const rows = await eventsOfKind('combat_death');
    expect(rows[0]!.correlationId).toBe(matchId);
    expect((rows[0]!.payload as Record<string, unknown>).match_id).toBe(matchId);
    // Issue #50 (#1073): the typed combat_events row carries the match too.
    const typed = (await db.execute(
      sql`SELECT match_uuid::text AS match_uuid FROM combat_events WHERE server_id = ${SERVER_ID}`,
    )) as unknown as Array<{ match_uuid: string | null }>;
    expect(typed.map((r) => r.match_uuid)).toEqual([matchId]);
  });

  it('leaves match_id null when no match brackets the event', async () => {
    const result = await handleCombat(db, makeRedis(), command(DEATH_LINE));
    expect(result.matchId).toBeNull();
  });

  it('does not duplicate on offset replay of the same line', async () => {
    const cmd = command(DEATH_LINE);
    const first = await handleCombat(db, makeRedis(), cmd);
    const second = await handleCombat(db, makeRedis(), cmd);
    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(second.eventId).toBe(first.eventId);
    const rows = await eventsOfKind('combat_death');
    expect(rows).toHaveLength(1);
  });
});

describeIfDb('handleCombat dossier aggregation (DOSSIER-2)', () => {
  it('writes one combat_events death row and increments the weapon kill atomically', async () => {
    await handleCombat(db, makeRedis(), command(DEATH_LINE));

    const ce = await combatEventsOfType('death');
    expect(ce).toHaveLength(1);
    expect(ce[0]!.attackerPlayerId).toBe(ALICE_ID);
    expect(ce[0]!.victimPlayerId).toBe(BOB_ID);
    expect(ce[0]!.weapon).toBe('BP_AK74');
    expect(ce[0]!.isTeamkill).toBe(false);

    const ws = await weaponStat(ALICE_ID, 'BP_AK74');
    expect(ws?.kills).toBe(1);
    expect(ws?.teamkills).toBe(0);
    expect(ws?.shotsEvents).toBe(0);
    expect(ws?.damage).toBeNull();
    expect(ws?.lastUsedAt).not.toBeNull();
  });

  it('accumulates weapon shots and damage from a damage line', async () => {
    await handleCombat(db, makeRedis(), command(DAMAGE_LINE));

    const ce = await combatEventsOfType('damage');
    expect(ce).toHaveLength(1);

    const ws = await weaponStat(ALICE_ID, 'BP_Projectile_762x54');
    expect(ws?.shotsEvents).toBe(1);
    expect(ws?.kills).toBe(0);
    expect(Number(ws?.damage)).toBeCloseTo(54.321);
  });

  it('counts a same-team kill as a teamkill in the aggregate', async () => {
    await handleCombat(db, makeRedis(ROSTER_SAME_TEAM), command(DEATH_LINE));
    const ws = await weaponStat(ALICE_ID, 'BP_AK74');
    expect(ws?.kills).toBe(0);
    expect(ws?.teamkills).toBe(1);
  });

  it('increments player_vehicle_stats when the kill came from a vehicle', async () => {
    const cmd: CombatRecordCommand = { ...command(DEATH_LINE), attackerVehicle: 'BTR82A' };
    await handleCombat(db, makeRedis(), cmd);

    const rows = await db
      .select()
      .from(playerVehicleStats)
      .where(
        and(
          eq(playerVehicleStats.playerId, ALICE_ID),
          eq(playerVehicleStats.vehicleAssetId, 'BTR82A'),
        ),
      );
    expect(rows[0]?.kills).toBe(1);
  });

  it('keys the vehicle aggregate by catalog id and keeps the class the log printed in combat_events (#171)', async () => {
    const cmd: CombatRecordCommand = {
      ...command(DEATH_LINE),
      attackerVehicle: 'BP_BTR80_RUS_Desert',
    };
    await handleCombat(db, makeRedis(), cmd);

    const stats = await db
      .select()
      .from(playerVehicleStats)
      .where(eq(playerVehicleStats.playerId, ALICE_ID));
    expect(stats.map((row) => [row.vehicleAssetId, row.kills])).toEqual([['BTR80', 1]]);
    const [death] = await combatEventsOfType('death');
    expect(death?.attackerVehicle).toBe('BP_BTR80_RUS_Desert');
  });

  it('keeps a pawn that is not a vehicle in the payload, never as the attacker vehicle (#288)', async () => {
    const cmd: CombatRecordCommand = {
      ...command(DEATH_LINE),
      attackerVehicle: null,
      attackerPawn: 'BP_PP87Mortar_Baseplate',
    };
    await handleCombat(db, makeRedis(), cmd);

    const [death] = await combatEventsOfType('death');
    expect(death?.attackerVehicle).toBeNull();
    const [event] = await eventsOfKind('combat_death');
    expect(event?.payload).toMatchObject({
      attacker_vehicle: null,
      attacker_pawn: 'BP_PP87Mortar_Baseplate',
    });
    expect(
      await db.select().from(playerVehicleStats).where(eq(playerVehicleStats.playerId, ALICE_ID)),
    ).toEqual([]);
  });

  it('writes no attacker_pawn key when the attacker holds no such pawn', async () => {
    await handleCombat(db, makeRedis(), command(DEATH_LINE));

    const [event] = await eventsOfKind('combat_death');
    expect(event?.payload).not.toHaveProperty('attacker_pawn');
  });

  it('records a wound line in combat_events without moving any weapon aggregate', async () => {
    await handleCombat(db, makeRedis(), command(WOUND_LINE));
    const ce = await combatEventsOfType('wound');
    expect(ce).toHaveLength(1);
    expect(await weaponStat(ALICE_ID, 'BP_AK74')).toBeNull();
  });

  it('does not double-count the aggregate on offset replay (idempotency)', async () => {
    const cmd = command(DEATH_LINE);
    await handleCombat(db, makeRedis(), cmd);
    const second = await handleCombat(db, makeRedis(), cmd);
    expect(second.inserted).toBe(false);

    const ce = await combatEventsOfType('death');
    expect(ce).toHaveLength(1);
    const ws = await weaponStat(ALICE_ID, 'BP_AK74');
    expect(ws?.kills).toBe(1);
  });

  it('aggregates an EOS-only attacker by uuid', async () => {
    const result = await handleCombat(db, makeRedis(), command(EOS_ONLY_KILL));
    expect(result.attackerPlayerId).not.toBeNull();
    const ws = await weaponStat(result.attackerPlayerId as string, 'BP_M4');
    expect(ws?.kills).toBe(1);
  });
});
