import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyCombatEventsToDossier,
  applyCombatEventToDossier,
  type DossierCombatEvent,
  type DossierSql,
  reconcileDossierAggregates,
} from '../src/dossier/aggregate.js';
import { defined } from './helpers/defined.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

const SERVER = '000000e1-0000-4000-8000-0000000000e1';
// Regular (steam-linked) attacker and an EOS-only player (steam_id64 NULL).
const ATTACKER = '000000e2-0000-4000-9000-0000000000e2';
const EOS_ONLY = '000000e3-0000-4000-9000-0000000000e3';

let sql: ReturnType<typeof postgres>;
let drzSql: ReturnType<typeof postgres>;
let drz: ReturnType<typeof drizzle>;
let monthStart: Date;

async function insertCombatEvent(exec: DossierSql, event: DossierCombatEvent): Promise<void> {
  await exec`
    INSERT INTO combat_events
      (event_type, server_id, attacker_player_id, victim_player_id, victim_vehicle,
       attacker_vehicle, weapon, damage, is_teamkill, occurred_at)
    VALUES (${event.eventType}, ${SERVER}, ${event.attackerPlayerId}, ${event.victimPlayerId},
       ${event.victimVehicle},
       ${event.attackerVehicle}, ${event.weapon}, ${event.damage}, ${event.isTeamkill},
       ${event.occurredAt})
  `;
}

/** Insert the event into combat_events AND fold it into the dossier aggregates. */
async function ingest(event: DossierCombatEvent): Promise<void> {
  await sql.begin(async (tx) => {
    await insertCombatEvent(tx, event);
    await applyCombatEventToDossier(tx, event);
  });
}

function death(overrides: Partial<DossierCombatEvent> = {}): DossierCombatEvent {
  return {
    eventType: 'death',
    attackerPlayerId: ATTACKER,
    victimPlayerId: null,
    weapon: 'BP_AK74',
    attackerVehicle: null,
    victimVehicle: null,
    damage: null,
    isTeamkill: false,
    occurredAt: new Date(monthStart.getTime() + 1000),
    ...overrides,
  };
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });

  await sql`
    INSERT INTO servers (id, display_name, slug)
    VALUES (${SERVER}, 'dossier-srv', 'dossier-srv')
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    INSERT INTO players (id, canonical_name, canonical_name_normalized, steam_id64) VALUES
      (${ATTACKER}, 'Attacker', 'attacker', 76561190000009001),
      (${EOS_ONLY}, 'EosOnly', 'eosonly', NULL)
    ON CONFLICT (id) DO NOTHING
  `;

  const row = defined(
    (await sql<{ month_start: Date }[]>`SELECT date_trunc('month', now()) AS month_start`)[0],
  );
  monthStart = row.month_start;

  // A dedicated connection for the drizzle executor: drizzle-orm/postgres-js overrides the client's
  // type parsers, so it must not share the raw `sql` connection above.
  drzSql = postgres(DATABASE_URL, { max: 1, prepare: false, onnotice: () => undefined });
  drz = drizzle(drzSql);
}, 60_000);

afterAll(async () => {
  if (!sql) return;
  await drzSql?.end({ timeout: 5 });
  await sql`DELETE FROM players WHERE id = ANY(${[ATTACKER, EOS_ONLY]})`;
  await sql`DELETE FROM servers WHERE id = ${SERVER}`;
  await sql.end({ timeout: 5 });
});

beforeEach(async () => {
  if (!sql) return;
  await sql`DELETE FROM combat_events`;
  await sql`DELETE FROM player_weapon_stats`;
  await sql`DELETE FROM player_vehicle_stats`;
  await sql`DELETE FROM player_vehicle_kills`;
});

