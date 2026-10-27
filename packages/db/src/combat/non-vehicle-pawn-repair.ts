import { isVehiclePawnClass } from '@squad/shared-config';
import type postgres from 'postgres';

/** The `events` kinds whose payload carries `attacker_vehicle`: the combat lines and the vehicle lines. */
const EVENT_KINDS = [
  'combat_damage',
  'combat_wound',
  'combat_death',
  'vehicle_destroyed',
  'vehicle_damage',
];

/** Outcome of one UTC month of {@link repairNonVehiclePawns}. */
export interface NonVehiclePawnMonth {
  /** First day of the month, `YYYY-MM-DD`. */
  month: string;
  /** Distinct stored values of that month that the client export does not name as a vehicle. */
  pawnClasses: number;
  /** `combat_events` rows whose `attacker_vehicle` is one of them (the rows an apply clears). */
  combatEvents: number;
  /** `events` rows whose payload carries one of them as `attacker_vehicle`. */
  events: number;
}

/** Outcome of {@link repairNonVehiclePawns}. */
export interface NonVehiclePawnReport {
  /** `true` when the changes were committed; `false` for a dry run, which writes no row. */
  applied: boolean;
  months: NonVehiclePawnMonth[];
  /** `combat_events` rows changed; in a dry run, the rows an apply would change. */
  rowsChanged: number;
  /** `events` rows changed; in a dry run, the rows an apply would change. */
  eventsChanged: number;
}

/** What to rewrite. */
export interface NonVehiclePawnOptions {
  /** Commit the changes; the default is a dry run that updates nothing. */
  apply?: boolean;
  /** First month to process, `YYYY-MM`; default: the month of the oldest candidate. */
  fromMonth?: string;
  /** Last month to process, `YYYY-MM`; default: the month of the newest candidate. */
  toMonth?: string;
  /**
   * Receives the CSV lines `table,id,occurred_at,old_attacker_vehicle` of the rows of one month before
   * that month is committed, so a crash never leaves committed rows without their rollback record.
   * Required with `apply`.
   */
  writeDump?: (csvLines: string[]) => Promise<void>;
}

/** Column header of the rollback file written through {@link NonVehiclePawnOptions.writeDump}. */
export const NON_VEHICLE_PAWN_DUMP_HEADER = 'table,id,occurred_at,old_attacker_vehicle';

interface DumpRow {
  table: 'combat_events' | 'events';
  id: string;
  occurredAt: string;
  oldValue: string;
}

/**
 * Takes the pawns that are not vehicles out of the stored attacker vehicles (#288).
 *
 * Before the fix, the possess rule stored every pawn that is not a soldier as the vehicle the player
 * sits in: deployables (`SQDeployableChildActor_GEN_VARIABLE_BP_PP87Mortar_Baseplate_C_CAT`),
 * emplacements and classes the client export does not name. The rule here is the one live ingest
 * applies (`isVehiclePawnClass` of `@squad/shared-config`): a stored value that is neither a vehicle
 * blueprint nor a turret pawn of the build is cleared from `combat_events.attacker_vehicle`, and in
 * `events` the payload's `attacker_vehicle` becomes `null` and the value moves to `attacker_pawn`,
 * where live ingest now keeps it. Nothing else changes; rebuild the aggregates afterwards with
 * `pnpm db:dossier-reconcile --repair`.
 *
 * One transaction per UTC month, so a stop half-way has committed only whole months. A dry run never
 * updates a row: it counts what an apply would clear and rolls the transaction back. Idempotent: a
 * cleared row no longer carries the value, so a second run finds nothing.
 *
 * @param sql - Postgres client.
 * @param options - Dry run by default; see {@link NonVehiclePawnOptions}.
 * @returns Per-month counts and totals.
 * @throws Error when `apply` is set without `writeDump`, or when a month is not `YYYY-MM`.
 */
export async function repairNonVehiclePawns(
  sql: postgres.Sql,
  options: NonVehiclePawnOptions = {},
): Promise<NonVehiclePawnReport> {
  const apply = options.apply === true;
  if (apply && !options.writeDump) {
    throw new Error('apply needs writeDump: the rollback record of the rows it changes');
  }
  for (const month of [options.fromMonth, options.toMonth]) {
    if (month !== undefined && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new Error(`months are YYYY-MM, got ${month}`);
    }
  }

  const monthStarts = await sql<{ month: string }[]>`
    SELECT to_char(m, 'YYYY-MM-DD') AS month
    FROM (
      SELECT generate_series(
        date_trunc('month', least(c.first, e.first)),
        date_trunc('month', greatest(c.last, e.last)),
        interval '1 month'
      ) AS m
      FROM (
        SELECT min(occurred_at AT TIME ZONE 'UTC') AS first, max(occurred_at AT TIME ZONE 'UTC') AS last
        FROM combat_events WHERE attacker_vehicle IS NOT NULL
      ) c,
      (
        SELECT min(occurred_at AT TIME ZONE 'UTC') AS first, max(occurred_at AT TIME ZONE 'UTC') AS last
        FROM events
        WHERE kind = ANY(${sql.array(EVENT_KINDS)}) AND payload->>'attacker_vehicle' IS NOT NULL
      ) e
    ) months
    WHERE (${options.fromMonth ?? null}::text IS NULL OR m >= (${options.fromMonth ?? null}::text || '-01')::date)
      AND (${options.toMonth ?? null}::text IS NULL OR m <= (${options.toMonth ?? null}::text || '-01')::date)
    ORDER BY m
  `;

  const months: NonVehiclePawnMonth[] = [];
  for (const { month } of monthStarts) {
    months.push(await repairMonth(sql, month, apply ? options.writeDump : undefined));
  }
  return {
    applied: apply,
    months,
    rowsChanged: months.reduce((total, month) => total + month.combatEvents, 0),
    eventsChanged: months.reduce((total, month) => total + month.events, 0),
  };
}

