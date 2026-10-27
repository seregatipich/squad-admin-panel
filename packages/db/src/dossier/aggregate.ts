import {
  canonicalVehicleAssetId,
  VEHICLE_BLUEPRINT_CATALOG_IDS,
} from '@squad/shared-config/vehicle-catalog';
import { sql as drizzleSql } from 'drizzle-orm';
import type postgres from 'postgres';
import type { CombatEventType } from '../schema/combat-events.js';

/**
 * Per-weapon and per-vehicle dossier aggregation.
 *
 * Two update paths keep the three aggregate tables (`player_weapon_stats`,
 * `player_vehicle_stats`, `player_vehicle_kills`) current:
 *
 * 1. **Incremental** — {@link applyCombatEventToDossier} (one event) and
 *    {@link applyCombatEventsToDossier} (a batch, one upsert per distinct
 *    aggregate row) UPSERT the aggregates for `combat_events` rows. A log-ingest
 *    writer calls them in the SAME transaction as the `combat_events` insert so
 *    a kill is reflected in the dossier within seconds. Because the aggregates live in their own tables,
 *    dropping an expired `combat_events` partition (retention is opt-in and keeps
 *    everything by default) never touches them — this is how the dossier keeps
 *    multi-year history.
 * 2. **Reconcile** — {@link reconcileDossierAggregates} recomputes the expected
 *    aggregates from the currently-retained `combat_events` and reports (or, when
 *    `repair` is set, restores) any drift, guarding against events missed while a
 *    worker was down. Report mode is safe to run on a schedule; repair rebuilds
 *    from retained events only and is therefore an explicit, opt-in operation.
 */

/** Minimal executor accepted by the aggregation helpers — a connection or a transaction. */
export type DossierSql = postgres.Sql | postgres.TransactionSql;

/**
 * A drizzle connection or transaction able to run a parametrized statement.
 * Matches the postgres-js drizzle client's `execute(sql`…`)` shape so log-ingest
 * can fold a combat event into the aggregates on the same drizzle transaction
 * that inserts the `combat_events` row.
 */
export interface DossierDrizzleExecutor {
  execute(query: unknown): Promise<unknown>;
}

/**
 * Executor accepted by {@link applyCombatEventToDossier}: a postgres.js
 * connection/transaction (used by the reconcile path and the DB tests) or a
 * drizzle connection/transaction (used by the log-ingest writer).
 */
export type DossierExecutor = DossierSql | DossierDrizzleExecutor;

/** A tagged-template SQL runner shared by both executor kinds. */
type SqlRunner = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;

/**
 * Normalizes either executor kind to a tagged-template runner. postgres.js `Sql`
 * is itself callable as a tagged template; a drizzle executor is wrapped so the
 * same `` sql`…` `` call sites route through `execute(drizzleSql`…`)`.
 */