describeIfDb('applyCombatEventToDossier — incremental UPSERT', () => {
  it('increments per-weapon kills and stamps last_used_at on a kill', async () => {
    const at = new Date(monthStart.getTime() + 5000);
    await applyCombatEventToDossier(sql, death({ occurredAt: at }));

    const row = defined(
      (
        await sql<
          {
            kills: number;
            teamkills: number;
            shots_events: number;
            damage: string | null;
            last_used_at: Date;
          }[]
        >`SELECT kills, teamkills, shots_events, damage, last_used_at
        FROM player_weapon_stats WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`
      )[0],
    );
    expect(row.kills).toBe(1);
    expect(row.teamkills).toBe(0);
    expect(row.shots_events).toBe(0);
    expect(row.damage).toBeNull();
    expect(row.last_used_at.getTime()).toBe(at.getTime());
  });

  it('counts a teamkill as teamkills, not kills', async () => {
    await applyCombatEventToDossier(sql, death({ isTeamkill: true }));
    const row = defined(
      (
        await sql<{ kills: number; teamkills: number }[]>`
      SELECT kills, teamkills FROM player_weapon_stats WHERE player_id = ${ATTACKER}`
      )[0],
    );
    expect(row.kills).toBe(0);
    expect(row.teamkills).toBe(1);
  });

  it('accumulates damage and shots across damage events', async () => {
    await applyCombatEventToDossier(sql, death({ eventType: 'damage', damage: 40 }));
    await applyCombatEventToDossier(sql, death({ eventType: 'damage', damage: 60 }));
    const row = defined(
      (
        await sql<{ shots_events: number; damage: string }[]>`
      SELECT shots_events, damage FROM player_weapon_stats WHERE player_id = ${ATTACKER}`
      )[0],
    );
    expect(row.shots_events).toBe(2);
    expect(Number(row.damage)).toBe(100);
  });

  it('keeps damage NULL when the source event carries no damage magnitude', async () => {
    await applyCombatEventToDossier(sql, death({ eventType: 'damage', damage: null }));
    const row = defined(
      (
        await sql<{ shots_events: number; damage: string | null }[]>`
      SELECT shots_events, damage FROM player_weapon_stats WHERE player_id = ${ATTACKER}`
      )[0],
    );
    expect(row.shots_events).toBe(1);
    expect(row.damage).toBeNull();
  });

  it('does not overwrite an accumulated damage total with a later NULL-damage event', async () => {
    await applyCombatEventToDossier(sql, death({ eventType: 'damage', damage: 75 }));
    await applyCombatEventToDossier(sql, death({ eventType: 'damage', damage: null }));
    const row = defined(
      (
        await sql<{ shots_events: number; damage: string }[]>`
      SELECT shots_events, damage FROM player_weapon_stats WHERE player_id = ${ATTACKER}`
      )[0],
    );
    expect(row.shots_events).toBe(2);
    expect(Number(row.damage)).toBe(75);
  });

  it('records vehicle destruction with the correct (vehicle, weapon) pair', async () => {
    await applyCombatEventToDossier(
      sql,
      death({ eventType: 'vehicle_destroyed', weapon: 'BP_RPG7', victimVehicle: 'T72B3' }),
    );
    await applyCombatEventToDossier(
      sql,
      death({ eventType: 'vehicle_destroyed', weapon: 'BP_RPG7', victimVehicle: 'T72B3' }),
    );
    const row = defined(
      (
        await sql<{ destroyed_count: number }[]>`
      SELECT destroyed_count FROM player_vehicle_kills
      WHERE player_id = ${ATTACKER} AND victim_vehicle_asset_id = 'T72B3' AND weapon = 'BP_RPG7'`
      )[0],
    );
    expect(row.destroyed_count).toBe(2);
  });

  it('records per-vehicle kills/damage from the attacker vehicle', async () => {
    await applyCombatEventToDossier(sql, death({ attackerVehicle: 'BTR82A' }));
    await applyCombatEventToDossier(
      sql,
      death({ eventType: 'damage', damage: 30, attackerVehicle: 'BTR82A' }),
    );
    const row = defined(
      (
        await sql<{ kills: number; damage: string }[]>`
      SELECT kills, damage FROM player_vehicle_stats
      WHERE player_id = ${ATTACKER} AND vehicle_asset_id = 'BTR82A'`
      )[0],
    );
    expect(row.kills).toBe(1);
    expect(Number(row.damage)).toBe(30);
  });

  it('aggregates an EOS-only player (no steam_id64) by uuid', async () => {
    await applyCombatEventToDossier(sql, death({ attackerPlayerId: EOS_ONLY }));
    const row = defined(
      (
        await sql<{ kills: number }[]>`
      SELECT kills FROM player_weapon_stats WHERE player_id = ${EOS_ONLY}`
      )[0],
    );
    expect(row.kills).toBe(1);
  });

  it('ignores events with no resolvable attacker', async () => {
    await applyCombatEventToDossier(sql, death({ attackerPlayerId: null }));
    const { n } = defined(
      (await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM player_weapon_stats`)[0],
    );
    expect(n).toBe(0);
  });
});

describeIfDb('applyCombatEventsToDossier — a batch equals the events applied one by one', () => {
  /** A mixed firefight: damage with and without a value, kills, a teamkill, a suicide, vehicle work. */
  function firefight(attackerPlayerId: string): DossierCombatEvent[] {
    const at = (offsetMs: number) => new Date(monthStart.getTime() + offsetMs);
    return [
      death({ attackerPlayerId, eventType: 'damage', damage: 40, occurredAt: at(1000) }),
      death({ attackerPlayerId, eventType: 'damage', damage: 60.5, occurredAt: at(3000) }),
      death({ attackerPlayerId, eventType: 'damage', damage: null, occurredAt: at(2000) }),
      death({ attackerPlayerId, eventType: 'damage', damage: null, weapon: 'BP_M4' }),
      death({ attackerPlayerId, occurredAt: at(4000) }),
      death({ attackerPlayerId, isTeamkill: true, occurredAt: at(5000) }),
      death({ attackerPlayerId, victimPlayerId: attackerPlayerId, weapon: 'BP_Grenade' }),
      death({ attackerPlayerId, attackerVehicle: 'BTR82A', occurredAt: at(6000) }),
      death({
        attackerPlayerId,
        eventType: 'damage',
        damage: 30,
        attackerVehicle: 'BTR82A',
        weapon: 'BP_BTR_Gun',
      }),
      death({
        attackerPlayerId,
        eventType: 'damage',
        damage: null,
        attackerVehicle: 'UH60',
        weapon: 'BP_BTR_Gun',
      }),
      death({
        attackerPlayerId,
        eventType: 'vehicle_destroyed',
        victimVehicle: 'BMP2',
        weapon: 'BP_ATGM',
      }),
      death({
        attackerPlayerId,
        eventType: 'vehicle_destroyed',
        victimVehicle: 'BMP2',
        weapon: 'BP_ATGM',
      }),
      death({ attackerPlayerId, eventType: 'wound' }),
      death({ attackerPlayerId: null, eventType: 'damage', damage: 5 }),
    ];
  }

  async function aggregatesOf(playerId: string) {
    const weapons = await sql`
      SELECT weapon, kills, teamkills, shots_events, damage::text AS damage, last_used_at
      FROM player_weapon_stats WHERE player_id = ${playerId} ORDER BY weapon`;
    const vehicles = await sql`
      SELECT vehicle_asset_id, kills, damage::text AS damage
      FROM player_vehicle_stats WHERE player_id = ${playerId} ORDER BY vehicle_asset_id`;
    const destroyed = await sql`
      SELECT victim_vehicle_asset_id, weapon, destroyed_count
      FROM player_vehicle_kills WHERE player_id = ${playerId} ORDER BY victim_vehicle_asset_id, weapon`;
    return { weapons: [...weapons], vehicles: [...vehicles], destroyed: [...destroyed] };
  }

  it('produces the same aggregate rows as one-by-one application', async () => {
    for (const event of firefight(ATTACKER)) await applyCombatEventToDossier(sql, event);
    await applyCombatEventsToDossier(sql, firefight(EOS_ONLY));

    const single = await aggregatesOf(ATTACKER);
    const batched = await aggregatesOf(EOS_ONLY);

    expect(batched).toEqual(single);
    // Guard against a vacuous comparison: the firefight really wrote rows.
    expect(single.weapons.length).toBeGreaterThanOrEqual(4);
    expect(single.vehicles).toHaveLength(2);
    expect(single.destroyed).toEqual([
      { victim_vehicle_asset_id: 'BMP2', weapon: 'BP_ATGM', destroyed_count: 2 },
    ]);
  });

  it('adds a second batch on top of the first, like repeated single events', async () => {
    await applyCombatEventsToDossier(sql, firefight(EOS_ONLY));
    await applyCombatEventsToDossier(sql, firefight(EOS_ONLY));
    for (const event of firefight(ATTACKER)) await applyCombatEventToDossier(sql, event);
    for (const event of firefight(ATTACKER)) await applyCombatEventToDossier(sql, event);

    expect(await aggregatesOf(EOS_ONLY)).toEqual(await aggregatesOf(ATTACKER));
  });

  it('does nothing for an empty batch', async () => {
    await applyCombatEventsToDossier(sql, []);
    const { n } = defined(
      (await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM player_weapon_stats`)[0],
    );
    expect(n).toBe(0);
  });

  it('works through the drizzle executor too', async () => {
    await applyCombatEventsToDossier(drz, firefight(EOS_ONLY));
    for (const event of firefight(ATTACKER)) await applyCombatEventToDossier(sql, event);
    expect(await aggregatesOf(EOS_ONLY)).toEqual(await aggregatesOf(ATTACKER));
  });
});