/** Thrown inside the month transaction of a dry run so that it rolls back with the outcome attached. */
class DryRunRollback extends Error {
  constructor(readonly outcome: NonVehiclePawnMonth) {
    super('dry run');
  }
}

async function repairMonth(
  sql: postgres.Sql,
  month: string,
  writeDump: NonVehiclePawnOptions['writeDump'],
): Promise<NonVehiclePawnMonth> {
  try {
    return await sql.begin(async (tx) => {
      const { outcome, dump } = await repairMonthRows(tx, month, writeDump !== undefined);
      if (!writeDump) throw new DryRunRollback(outcome);
      await writeDump(dump);
      return outcome;
    });
  } catch (err) {
    if (err instanceof DryRunRollback) return err.outcome;
    throw err;
  }
}

function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

async function repairMonthRows(
  tx: postgres.TransactionSql,
  month: string,
  apply: boolean,
): Promise<{ outcome: NonVehiclePawnMonth; dump: string[] }> {
  // Month bounds are UTC instants computed here, so the session time zone cannot move them.
  const monthStart = `${month}T00:00:00Z`;
  const start = new Date(monthStart);
  const nextMonthStart = new Date(
    Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1),
  ).toISOString();

  const stored = await tx<{ value: string }[]>`
    SELECT attacker_vehicle AS value FROM combat_events
    WHERE occurred_at >= ${monthStart}::timestamptz AND occurred_at < ${nextMonthStart}::timestamptz
      AND attacker_vehicle IS NOT NULL
    UNION
    SELECT payload->>'attacker_vehicle' FROM events
    WHERE occurred_at >= ${monthStart}::timestamptz AND occurred_at < ${nextMonthStart}::timestamptz
      AND kind = ANY(${tx.array(EVENT_KINDS)}) AND payload->>'attacker_vehicle' IS NOT NULL
  `;
  const pawnClasses = stored.map((row) => row.value).filter((value) => !isVehiclePawnClass(value));
  const outcome: NonVehiclePawnMonth = {
    month,
    pawnClasses: pawnClasses.length,
    combatEvents: 0,
    events: 0,
  };
  if (pawnClasses.length === 0) return { outcome, dump: [] };

  const combatRows = await tx<{ id: string; occurred_at: string; value: string }[]>`
    SELECT id::text, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
           attacker_vehicle AS value
    FROM combat_events
    WHERE occurred_at >= ${monthStart}::timestamptz AND occurred_at < ${nextMonthStart}::timestamptz
      AND attacker_vehicle = ANY(${tx.array(pawnClasses)})
    ORDER BY occurred_at, id
  `;
  const eventRows = await tx<{ id: string; occurred_at: string; value: string }[]>`
    SELECT event_id::text AS id,
           to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
           payload->>'attacker_vehicle' AS value
    FROM events
    WHERE occurred_at >= ${monthStart}::timestamptz AND occurred_at < ${nextMonthStart}::timestamptz
      AND kind = ANY(${tx.array(EVENT_KINDS)})
      AND payload->>'attacker_vehicle' = ANY(${tx.array(pawnClasses)})
    ORDER BY occurred_at, event_id
  `;
  outcome.combatEvents = combatRows.length;
  outcome.events = eventRows.length;

  if (apply) {
    await tx`
      UPDATE combat_events SET attacker_vehicle = NULL
      WHERE occurred_at >= ${monthStart}::timestamptz AND occurred_at < ${nextMonthStart}::timestamptz
        AND attacker_vehicle = ANY(${tx.array(pawnClasses)})
    `;
    await tx`
      UPDATE events
      SET payload = jsonb_set(payload, '{attacker_vehicle}', 'null'::jsonb)
                    || jsonb_build_object('attacker_pawn', payload->>'attacker_vehicle')
      WHERE occurred_at >= ${monthStart}::timestamptz AND occurred_at < ${nextMonthStart}::timestamptz
        AND kind = ANY(${tx.array(EVENT_KINDS)})
        AND payload->>'attacker_vehicle' = ANY(${tx.array(pawnClasses)})
    `;
  }

  const dumpRows: DumpRow[] = [
    ...combatRows.map((row) => ({
      table: 'combat_events' as const,
      id: row.id,
      occurredAt: row.occurred_at,
      oldValue: row.value,
    })),
    ...eventRows.map((row) => ({
      table: 'events' as const,
      id: row.id,
      occurredAt: row.occurred_at,
      oldValue: row.value,
    })),
  ];
  return {
    outcome,
    dump: dumpRows.map((row) =>
      [row.table, row.id, row.occurredAt, csvField(row.oldValue)].join(','),
    ),
  };
}