function toSqlRunner(exec: DossierExecutor): SqlRunner {
  if (typeof exec === 'function') {
    const run = exec as (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
    return (strings, ...values) => run(strings, ...values);
  }
  const drizzle = exec;
  return (strings, ...values) => drizzle.execute(drizzleSql(strings, ...values));
}

/** A `combat_events` row projected to the fields the dossier aggregation needs. */
export interface DossierCombatEvent {
  eventType: CombatEventType;
  attackerPlayerId: string | null;
  /**
   * The death's victim. A death whose victim is the attacker (a suicide: own
   * grenade, own vehicle wreck) is never a kill, mirroring the match roster.
   */
  victimPlayerId: string | null;
  weapon: string | null;
  attackerVehicle: string | null;
  victimVehicle: string | null;
  /** Damage magnitude, or null when the source log line carried none. */
  damage: number | null;
  isTeamkill: boolean;
  occurredAt: Date;
}

async function upsertWeaponKill(
  sql: SqlRunner,
  playerId: string,
  weapon: string,
  killInc: number,
  teamkillInc: number,
  occurredAt: Date,
): Promise<void> {
  // Bind timestamps as ISO strings cast with ::timestamptz: postgres.js accepts a
  // raw Date, but the drizzle `execute(sql`…`)` path cannot serialize one.
  await sql`
    INSERT INTO player_weapon_stats
      (player_id, weapon, kills, teamkills, shots_events, damage, last_used_at)
    VALUES (${playerId}, ${weapon}, ${killInc}, ${teamkillInc}, 0, NULL, ${occurredAt.toISOString()}::timestamptz)
    ON CONFLICT (player_id, weapon) DO UPDATE SET
      kills = player_weapon_stats.kills + ${killInc},
      teamkills = player_weapon_stats.teamkills + ${teamkillInc},
      last_used_at = GREATEST(player_weapon_stats.last_used_at, EXCLUDED.last_used_at)
  `;
}

async function upsertWeaponDamage(
  sql: SqlRunner,
  playerId: string,
  weapon: string,
  shots: number,
  damage: number | null,
  occurredAt: Date,
): Promise<void> {
  await sql`
    INSERT INTO player_weapon_stats
      (player_id, weapon, kills, teamkills, shots_events, damage, last_used_at)
    VALUES (${playerId}, ${weapon}, 0, 0, ${shots}, ${damage}, ${occurredAt.toISOString()}::timestamptz)
    ON CONFLICT (player_id, weapon) DO UPDATE SET
      shots_events = player_weapon_stats.shots_events + ${shots},
      damage = CASE
        WHEN EXCLUDED.damage IS NULL THEN player_weapon_stats.damage
        ELSE COALESCE(player_weapon_stats.damage, 0) + EXCLUDED.damage
      END,
      last_used_at = GREATEST(player_weapon_stats.last_used_at, EXCLUDED.last_used_at)
  `;
}

async function upsertVehicleKill(
  sql: SqlRunner,
  playerId: string,
  vehicleAssetId: string,
  kills: number,
): Promise<void> {
  await sql`
    INSERT INTO player_vehicle_stats (player_id, vehicle_asset_id, kills, damage)
    VALUES (${playerId}, ${vehicleAssetId}, ${kills}, NULL)
    ON CONFLICT (player_id, vehicle_asset_id) DO UPDATE SET
      kills = player_vehicle_stats.kills + ${kills}
  `;
}

async function upsertVehicleDamage(
  sql: SqlRunner,
  playerId: string,
  vehicleAssetId: string,
  damage: number | null,
): Promise<void> {
  await sql`
    INSERT INTO player_vehicle_stats (player_id, vehicle_asset_id, kills, damage)
    VALUES (${playerId}, ${vehicleAssetId}, 0, ${damage})
    ON CONFLICT (player_id, vehicle_asset_id) DO UPDATE SET
      damage = CASE
        WHEN EXCLUDED.damage IS NULL THEN player_vehicle_stats.damage
        ELSE COALESCE(player_vehicle_stats.damage, 0) + EXCLUDED.damage
      END
  `;
}

async function upsertVehicleDestroyed(
  sql: SqlRunner,
  playerId: string,
  victimVehicleAssetId: string,
  weapon: string,
  destroyed: number,
): Promise<void> {
  await sql`
    INSERT INTO player_vehicle_kills
      (player_id, victim_vehicle_asset_id, weapon, destroyed_count)
    VALUES (${playerId}, ${victimVehicleAssetId}, ${weapon}, ${destroyed})
    ON CONFLICT (player_id, victim_vehicle_asset_id, weapon) DO UPDATE SET
      destroyed_count = player_vehicle_kills.destroyed_count + ${destroyed}
  `;
}

/** Summed deltas of one weapon row of one player across a batch of events. */
interface WeaponDelta {
  playerId: string;
  weapon: string;
  kills: number;
  teamkills: number;
  shots: number;
  /** Sum of the non-null damages, or null when no event carried one. */
  damage: number | null;
  lastUsedAt: Date;
}

/** Summed deltas of one (player, vehicle) row of `player_vehicle_stats`. */
interface VehicleDelta {
  playerId: string;
  vehicleAssetId: string;
  kills: number;
  /** An event dealt damage with this vehicle, so the row exists even if no damage value was logged. */
  damaged: boolean;
  /** Sum of the non-null damages, or null when no event carried one. */
  damage: number | null;
}

/** Summed destroyed counts of one (player, victim vehicle, weapon) row. */
interface VehicleKillDelta {
  playerId: string;
  victimVehicleAssetId: string;
  weapon: string;
  destroyed: number;
}

function addDamage(total: number | null, damage: number | null): number | null {
  if (damage === null) return total;
  return (total ?? 0) + damage;
}

/**
 * Incrementally folds a single combat event into the dossier aggregates.
 * Shorthand for {@link applyCombatEventsToDossier} with one event.
 *
 * @param exec - a postgres.js or drizzle connection/transaction; pass the
 *   transaction that inserts the event so the fold is atomic with it.
 * @param event - the combat event, projected to {@link DossierCombatEvent}.
 */
export async function applyCombatEventToDossier(
  exec: DossierExecutor,
  event: DossierCombatEvent,
): Promise<void> {
  await applyCombatEventsToDossier(exec, [event]);
}

/**
 * Incrementally folds a batch of combat events into the dossier aggregates
 * with one upsert per distinct aggregate row instead of one or two per event:
 * the events are summed per (player, weapon), (player, vehicle) and
 * (player, victim vehicle, weapon) first. The result equals applying the
 * events one by one with {@link applyCombatEventToDossier}.
 *
 * Idempotency is the caller's responsibility: pass exactly the events whose
 * `combat_events` rows were inserted (not replays), inside the same
 * transaction, otherwise counters double-count. Events that cannot map to a
 * player (`attackerPlayerId` null) or carry no weapon/vehicle are ignored. The
 * rows are written in key order, so concurrent batches touching the same rows
 * lock them in the same order and cannot deadlock.
 *
 * @param exec - a postgres.js or drizzle connection/transaction; pass the
 *   transaction that inserts the events so the fold is atomic with them.
 * @param batch - the combat events, projected to {@link DossierCombatEvent}.
 */
export async function applyCombatEventsToDossier(
  exec: DossierExecutor,
  batch: readonly DossierCombatEvent[],
): Promise<void> {
  const weapons = new Map<string, WeaponDelta>();
  const vehicles = new Map<string, VehicleDelta>();
  const vehicleKills = new Map<string, VehicleKillDelta>();

  const weaponRow = (playerId: string, weapon: string, occurredAt: Date): WeaponDelta => {
    const key = `${playerId}\u0000${weapon}`;
    const row = weapons.get(key) ?? {
      playerId,
      weapon,
      kills: 0,
      teamkills: 0,
      shots: 0,
      damage: null,
      lastUsedAt: occurredAt,
    };
    if (occurredAt > row.lastUsedAt) row.lastUsedAt = occurredAt;
    weapons.set(key, row);
    return row;
  };
  const vehicleRow = (playerId: string, vehicleAssetId: string): VehicleDelta => {
    const key = `${playerId}\u0000${vehicleAssetId}`;
    const row = vehicles.get(key) ?? {
      playerId,
      vehicleAssetId,
      kills: 0,
      damaged: false,
      damage: null,
    };
    vehicles.set(key, row);
    return row;
  };

  for (const event of batch) {
    const { attackerPlayerId, weapon, occurredAt } = event;
    if (!attackerPlayerId || !weapon) continue;
    const attackerVehicle = event.attackerVehicle && canonicalVehicleAssetId(event.attackerVehicle);
    const victimVehicle = event.victimVehicle && canonicalVehicleAssetId(event.victimVehicle);

    if (event.eventType === 'death') {
      // Same test as the SQL recomputations (`attacker_player_id IS DISTINCT FROM
      // victim_player_id`), so the incremental and rebuilt aggregates agree.
      const isSuicide = event.victimPlayerId === attackerPlayerId;
      const row = weaponRow(attackerPlayerId, weapon, occurredAt);
      if (!isSuicide) {
        if (event.isTeamkill) row.teamkills += 1;
        else row.kills += 1;
      }
      if (attackerVehicle && !event.isTeamkill && !isSuicide) {
        vehicleRow(attackerPlayerId, attackerVehicle).kills += 1;
      }
      continue;
    }

    if (event.eventType === 'damage') {
      // Splash on teammates and self-inflicted damage are not damage dealt (#271); the SQL
      // recomputations exclude the same rows.
      if (event.isTeamkill || event.victimPlayerId === attackerPlayerId) continue;
      const row = weaponRow(attackerPlayerId, weapon, occurredAt);
      row.shots += 1;
      row.damage = addDamage(row.damage, event.damage);
      if (attackerVehicle) {
        const vehicle = vehicleRow(attackerPlayerId, attackerVehicle);
        vehicle.damaged = true;
        vehicle.damage = addDamage(vehicle.damage, event.damage);
      }
      continue;
    }

    if (event.eventType === 'vehicle_destroyed' && victimVehicle) {
      const key = `${attackerPlayerId}\u0000${victimVehicle}\u0000${weapon}`;
      const row = vehicleKills.get(key) ?? {
        playerId: attackerPlayerId,
        victimVehicleAssetId: victimVehicle,
        weapon,
        destroyed: 0,
      };
      row.destroyed += 1;
      vehicleKills.set(key, row);
    }
  }

  const sql = toSqlRunner(exec);
  const byKey = <T>(rows: Map<string, T>) =>
    [...rows.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, row]) => row);

  for (const row of byKey(weapons)) {
    if (row.shots > 0) {
      await upsertWeaponDamage(
        sql,
        row.playerId,
        row.weapon,
        row.shots,
        row.damage,
        row.lastUsedAt,
      );
    }
    if (row.kills > 0 || row.teamkills > 0 || row.shots === 0) {
      await upsertWeaponKill(
        sql,
        row.playerId,
        row.weapon,
        row.kills,
        row.teamkills,
        row.lastUsedAt,
      );
    }
  }
  for (const row of byKey(vehicles)) {
    if (row.kills > 0) await upsertVehicleKill(sql, row.playerId, row.vehicleAssetId, row.kills);
    if (row.damaged) await upsertVehicleDamage(sql, row.playerId, row.vehicleAssetId, row.damage);
  }
  for (const row of byKey(vehicleKills)) {
    await upsertVehicleDestroyed(
      sql,
      row.playerId,
      row.victimVehicleAssetId,
      row.weapon,
      row.destroyed,
    );
  }
}