// A suicide (own grenade, own vehicle wreck) reaches combat_events as a death whose attacker and
// victim are the same player; the match roster never counts it as a kill, and neither may the
// dossier.
describeIfDb('suicides in the dossier aggregates', () => {
  const suicide = (overrides: Partial<DossierCombatEvent> = {}) =>
    death({ victimPlayerId: ATTACKER, attackerVehicle: 'BTR82A', ...overrides });

  it('does not count a suicide as a weapon or vehicle kill', async () => {
    await ingest(suicide());

    const weapon = await sql<{ kills: number; teamkills: number }[]>`
      SELECT kills, teamkills FROM player_weapon_stats
      WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`;
    expect(weapon.map((r) => [r.kills, r.teamkills])).toEqual([[0, 0]]);
    const vehicle = await sql`
      SELECT kills FROM player_vehicle_stats WHERE player_id = ${ATTACKER}`;
    expect(vehicle).toHaveLength(0);
  });

  it('reconciles and rebuilds suicides the same way the incremental path folds them', async () => {
    await ingest(suicide({ occurredAt: new Date(monthStart.getTime() + 1000) }));
    await ingest(death({ occurredAt: new Date(monthStart.getTime() + 2000) }));

    expect((await reconcileDossierAggregates(sql)).discrepancies.total).toBe(0);
    expect(
      (await reconcileDossierAggregates(sql, { windowHours: 24 * 62 })).discrepancies.total,
    ).toBe(0);

    await reconcileDossierAggregates(sql, { repair: true });
    const [weapon] = await sql<{ kills: number }[]>`
      SELECT kills FROM player_weapon_stats WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`;
    expect(weapon?.kills).toBe(1);
    const vehicle = await sql<{ kills: number }[]>`
      SELECT kills FROM player_vehicle_stats WHERE player_id = ${ATTACKER}`;
    expect(vehicle).toHaveLength(0);
  });
});

// Rows written before the store resolved self-damage (before 2026-09-28) flag a player who hit
// themselves as a teamkill (#195). The kill paths already excluded them; the teamkill counters must too.
describeIfDb('self-inflicted rows flagged as teamkills (#195)', () => {
  const selfTeamkill = (overrides: Partial<DossierCombatEvent> = {}) =>
    death({ victimPlayerId: ATTACKER, isTeamkill: true, ...overrides });

  it('does not count a self-inflicted death as a teamkill when folding', async () => {
    await ingest(selfTeamkill());

    const weapon = await sql<{ kills: number; teamkills: number }[]>`
      SELECT kills, teamkills FROM player_weapon_stats
      WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`;
    expect(weapon.map((r) => [r.kills, r.teamkills])).toEqual([[0, 0]]);
  });

  it('reconciles and rebuilds the same teamkill counts the fold produces, in every path', async () => {
    await ingest(selfTeamkill({ occurredAt: new Date(monthStart.getTime() + 1000) }));
    await ingest(death({ isTeamkill: true, occurredAt: new Date(monthStart.getTime() + 2000) }));

    expect((await reconcileDossierAggregates(sql)).discrepancies.total).toBe(0);
    expect(
      (await reconcileDossierAggregates(sql, { windowHours: 24 * 62 })).discrepancies.total,
    ).toBe(0);

    await reconcileDossierAggregates(sql, { repair: true });
    const [weapon] = await sql<{ kills: number; teamkills: number }[]>`
      SELECT kills, teamkills FROM player_weapon_stats
      WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`;
    expect([weapon?.kills, weapon?.teamkills]).toEqual([0, 1]);
  });
});