/** Per-table drift counts returned by {@link reconcileDossierAggregates}. */
export interface DossierDiscrepancies {
  weaponStats: number;
  vehicleStats: number;
  vehicleKills: number;
  total: number;
}

export interface ReconcileResult {
  discrepancies: DossierDiscrepancies;
  repaired: boolean;
}

type DossierAggregateTable =
  | 'player_weapon_stats'
  | 'player_vehicle_stats'
  | 'player_vehicle_kills';

/**
 * Players whose whole combat history is still in `combat_events`: those first
 * seen no earlier than the oldest retained event, so no event of theirs can
 * have been dropped with an aged-out partition. A player first seen earlier may
 * have kills that only the stored aggregate still remembers.
 */
function retainedPlayerIds(sql: DossierSql) {
  return sql`(SELECT p.id FROM players p WHERE p.first_seen_at >= (SELECT MIN(occurred_at) FROM combat_events))`;
}

/** `AND attacker_player_id IN (retained players)` when `retainedOnly`, nothing otherwise. */
function onlyRetainedAttackers(sql: DossierSql, retainedOnly: boolean) {
  return retainedOnly ? sql`AND attacker_player_id IN ${retainedPlayerIds(sql)}` : sql``;
}

/** The stored rows to compare: the whole table, or just the retained players' rows. */
function storedRows(sql: DossierSql, table: DossierAggregateTable, retainedOnly: boolean) {
  return retainedOnly
    ? sql`(SELECT * FROM ${sql(table)} WHERE player_id IN ${retainedPlayerIds(sql)})`
    : sql(table);
}