// Squad logs `ActualDamage` for splash on teammates and for self-inflicted damage, and the store
// flags the former `is_teamkill`. Neither is damage dealt to the enemy (#271).
describeIfDb('team and self damage in the dossier aggregates (#271)', () => {
  const teamDamage = (overrides: Partial<DossierCombatEvent> = {}) =>
    death({
      eventType: 'damage',
      damage: 100,
      victimPlayerId: EOS_ONLY,
      isTeamkill: true,
      ...overrides,
    });
  const selfDamage = (overrides: Partial<DossierCombatEvent> = {}) =>
    death({ eventType: 'damage', damage: 50, victimPlayerId: ATTACKER, ...overrides });

  it('leaves no weapon row when only team and self damage is folded', async () => {
    await ingest(teamDamage({ attackerVehicle: 'BTR82A' }));
    await ingest(selfDamage({ occurredAt: new Date(monthStart.getTime() + 2000) }));

    expect(await sql`SELECT 1 FROM player_weapon_stats WHERE player_id = ${ATTACKER}`).toHaveLength(
      0,
    );
    expect(
      await sql`SELECT 1 FROM player_vehicle_stats WHERE player_id = ${ATTACKER}`,
    ).toHaveLength(0);
  });

  it('counts only enemy damage when team, self and enemy damage are mixed', async () => {
    await ingest(death({ eventType: 'damage', damage: 40, victimPlayerId: EOS_ONLY }));
    await ingest(teamDamage({ occurredAt: new Date(monthStart.getTime() + 2000) }));
    await ingest(selfDamage({ occurredAt: new Date(monthStart.getTime() + 3000) }));

    const [row] = await sql<{ shots_events: number; damage: string }[]>`
      SELECT shots_events, damage FROM player_weapon_stats
      WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`;
    expect([row?.shots_events, Number(row?.damage)]).toEqual([1, 40]);
  });

  it('applies the same rule to a batch', async () => {
    await insertCombatEvent(sql, teamDamage());
    await insertCombatEvent(sql, selfDamage());
    await applyCombatEventsToDossier(sql, [teamDamage(), selfDamage()]);

    expect(await sql`SELECT 1 FROM player_weapon_stats WHERE player_id = ${ATTACKER}`).toHaveLength(
      0,
    );
  });

  it('reports no drift and rebuilds the same aggregates in every path', async () => {
    await ingest(
      death({
        eventType: 'damage',
        damage: 40,
        attackerVehicle: 'BTR82A',
        victimPlayerId: EOS_ONLY,
      }),
    );
    await ingest(
      teamDamage({ attackerVehicle: 'MTLB', occurredAt: new Date(monthStart.getTime() + 2000) }),
    );
    await ingest(
      selfDamage({
        attackerVehicle: 'MTLB',
        weapon: 'BP_M4',
        occurredAt: new Date(monthStart.getTime() + 3000),
      }),
    );

    expect((await reconcileDossierAggregates(sql)).discrepancies.total).toBe(0);
    expect(
      (await reconcileDossierAggregates(sql, { windowHours: 24 * 62 })).discrepancies.total,
    ).toBe(0);

    await reconcileDossierAggregates(sql, { repair: true });
    const weapons = await sql<{ weapon: string; shots_events: number; damage: string }[]>`
      SELECT weapon, shots_events, damage FROM player_weapon_stats WHERE player_id = ${ATTACKER}`;
    expect(weapons.map((r) => [r.weapon, r.shots_events, Number(r.damage)])).toEqual([
      ['BP_AK74', 1, 40],
    ]);
    const [vehicle] = await sql<{ damage: string }[]>`
      SELECT damage FROM player_vehicle_stats WHERE player_id = ${ATTACKER}`;
    expect(Number(vehicle?.damage)).toBe(40);
    expect((await reconcileDossierAggregates(sql)).discrepancies.total).toBe(0);
  });
});

describeIfDb('repairing team and self damage rows left in combat_events (#271)', () => {
  it('rebuilds only the enemy damage when the aggregates never saw the events', async () => {
    const at = (offset: number) => new Date(monthStart.getTime() + offset);
    await insertCombatEvent(
      sql,
      death({
        eventType: 'damage',
        damage: 40,
        attackerVehicle: 'BTR82A',
        victimPlayerId: EOS_ONLY,
      }),
    );
    await insertCombatEvent(
      sql,
      death({
        eventType: 'damage',
        damage: 100,
        attackerVehicle: 'BTR82A',
        victimPlayerId: EOS_ONLY,
        isTeamkill: true,
        occurredAt: at(2000),
      }),
    );
    await insertCombatEvent(
      sql,
      death({
        eventType: 'damage',
        damage: 50,
        weapon: 'BP_M4',
        attackerVehicle: 'BTR82A',
        victimPlayerId: ATTACKER,
        occurredAt: at(3000),
      }),
    );

    const report = await reconcileDossierAggregates(sql);
    expect(report.discrepancies.weaponStats).toBe(1);
    expect(report.discrepancies.vehicleStats).toBe(1);

    await reconcileDossierAggregates(sql, { repair: true });

    const weapons = await sql<{ weapon: string; shots_events: number; damage: string }[]>`
      SELECT weapon, shots_events, damage FROM player_weapon_stats WHERE player_id = ${ATTACKER}`;
    expect(weapons.map((r) => [r.weapon, r.shots_events, Number(r.damage)])).toEqual([
      ['BP_AK74', 1, 40],
    ]);
    const [vehicle] = await sql<{ damage: string }[]>`
      SELECT damage FROM player_vehicle_stats WHERE player_id = ${ATTACKER}`;
    expect(Number(vehicle?.damage)).toBe(40);
    expect((await reconcileDossierAggregates(sql)).discrepancies.total).toBe(0);
  });
});

// `vehicle_destroyed` rows come from the health-line detector (#193). The incremental fold, the full
// drift check, the windowed drift check and the repair rebuild each carry their own copy of the
// rule, so they must agree on which rows count and on the totals.
describeIfDb('vehicle_destroyed in every aggregate path (#193)', () => {
  const at = (offset: number) => new Date(monthStart.getTime() + offset);
  const destroyed = (overrides: Partial<DossierCombatEvent> = {}) =>
    death({
      eventType: 'vehicle_destroyed',
      weapon: 'BP_Hydra70_Proj2',
      victimVehicle: 'BP_UH60_TLF_PKM',
      ...overrides,
    });

  async function destroyedRows() {
    const rows = await sql<
      { victim_vehicle_asset_id: string; weapon: string; destroyed_count: number }[]
    >`
      SELECT victim_vehicle_asset_id, weapon, destroyed_count FROM player_vehicle_kills
      WHERE player_id = ${ATTACKER} ORDER BY victim_vehicle_asset_id, weapon`;
    return rows.map((r) => [r.victim_vehicle_asset_id, r.weapon, r.destroyed_count]);
  }

  async function foldMixedEvents() {
    await ingest(destroyed({ occurredAt: at(1000) }));
    await ingest(destroyed({ occurredAt: at(2000) }));
    await ingest(
      destroyed({
        weapon: 'BP_Kinetic_Shell',
        victimVehicle: 'BP_FakeTank_Desert',
        occurredAt: at(3000),
      }),
    );
    // Not creditable to anybody or nothing to attribute: stored, never counted.
    await ingest(destroyed({ attackerPlayerId: null, occurredAt: at(4000) }));
    await ingest(destroyed({ weapon: null, occurredAt: at(5000) }));
    await ingest(destroyed({ victimVehicle: null, occurredAt: at(6000) }));
  }

  // The writer stores a hull under its catalog id (#171): BP_UH60_TLF_PKM is the UH60 row. The fake tank is
  // no catalog vehicle and keeps its class name.
  const expected = [
    ['BP_FakeTank_Desert', 'BP_Kinetic_Shell', 1],
    ['UH60', 'BP_Hydra70_Proj2', 2],
  ];

  it('folds the destroyed vehicles per (player, vehicle, weapon) and reports no drift', async () => {
    await foldMixedEvents();

    expect(await destroyedRows()).toEqual(expected);
    expect((await reconcileDossierAggregates(sql)).discrepancies.vehicleKills).toBe(0);
    expect(
      (await reconcileDossierAggregates(sql, { windowHours: 24 * 62 })).discrepancies.vehicleKills,
    ).toBe(0);
  });

  it('flags a missing aggregate in the full and the windowed check and rebuilds the folded rows', async () => {
    await foldMixedEvents();
    await sql`DELETE FROM player_vehicle_kills WHERE player_id = ${ATTACKER}`;

    expect((await reconcileDossierAggregates(sql)).discrepancies.vehicleKills).toBe(2);
    expect(
      (await reconcileDossierAggregates(sql, { windowHours: 24 * 62 })).discrepancies.vehicleKills,
    ).toBe(2);

    await reconcileDossierAggregates(sql, { repair: true });

    expect(await destroyedRows()).toEqual(expected);
    expect((await reconcileDossierAggregates(sql)).discrepancies.total).toBe(0);
  });

  it('flags a count that fell behind in the full and the windowed check', async () => {
    await foldMixedEvents();
    await sql`
      UPDATE player_vehicle_kills SET destroyed_count = destroyed_count - 1
      WHERE player_id = ${ATTACKER} AND victim_vehicle_asset_id = 'UH60'`;

    expect((await reconcileDossierAggregates(sql)).discrepancies.vehicleKills).toBe(1);
    expect(
      (await reconcileDossierAggregates(sql, { windowHours: 24 * 62 })).discrepancies.vehicleKills,
    ).toBe(1);
  });

  it('counts a batch fold the same as the single fold', async () => {
    const batch = [
      destroyed({ occurredAt: at(1000) }),
      destroyed({ occurredAt: at(2000) }),
      destroyed({
        weapon: 'BP_Kinetic_Shell',
        victimVehicle: 'BP_FakeTank_Desert',
        occurredAt: at(3000),
      }),
      destroyed({ attackerPlayerId: null, occurredAt: at(4000) }),
    ];
    for (const event of batch) await insertCombatEvent(sql, event);
    await applyCombatEventsToDossier(sql, batch);

    expect(await destroyedRows()).toEqual(expected);
    expect((await reconcileDossierAggregates(sql)).discrepancies.total).toBe(0);
  });
});

describeIfDb('reconcileDossierAggregates', () => {
  it('reports no drift when incremental aggregates match combat_events', async () => {
    await ingest(death({ occurredAt: new Date(monthStart.getTime() + 1000) }));
    await ingest(
      death({ eventType: 'damage', damage: 50, occurredAt: new Date(monthStart.getTime() + 2000) }),
    );
    await ingest(
      death({
        eventType: 'vehicle_destroyed',
        weapon: 'BP_RPG7',
        victimVehicle: 'BMP2',
        occurredAt: new Date(monthStart.getTime() + 3000),
      }),
    );

    const result = await reconcileDossierAggregates(sql);
    expect(result.discrepancies.total).toBe(0);
    expect(result.repaired).toBe(false);
  });

  it('detects and repairs aggregates that missed events (worker downtime gap)', async () => {
    // combat_events written, but the incremental path never ran → aggregates empty.
    await insertCombatEvent(sql, death({ occurredAt: new Date(monthStart.getTime() + 1000) }));
    await insertCombatEvent(sql, death({ occurredAt: new Date(monthStart.getTime() + 2000) }));
    await insertCombatEvent(
      sql,
      death({ eventType: 'damage', damage: 25, occurredAt: new Date(monthStart.getTime() + 3000) }),
    );

    const report = await reconcileDossierAggregates(sql);
    expect(report.discrepancies.weaponStats).toBeGreaterThan(0);
    expect(report.repaired).toBe(false);

    const repair = await reconcileDossierAggregates(sql, { repair: true });
    expect(repair.repaired).toBe(true);

    const row = defined(
      (
        await sql<{ kills: number; shots_events: number; damage: string }[]>`
      SELECT kills, shots_events, damage FROM player_weapon_stats
      WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`
      )[0],
    );
    expect(row.kills).toBe(2);
    expect(row.shots_events).toBe(1);
    expect(Number(row.damage)).toBe(25);

    // A second reconcile now sees a consistent state.
    const after = await reconcileDossierAggregates(sql);
    expect(after.discrepancies.total).toBe(0);
  });

  it('waits for in-flight ingest transactions instead of racing their upserts', async () => {
    await insertCombatEvent(sql, death({ occurredAt: new Date(monthStart.getTime() + 1000) }));

    let releaseIngest: () => void = () => {};
    const ingestHeld = new Promise<void>((resolve) => {
      releaseIngest = resolve;
    });
    let ingestStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      ingestStarted = resolve;
    });
    const ingesting = drzSql.begin(async (tx) => {
      await applyCombatEventToDossier(
        tx,
        death({ weapon: 'BP_M4', occurredAt: new Date(monthStart.getTime() + 2000) }),
      );
      ingestStarted();
      await ingestHeld;
    });
    await started;

    let repaired = false;
    const repairing = reconcileDossierAggregates(sql, { repair: true }).then((result) => {
      repaired = result.repaired;
    });
    // Positive evidence that the repair is parked behind the ingest's row lock, read from another
    // connection: a not-granted lock request on the table it wants.
    const observer = postgres(DATABASE_URL as string, { max: 1, onnotice: () => undefined });
    try {
      await vi.waitFor(
        async () => {
          const [waiting] = await observer<{ n: number }[]>`
            SELECT count(*)::int AS n
            FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
            WHERE NOT l.granted AND c.relname = 'player_weapon_stats'`;
          expect(waiting?.n).toBeGreaterThan(0);
        },
        { timeout: 10_000, interval: 20 },
      );
    } finally {
      await observer.end();
    }
    expect(repaired).toBe(false);

    releaseIngest();
    await ingesting;
    await repairing;
    expect(repaired).toBe(true);
  });

  it('leaves aggregates untouched when an old combat_events partition is dropped', async () => {
    await ingest(death({ occurredAt: new Date(monthStart.getTime() + 1000) }));
    await ingest(death({ occurredAt: new Date(monthStart.getTime() + 2000) }));

    // Simulate a 24-month retention partition drop: the raw events vanish.
    await sql`DELETE FROM combat_events`;

    const row = defined(
      (
        await sql<{ kills: number }[]>`
      SELECT kills FROM player_weapon_stats WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`
      )[0],
    );
    expect(row.kills).toBe(2);
  });
});