/**
 * `combat_events` with `canonical_attacker_vehicle` / `canonical_victim_vehicle` next to the raw
 * vehicle columns: the catalog id for a class of the blueprint table, the stored value otherwise.
 * It is the SQL form of `canonicalVehicleAssetId` (an exact match on the stored class), so the
 * recomputed vehicle aggregates are keyed like the rows the incremental writer produces. The
 * table travels as one JSON parameter (`::text::jsonb`: postgres.js would JSON-encode a string
 * that is typed `jsonb` a second time).
 */
function eventsWithCanonicalVehicles(sql: DossierSql) {
  const catalogIds = JSON.stringify(VEHICLE_BLUEPRINT_CATALOG_IDS);
  return sql`(
    SELECT ce.*,
      COALESCE(${catalogIds}::text::jsonb ->> ce.attacker_vehicle, ce.attacker_vehicle) AS canonical_attacker_vehicle,
      COALESCE(${catalogIds}::text::jsonb ->> ce.victim_vehicle, ce.victim_vehicle) AS canonical_victim_vehicle
    FROM combat_events ce
  )`;
}

async function countWeaponDrift(sql: DossierSql, retainedOnly: boolean): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    WITH expected AS (
      SELECT attacker_player_id AS player_id, weapon,
        COUNT(*) FILTER (WHERE event_type = 'death' AND NOT is_teamkill
          AND attacker_player_id IS DISTINCT FROM victim_player_id)::int AS kills,
        COUNT(*) FILTER (WHERE event_type = 'death' AND is_teamkill
          AND attacker_player_id IS DISTINCT FROM victim_player_id)::int AS teamkills,
        SUM(damage) FILTER (WHERE event_type = 'damage') AS damage,
        COUNT(*) FILTER (WHERE event_type = 'damage')::int AS shots_events,
        MAX(occurred_at) AS last_used_at
      FROM combat_events
      WHERE attacker_player_id IS NOT NULL AND weapon IS NOT NULL
        AND (event_type = 'death'
             OR (event_type = 'damage' AND NOT is_teamkill
                 AND attacker_player_id IS DISTINCT FROM victim_player_id))
        ${onlyRetainedAttackers(sql, retainedOnly)}
      GROUP BY attacker_player_id, weapon
    )
    SELECT COUNT(*)::int AS n
    FROM expected e
    FULL OUTER JOIN ${storedRows(sql, 'player_weapon_stats', retainedOnly)} s
      ON s.player_id = e.player_id AND s.weapon = e.weapon
    WHERE e.player_id IS NULL OR s.player_id IS NULL
      OR e.kills IS DISTINCT FROM s.kills
      OR e.teamkills IS DISTINCT FROM s.teamkills
      OR e.shots_events IS DISTINCT FROM s.shots_events
      OR e.damage IS DISTINCT FROM s.damage
      OR e.last_used_at IS DISTINCT FROM s.last_used_at
  `;
  return rows[0]?.n ?? 0;
}

async function countVehicleStatsDrift(sql: DossierSql, retainedOnly: boolean): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    WITH expected AS (
      SELECT attacker_player_id AS player_id, canonical_attacker_vehicle AS vehicle_asset_id,
        COUNT(*) FILTER (WHERE event_type = 'death')::int AS kills,
        SUM(damage) FILTER (WHERE event_type = 'damage') AS damage
      FROM ${eventsWithCanonicalVehicles(sql)} combat_events
      WHERE attacker_player_id IS NOT NULL AND canonical_attacker_vehicle IS NOT NULL
        AND ((event_type = 'death' AND NOT is_teamkill
              AND attacker_player_id IS DISTINCT FROM victim_player_id)
             OR (event_type = 'damage' AND NOT is_teamkill
                 AND attacker_player_id IS DISTINCT FROM victim_player_id))
        ${onlyRetainedAttackers(sql, retainedOnly)}
      GROUP BY attacker_player_id, canonical_attacker_vehicle
    )
    SELECT COUNT(*)::int AS n
    FROM expected e
    FULL OUTER JOIN ${storedRows(sql, 'player_vehicle_stats', retainedOnly)} s
      ON s.player_id = e.player_id AND s.vehicle_asset_id = e.vehicle_asset_id
    WHERE e.player_id IS NULL OR s.player_id IS NULL
      OR e.kills IS DISTINCT FROM s.kills
      OR e.damage IS DISTINCT FROM s.damage
  `;
  return rows[0]?.n ?? 0;
}