describeIfDb('applyCombatEventToDossier — drizzle executor path', () => {
  // The log-ingest writer holds a drizzle client, not a raw postgres.js `Sql`.
  it('increments per-weapon kills through the drizzle executor', async () => {
    const at = new Date(monthStart.getTime() + 5000);
    await applyCombatEventToDossier(drz, death({ occurredAt: at }));

    const row = defined(
      (
        await sql<{ kills: number; teamkills: number; last_used_at: Date }[]>`
      SELECT kills, teamkills, last_used_at FROM player_weapon_stats
      WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`
      )[0],
    );
    expect(row.kills).toBe(1);
    expect(row.teamkills).toBe(0);
    expect(row.last_used_at.getTime()).toBe(at.getTime());
  });

  it('accumulates weapon damage through the drizzle executor', async () => {
    await applyCombatEventToDossier(drz, death({ eventType: 'damage', damage: 40 }));
    await applyCombatEventToDossier(drz, death({ eventType: 'damage', damage: 60 }));
    const row = defined(
      (
        await sql<{ shots_events: number; damage: string }[]>`
      SELECT shots_events, damage FROM player_weapon_stats WHERE player_id = ${ATTACKER}`
      )[0],
    );
    expect(row.shots_events).toBe(2);
    expect(Number(row.damage)).toBe(100);
  });

  it('records vehicle destruction through the drizzle executor', async () => {
    await applyCombatEventToDossier(
      drz,
      death({ eventType: 'vehicle_destroyed', weapon: 'BP_RPG7', victimVehicle: 'T72B3' }),
    );
    const row = defined(
      (
        await sql<{ destroyed_count: number }[]>`
      SELECT destroyed_count FROM player_vehicle_kills
      WHERE player_id = ${ATTACKER} AND victim_vehicle_asset_id = 'T72B3' AND weapon = 'BP_RPG7'`
      )[0],
    );
    expect(row.destroyed_count).toBe(1);
  });

  it('rolls back the aggregate delta when the drizzle transaction throws', async () => {
    await expect(
      drz.transaction(async (tx) => {
        await applyCombatEventToDossier(tx, death());
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    const { n } = defined(
      (await sql<{ n: number }[]>`SELECT COUNT(*)::int AS n FROM player_weapon_stats`)[0],
    );
    expect(n).toBe(0);
  });
});

describeIfDb('reconcileDossierAggregates — 48h window', () => {
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;

  it('reports drift for a recent gap and repair:true restores it', async () => {
    const recent = new Date(Date.now() - HOUR);
    await insertCombatEvent(sql, death({ occurredAt: recent }));
    await insertCombatEvent(sql, death({ occurredAt: new Date(recent.getTime() + 1000) }));

    const report = await reconcileDossierAggregates(sql, { windowHours: 48 });
    expect(report.discrepancies.weaponStats).toBeGreaterThan(0);
    expect(report.repaired).toBe(false);

    // A windowed drift check must never trigger the full-history rebuild.
    await expect(
      reconcileDossierAggregates(sql, { windowHours: 48, repair: true }),
    ).rejects.toThrow(/windowHours/);

    const repair = await reconcileDossierAggregates(sql, { repair: true });
    expect(repair.repaired).toBe(true);

    const row = defined(
      (
        await sql<{ kills: number }[]>`
      SELECT kills FROM player_weapon_stats WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`
      )[0],
    );
    expect(row.kills).toBe(2);

    const after = await reconcileDossierAggregates(sql, { windowHours: 48 });
    expect(after.discrepancies.total).toBe(0);
  });

  it('ignores an unapplied event older than the window that a full pass would flag', async () => {
    const old = new Date(Date.now() - 5 * DAY);
    await insertCombatEvent(sql, death({ occurredAt: old }));

    const full = await reconcileDossierAggregates(sql);
    expect(full.discrepancies.weaponStats).toBeGreaterThan(0);

    const windowed = await reconcileDossierAggregates(sql, { windowHours: 48 });
    expect(windowed.discrepancies.total).toBe(0);
  });

  it('does not flag a cumulative aggregate that exceeds the windowed recompute', async () => {
    await ingest(death({ occurredAt: new Date(Date.now() - 5 * DAY) }));
    await ingest(death({ occurredAt: new Date(Date.now() - HOUR) }));

    // Stored kills = 2 (all-time); the window only sees the recent kill (1). A naive equality check
    // would flag 1 != 2; the lower-bound check must not.
    const windowed = await reconcileDossierAggregates(sql, { windowHours: 48 });
    expect(windowed.discrepancies.total).toBe(0);

    const row = defined(
      (
        await sql<{ kills: number }[]>`
      SELECT kills FROM player_weapon_stats WHERE player_id = ${ATTACKER} AND weapon = 'BP_AK74'`
      )[0],
    );
    expect(row.kills).toBe(2);
  });
});

describeIfDb('reconcileDossierAggregates — retainedOnly', () => {
  // ATTACKER was first seen after the oldest retained event, so every event of theirs is retained.
  const LONG_AGO = new Date('2000-01-01T00:00:00Z');

  async function storeKills(playerId: string, kills: number): Promise<void> {
    await sql`
      INSERT INTO player_weapon_stats (player_id, weapon, kills, teamkills, shots_events)
      VALUES (${playerId}, 'BP_AK74', ${kills}, 0, 0)`;
  }

  async function storedKills(playerId: string): Promise<number | undefined> {
    const rows = await sql<{ kills: number }[]>`
      SELECT kills FROM player_weapon_stats WHERE player_id = ${playerId} AND weapon = 'BP_AK74'`;
    return rows[0]?.kills;
  }

  beforeEach(async () => {
    await sql`UPDATE players SET first_seen_at = now() WHERE id = ${ATTACKER}`;
    await sql`UPDATE players SET first_seen_at = ${LONG_AGO} WHERE id = ${EOS_ONLY}`;
  });

  // A stored kill count that exceeds the retained events: for ATTACKER a suicide counted as a kill,
  // for EOS_ONLY kills whose events were purged.
  async function seedOvercountedPlayers(): Promise<void> {
    await insertCombatEvent(sql, death({ occurredAt: new Date(monthStart.getTime() + 1000) }));
    await insertCombatEvent(
      sql,
      death({ victimPlayerId: ATTACKER, occurredAt: new Date(monthStart.getTime() + 2000) }),
    );
    await insertCombatEvent(
      sql,
      death({ attackerPlayerId: EOS_ONLY, occurredAt: new Date(monthStart.getTime() + 3000) }),
    );
    await storeKills(ATTACKER, 2);
    await storeKills(EOS_ONLY, 50);
  }

  it('dry-run counts only the players whose whole history is retained', async () => {
    await seedOvercountedPlayers();

    const everyone = await reconcileDossierAggregates(sql);
    const retained = await reconcileDossierAggregates(sql, { retainedOnly: true });

    expect(everyone.discrepancies.weaponStats).toBe(2);
    expect(retained.discrepancies.weaponStats).toBe(1);
    expect(retained.repaired).toBe(false);
    expect(await storedKills(ATTACKER)).toBe(2);
    expect(await storedKills(EOS_ONLY)).toBe(50);
  });

  it('repairs a retained player and leaves the totals of a player with older history alone', async () => {
    await seedOvercountedPlayers();

    const repair = await reconcileDossierAggregates(sql, { repair: true, retainedOnly: true });

    expect(repair.repaired).toBe(true);
    expect(await storedKills(ATTACKER)).toBe(1);
    expect(await storedKills(EOS_ONLY)).toBe(50);
    expect(
      (await reconcileDossierAggregates(sql, { retainedOnly: true })).discrepancies.total,
    ).toBe(0);
  });

  it('keeps a retained-only repair from wiping the rows of skipped players, in every table', async () => {
    await seedOvercountedPlayers();
    await sql`
      INSERT INTO player_vehicle_stats (player_id, vehicle_asset_id, kills)
      VALUES (${EOS_ONLY}, 'BTR82A', 7)`;
    await sql`
      INSERT INTO player_vehicle_kills (player_id, victim_vehicle_asset_id, weapon, destroyed_count)
      VALUES (${EOS_ONLY}, 'BMP2', 'BP_RPG7', 4)`;

    await reconcileDossierAggregates(sql, { repair: true, retainedOnly: true });

    const vehicle = await sql`SELECT 1 FROM player_vehicle_stats WHERE player_id = ${EOS_ONLY}`;
    const destroyed = await sql`SELECT 1 FROM player_vehicle_kills WHERE player_id = ${EOS_ONLY}`;
    expect(vehicle).toHaveLength(1);
    expect(destroyed).toHaveLength(1);
  });

  it('a full repair, unlike the retained-only one, lowers the older player to the retained events', async () => {
    await seedOvercountedPlayers();

    await reconcileDossierAggregates(sql, { repair: true });

    expect(await storedKills(EOS_ONLY)).toBe(1);
  });

  it('rejects a combination with the windowed check', async () => {
    await expect(
      reconcileDossierAggregates(sql, { retainedOnly: true, windowHours: 48 }),
    ).rejects.toThrow(/windowHours/);
  });

  it('treats nobody as retained when combat_events is empty', async () => {
    await storeKills(ATTACKER, 3);

    const result = await reconcileDossierAggregates(sql, { retainedOnly: true, repair: true });

    expect(result.discrepancies.total).toBe(0);
    expect(await storedKills(ATTACKER)).toBe(3);
  });
});

// The ingest parser stores the engine class (`BP_BTR80_RUS_Desert`); the aggregates are keyed by the
// catalog id the blueprint table names (`BTR80`), so the skins and factions of one vehicle share a row (#171).
describeIfDb('vehicle classes in the dossier aggregates (#171)', () => {
  const LONG_AGO = new Date('2000-01-01T00:00:00Z');

  async function vehicleStats(playerId: string) {
    return sql<{ vehicle_asset_id: string; kills: number; damage: string | null }[]>`
      SELECT vehicle_asset_id, kills, damage::text AS damage FROM player_vehicle_stats
      WHERE player_id = ${playerId} ORDER BY vehicle_asset_id`;
  }

  async function vehicleKills(playerId: string) {
    return sql<{ victim_vehicle_asset_id: string; weapon: string; destroyed_count: number }[]>`
      SELECT victim_vehicle_asset_id, weapon, destroyed_count FROM player_vehicle_kills
      WHERE player_id = ${playerId} ORDER BY victim_vehicle_asset_id, weapon`;
  }

  /** The events of one firefight, with the class names the log prints, from `start` on. */
  function vehicleFirefight(start: Date): DossierCombatEvent[] {
    const events: Partial<DossierCombatEvent>[] = [
      { eventType: 'death', attackerVehicle: 'BP_BTR80_RUS' },
      { eventType: 'death', attackerVehicle: 'BP_BTR80_RUS_Desert' },
      { eventType: 'damage', attackerVehicle: 'BP_BTR80_INS', damage: 25 },
      { eventType: 'death', attackerVehicle: 'BP_FakeHull_Test' },
      { eventType: 'death', attackerVehicle: 'BP_M1A2_Turret_Woodland' },
      { eventType: 'vehicle_destroyed', weapon: 'BP_RPG7', victimVehicle: 'BP_BMP1_INS' },
      { eventType: 'vehicle_destroyed', weapon: 'BP_RPG7', victimVehicle: 'BP_BMP1_MIL' },
      { eventType: 'vehicle_destroyed', weapon: 'BP_RPG7', victimVehicle: 'BP_FakeHull_Test' },
    ];
    return events.map((overrides, index) =>
      death({ ...overrides, occurredAt: new Date(start.getTime() + index) }),
    );
  }

  const expectedStats = [
    { vehicle_asset_id: 'BP_FakeHull_Test', kills: 1, damage: null },
    { vehicle_asset_id: 'BTR80', kills: 2, damage: '25' },
    { vehicle_asset_id: 'M1A2', kills: 1, damage: null },
  ];
  const expectedKills = [
    { victim_vehicle_asset_id: 'BMP1', weapon: 'BP_RPG7', destroyed_count: 2 },
    { victim_vehicle_asset_id: 'BP_FakeHull_Test', weapon: 'BP_RPG7', destroyed_count: 1 },
  ];

  it('stores one row per catalog vehicle and keeps a class outside the table as it is', async () => {
    for (const event of vehicleFirefight(monthStart)) await ingest(event);

    expect(await vehicleStats(ATTACKER)).toEqual(expectedStats);
    expect(await vehicleKills(ATTACKER)).toEqual(expectedKills);
  });

  it('stores the same rows when the events arrive as one batch', async () => {
    await applyCombatEventsToDossier(sql, vehicleFirefight(monthStart));

    expect(await vehicleStats(ATTACKER)).toEqual(expectedStats);
    expect(await vehicleKills(ATTACKER)).toEqual(expectedKills);
  });

  it('stores the same rows through the drizzle executor', async () => {
    await drz.transaction((tx) => applyCombatEventsToDossier(tx, vehicleFirefight(monthStart)));

    expect(await vehicleStats(ATTACKER)).toEqual(expectedStats);
  });

  it('reports no drift and rebuilds the same rows, in the full, retained and windowed paths', async () => {
    for (const event of vehicleFirefight(new Date(Date.now() - 60_000))) await ingest(event);
    await sql`UPDATE players SET first_seen_at = now() WHERE id = ${ATTACKER}`;

    for (const options of [{}, { retainedOnly: true }, { windowHours: 48 }]) {
      expect((await reconcileDossierAggregates(sql, options)).discrepancies.total).toBe(0);
    }

    await sql`DELETE FROM player_vehicle_stats`;
    await sql`DELETE FROM player_vehicle_kills`;
    expect((await reconcileDossierAggregates(sql)).discrepancies.total).toBe(5);
    await reconcileDossierAggregates(sql, { repair: true });

    expect(await vehicleStats(ATTACKER)).toEqual(expectedStats);
    expect(await vehicleKills(ATTACKER)).toEqual(expectedKills);
  });

  describe('backfill of rows stored before the table (retained-only repair)', () => {
    beforeEach(async () => {
      await sql`UPDATE players SET first_seen_at = now() WHERE id = ${ATTACKER}`;
      await sql`UPDATE players SET first_seen_at = ${LONG_AGO} WHERE id = ${EOS_ONLY}`;
      // What the previous release wrote for ATTACKER: one row per class name.
      for (const event of vehicleFirefight(monthStart)) await insertCombatEvent(sql, event);
      await sql`
        INSERT INTO player_vehicle_stats (player_id, vehicle_asset_id, kills, damage) VALUES
          (${ATTACKER}, 'BP_BTR80_RUS', 1, NULL),
          (${ATTACKER}, 'BP_BTR80_RUS_Desert', 1, NULL),
          (${ATTACKER}, 'BP_BTR80_INS', 0, 25),
          (${ATTACKER}, 'BP_FakeHull_Test', 1, NULL),
          (${ATTACKER}, 'BP_M1A2_Turret_Woodland', 1, NULL)`;
      await sql`
        INSERT INTO player_vehicle_kills (player_id, victim_vehicle_asset_id, weapon, destroyed_count) VALUES
          (${ATTACKER}, 'BP_BMP1_INS', 'BP_RPG7', 1),
          (${ATTACKER}, 'BP_BMP1_MIL', 'BP_RPG7', 1),
          (${ATTACKER}, 'BP_FakeHull_Test', 'BP_RPG7', 1)`;
      // A player whose events are gone: only the stored rows remember them.
      await sql`
        INSERT INTO player_vehicle_stats (player_id, vehicle_asset_id, kills) VALUES
          (${EOS_ONLY}, 'BP_BTR80_RUS', 40), (${EOS_ONLY}, 'BP_BTR80_RUS_Desert', 2)`;
      await sql`
        INSERT INTO player_vehicle_kills (player_id, victim_vehicle_asset_id, weapon, destroyed_count)
        VALUES (${EOS_ONLY}, 'BP_BMP1_INS', 'BP_RPG7', 9)`;
    });

    it('reports the legacy rows of the retained player as drift', async () => {
      const report = await reconcileDossierAggregates(sql, { retainedOnly: true });

      expect(report.discrepancies.vehicleStats).toBeGreaterThan(0);
      expect(report.discrepancies.vehicleKills).toBeGreaterThan(0);
      expect(report.repaired).toBe(false);
    });

    it('re-keys the retained player and leaves the rows of a player without events as they are', async () => {
      const repair = await reconcileDossierAggregates(sql, { repair: true, retainedOnly: true });

      expect(repair.repaired).toBe(true);
      expect(await vehicleStats(ATTACKER)).toEqual(expectedStats);
      expect(await vehicleKills(ATTACKER)).toEqual(expectedKills);
      expect(await vehicleStats(EOS_ONLY)).toEqual([
        { vehicle_asset_id: 'BP_BTR80_RUS', kills: 40, damage: null },
        { vehicle_asset_id: 'BP_BTR80_RUS_Desert', kills: 2, damage: null },
      ]);
      expect(await vehicleKills(EOS_ONLY)).toEqual([
        { victim_vehicle_asset_id: 'BP_BMP1_INS', weapon: 'BP_RPG7', destroyed_count: 9 },
      ]);
    });

    it('changes nothing on a second run', async () => {
      await reconcileDossierAggregates(sql, { repair: true, retainedOnly: true });

      const second = await reconcileDossierAggregates(sql, { repair: true, retainedOnly: true });

      expect(second.discrepancies.total).toBe(0);
      expect(second.repaired).toBe(false);
      expect(await vehicleStats(ATTACKER)).toEqual(expectedStats);
    });
  });
});