async function countVehicleKillsDrift(sql: DossierSql, retainedOnly: boolean): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    WITH expected AS (
      SELECT attacker_player_id AS player_id, canonical_victim_vehicle AS victim_vehicle_asset_id, weapon,
        COUNT(*)::int AS destroyed_count
      FROM ${eventsWithCanonicalVehicles(sql)} combat_events
      WHERE event_type = 'vehicle_destroyed'
        AND attacker_player_id IS NOT NULL AND canonical_victim_vehicle IS NOT NULL AND weapon IS NOT NULL
        ${onlyRetainedAttackers(sql, retainedOnly)}
      GROUP BY attacker_player_id, canonical_victim_vehicle, weapon
    )
    SELECT COUNT(*)::int AS n
    FROM expected e
    FULL OUTER JOIN ${storedRows(sql, 'player_vehicle_kills', retainedOnly)} s
      ON s.player_id = e.player_id
      AND s.victim_vehicle_asset_id = e.victim_vehicle_asset_id
      AND s.weapon = e.weapon
    WHERE e.player_id IS NULL OR s.player_id IS NULL
      OR e.destroyed_count IS DISTINCT FROM s.destroyed_count
  `;
  return rows[0]?.n ?? 0;
}

/**
 * Windowed drift counts restrict the recomputation to `combat_events` from the
 * last `windowHours` and only flag keys whose stored aggregate fails to reflect
 * that recent activity (row missing, or a counter below the windowed recompute).
 *
 * The comparison is deliberately expected-driven and "at least" rather than the
 * full-table equality: the stored aggregates are cumulative (they outlive any
 * `combat_events` retention window that is configured), so a windowed recompute
 * is always a lower bound. This never false-positives on aged-out partitions or
 * normal cumulative history, while still catching the catastrophic gap the reconcile guards against
 * (an aggregate that never received a recent event). Over-counts relative to the
 * window are expected and ignored; `damage`/`last_used_at` are omitted because a
 * lower-bound check is only meaningful for the monotonically-growing counters.
 */
async function countWeaponDriftWindowed(sql: DossierSql, windowHours: number): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    WITH expected AS (
      SELECT attacker_player_id AS player_id, weapon,
        COUNT(*) FILTER (WHERE event_type = 'death' AND NOT is_teamkill
          AND attacker_player_id IS DISTINCT FROM victim_player_id)::int AS kills,
        COUNT(*) FILTER (WHERE event_type = 'death' AND is_teamkill
          AND attacker_player_id IS DISTINCT FROM victim_player_id)::int AS teamkills,
        COUNT(*) FILTER (WHERE event_type = 'damage')::int AS shots_events
      FROM combat_events
      WHERE attacker_player_id IS NOT NULL AND weapon IS NOT NULL
        AND (event_type = 'death'
             OR (event_type = 'damage' AND NOT is_teamkill
                 AND attacker_player_id IS DISTINCT FROM victim_player_id))
        AND occurred_at >= now() - make_interval(hours => ${windowHours})
      GROUP BY attacker_player_id, weapon
    )
    SELECT COUNT(*)::int AS n
    FROM expected e
    LEFT JOIN player_weapon_stats s
      ON s.player_id = e.player_id AND s.weapon = e.weapon
    WHERE s.player_id IS NULL
      OR s.kills < e.kills
      OR s.teamkills < e.teamkills
      OR s.shots_events < e.shots_events
  `;
  return rows[0]?.n ?? 0;
}

async function countVehicleStatsDriftWindowed(
  sql: DossierSql,
  windowHours: number,
): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    WITH expected AS (
      SELECT attacker_player_id AS player_id, canonical_attacker_vehicle AS vehicle_asset_id,
        COUNT(*) FILTER (WHERE event_type = 'death')::int AS kills
      FROM ${eventsWithCanonicalVehicles(sql)} combat_events
      WHERE attacker_player_id IS NOT NULL AND canonical_attacker_vehicle IS NOT NULL
        AND ((event_type = 'death' AND NOT is_teamkill
              AND attacker_player_id IS DISTINCT FROM victim_player_id)
             OR (event_type = 'damage' AND NOT is_teamkill
                 AND attacker_player_id IS DISTINCT FROM victim_player_id))
        AND occurred_at >= now() - make_interval(hours => ${windowHours})
      GROUP BY attacker_player_id, canonical_attacker_vehicle
    )
    SELECT COUNT(*)::int AS n
    FROM expected e
    LEFT JOIN player_vehicle_stats s
      ON s.player_id = e.player_id AND s.vehicle_asset_id = e.vehicle_asset_id
    WHERE s.player_id IS NULL OR s.kills < e.kills
  `;
  return rows[0]?.n ?? 0;
}

async function countVehicleKillsDriftWindowed(
  sql: DossierSql,
  windowHours: number,
): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    WITH expected AS (
      SELECT attacker_player_id AS player_id, canonical_victim_vehicle AS victim_vehicle_asset_id, weapon,
        COUNT(*)::int AS destroyed_count
      FROM ${eventsWithCanonicalVehicles(sql)} combat_events
      WHERE event_type = 'vehicle_destroyed'
        AND attacker_player_id IS NOT NULL AND canonical_victim_vehicle IS NOT NULL AND weapon IS NOT NULL
        AND occurred_at >= now() - make_interval(hours => ${windowHours})
      GROUP BY attacker_player_id, canonical_victim_vehicle, weapon
    )
    SELECT COUNT(*)::int AS n
    FROM expected e
    LEFT JOIN player_vehicle_kills s
      ON s.player_id = e.player_id
      AND s.victim_vehicle_asset_id = e.victim_vehicle_asset_id
      AND s.weapon = e.weapon
    WHERE s.player_id IS NULL OR s.destroyed_count < e.destroyed_count
  `;
  return rows[0]?.n ?? 0;
}

/**
 * Rebuilds the three aggregate tables from every retained `combat_events` row,
 * or, with `retainedOnly`, only the rows of the players whose whole history is
 * still retained ({@link retainedPlayerIds}); every other player's rows are left
 * untouched. SHARE ROW EXCLUSIVE conflicts with the ROW EXCLUSIVE lock taken by
 * the incremental UPSERTs, so the rebuild waits for in-flight ingest
 * transactions and holds new ones off until it commits — no lost updates, no
 * unique violations against a concurrent upsert.
 */
async function rebuildFromEvents(
  sql: postgres.TransactionSql,
  retainedOnly: boolean,
): Promise<void> {
  const onlyRetainedStored = retainedOnly
    ? sql`WHERE player_id IN ${retainedPlayerIds(sql)}`
    : sql``;
  const onlyRetained = onlyRetainedAttackers(sql, retainedOnly);
  await sql`LOCK TABLE player_weapon_stats, player_vehicle_stats, player_vehicle_kills IN SHARE ROW EXCLUSIVE MODE`;
  await sql`DELETE FROM player_weapon_stats ${onlyRetainedStored}`;
  await sql`
    INSERT INTO player_weapon_stats
      (player_id, weapon, kills, teamkills, damage, shots_events, last_used_at)
    SELECT attacker_player_id, weapon,
      COUNT(*) FILTER (WHERE event_type = 'death' AND NOT is_teamkill
        AND attacker_player_id IS DISTINCT FROM victim_player_id)::int,
      COUNT(*) FILTER (WHERE event_type = 'death' AND is_teamkill
          AND attacker_player_id IS DISTINCT FROM victim_player_id)::int,
      SUM(damage) FILTER (WHERE event_type = 'damage'),
      COUNT(*) FILTER (WHERE event_type = 'damage')::int,
      MAX(occurred_at)
    FROM combat_events
    WHERE attacker_player_id IS NOT NULL AND weapon IS NOT NULL
      AND (event_type = 'death'
           OR (event_type = 'damage' AND NOT is_teamkill
               AND attacker_player_id IS DISTINCT FROM victim_player_id))
      ${onlyRetained}
    GROUP BY attacker_player_id, weapon
  `;
  await sql`DELETE FROM player_vehicle_stats ${onlyRetainedStored}`;
  await sql`
    INSERT INTO player_vehicle_stats (player_id, vehicle_asset_id, kills, damage)
    SELECT attacker_player_id, canonical_attacker_vehicle,
      COUNT(*) FILTER (WHERE event_type = 'death')::int,
      SUM(damage) FILTER (WHERE event_type = 'damage')
    FROM ${eventsWithCanonicalVehicles(sql)} combat_events
    WHERE attacker_player_id IS NOT NULL AND canonical_attacker_vehicle IS NOT NULL
      AND ((event_type = 'death' AND NOT is_teamkill
            AND attacker_player_id IS DISTINCT FROM victim_player_id)
           OR (event_type = 'damage' AND NOT is_teamkill
               AND attacker_player_id IS DISTINCT FROM victim_player_id))
      ${onlyRetained}
    GROUP BY attacker_player_id, canonical_attacker_vehicle
  `;
  await sql`DELETE FROM player_vehicle_kills ${onlyRetainedStored}`;
  await sql`
    INSERT INTO player_vehicle_kills
      (player_id, victim_vehicle_asset_id, weapon, destroyed_count)
    SELECT attacker_player_id, canonical_victim_vehicle, weapon, COUNT(*)::int
    FROM ${eventsWithCanonicalVehicles(sql)} combat_events
    WHERE event_type = 'vehicle_destroyed'
      AND attacker_player_id IS NOT NULL AND canonical_victim_vehicle IS NOT NULL AND weapon IS NOT NULL
      ${onlyRetained}
    GROUP BY attacker_player_id, canonical_victim_vehicle, weapon
  `;
}

export interface ReconcileOptions {
  /**
   * When true, rebuild the aggregate tables from the currently-retained
   * `combat_events` after measuring drift. Because the rebuild only sees retained
   * events, run repair mode only while the contributing partitions still exist,
   * or combine it with {@link ReconcileOptions.retainedOnly}. Rebuilt totals
   * REPLACE the stored ones: they drop for a player whose older events are gone.
   */
  repair?: boolean;
  /**
   * Restrict drift detection and `repair` to the players whose whole combat
   * history is still in `combat_events` (first seen no earlier than the oldest
   * retained event). Their stored totals are rebuilt from the events; every other
   * player's rows, whose totals may include events that aged out with a dropped
   * partition, are neither counted nor touched. Without `repair` it is the dry
   * run of exactly what a safe repair would rewrite. Cannot be combined with
   * `windowHours`.
   */
  retainedOnly?: boolean;
  /**
   * When set, restrict drift detection to `combat_events` from the last N hours
   * (the nightly guard uses 48). Windowed detection is a lower-bound check that
   * flags only aggregates failing to reflect recent activity, so it never
   * false-positives on aged-out partitions or normal cumulative history. It
   * cannot be combined with `repair`: the rebuild covers all retained events and
   * would wipe cumulative history that outlived its partitions.
   */
  windowHours?: number;
}

/**
 * Compares the stored dossier aggregates against a fresh recomputation from
 * `combat_events` and reports the drift; optionally repairs it.
 *
 * Report mode (default) is non-destructive and suitable for a scheduled guard
 * that alerts on discrepancies. Repair mode rebuilds the aggregate tables from
 * retained events and must be used deliberately (see {@link ReconcileOptions}).
 *
 * With `retainedOnly` set, detection and repair only cover the players whose whole
 * history is retained (see {@link ReconcileOptions.retainedOnly}).
 *
 * With `windowHours` set, detection only considers events from the last N hours
 * (see {@link ReconcileOptions.windowHours}); without it, the full-table equality
 * recompute is used.
 *
 * @returns per-table discrepancy counts and whether a repair was applied.
 */
export async function reconcileDossierAggregates(
  sql: postgres.Sql,
  options: ReconcileOptions = {},
): Promise<ReconcileResult> {
  const { windowHours } = options;
  const retainedOnly = options.retainedOnly ?? false;
  if (options.repair && windowHours != null) {
    throw new Error('reconcileDossierAggregates: repair cannot be combined with windowHours');
  }
  if (retainedOnly && windowHours != null) {
    throw new Error('reconcileDossierAggregates: retainedOnly cannot be combined with windowHours');
  }
  const weaponStats =
    windowHours != null
      ? await countWeaponDriftWindowed(sql, windowHours)
      : await countWeaponDrift(sql, retainedOnly);
  const vehicleStats =
    windowHours != null
      ? await countVehicleStatsDriftWindowed(sql, windowHours)
      : await countVehicleStatsDrift(sql, retainedOnly);
  const vehicleKills =
    windowHours != null
      ? await countVehicleKillsDriftWindowed(sql, windowHours)
      : await countVehicleKillsDrift(sql, retainedOnly);
  const discrepancies: DossierDiscrepancies = {
    weaponStats,
    vehicleStats,
    vehicleKills,
    total: weaponStats + vehicleStats + vehicleKills,
  };

  if (options.repair && discrepancies.total > 0) {
    await sql.begin((tx) => rebuildFromEvents(tx, retainedOnly));
    return { discrepancies, repaired: true };
  }

  return { discrepancies, repaired: false };
}
