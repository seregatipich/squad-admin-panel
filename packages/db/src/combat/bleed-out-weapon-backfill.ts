import type postgres from 'postgres';

/**
 * Seconds between the last hit and the death that is still credited to it. Equal to the window of
 * `WoundTracker` in `worker-log-ingest` (`apps/workers/src/log-ingest/parser/wounds.ts`), which a
 * test in that package pins, so the backfill and live ingest give the same answer.
 */
export const BLEED_OUT_WINDOW_SECONDS = 300;

/** Outcome of one UTC month of {@link backfillBleedOutWeapons}. */
export interface BleedOutBackfillMonth {
  /** First day of the month, `YYYY-MM-DD`. */
  month: string;
  /** Deaths on a pawn class with an attacker row, before the run. */
  candidates: number;
  /** Deaths with no `events` row, resolved from `combat_events` by victim and attacker id. */
  resolvedById: number;
  /** Deaths with an `events` row, resolved through the victim name kept in `events.payload`. */
  resolvedByName: number;
  /** Candidates that stay on the pawn class: no qualifying hit was found in the retained rows. */
  unresolved: number;
}

/** Outcome of {@link backfillBleedOutWeapons}. */
export interface BleedOutBackfillReport {
  /** `true` when the changes were committed; `false` for a dry run, which writes no row of `combat_events`. */
  applied: boolean;
  months: BleedOutBackfillMonth[];
  /** Rows changed; in a dry run, the rows an apply would change (a dry run updates nothing). */
  rowsChanged: number;
  /** Oldest row still in `combat_events`; a death within the window after it may have lost its hit. */
  oldestCombatEvent: string | null;
  /** Oldest row still in `events`; the name-based pass cannot see further back. */
  oldestEvent: string | null;
  /** Unresolved candidates dated within the window after `oldestCombatEvent`: their hit may be in a dropped partition. */
  unresolvedAtRetentionEdge: number;
}

/** What to rewrite. */
export interface BleedOutBackfillOptions {
  /** Commit the changes; the default is a dry run that updates nothing. */
  apply?: boolean;
  /** First month to process, `YYYY-MM`; default: the month of the oldest candidate. */
  fromMonth?: string;
  /** Last month to process, `YYYY-MM`; default: the month of the newest candidate. */
  toMonth?: string;
  /**
   * Receives the CSV lines `id,occurred_at,old_weapon,new_weapon` of the rows of one month before
   * that month is committed, so a crash never leaves committed rows without their rollback record.
   * Required with `apply`.
   */
  writeDump?: (csvLines: string[]) => Promise<void>;
}

const PAWN_CAUSE = '^BP_Soldiers?_';

/** Thrown inside the month transaction of a dry run so that it rolls back with the outcome attached. */
class DryRunRollback extends Error {
  constructor(readonly outcome: MonthOutcome) {
    super('dry run');
  }
}

/**
 * Credits historic bleed-out kills to the weapon that downed the victim (#184).
 *
 * Before the fix, the `weapon` of a `death` row was the victim's own pawn class (`BP_Soldier_*`)
 * whenever a downed player died. The rule here is the one live ingest applies (`WoundTracker`):
 * the weapon of the last `wound` or `damage` by the same attacker on the same victim within
 * {@link BLEED_OUT_WINDOW_SECONDS} before the death, unless the victim was revived or died in
 * between, or a round started or the server exited in between (live ingest forgets every wound at
 * a new world and at a server exit; the stored rows that mark those points are the barriers). A
 * `damage` line dealt after the victim was already downed (a `wound` of the victim
 * within the window before it, no revive, death or barrier since) is not the hit that downed the victim and
 * is skipped. Only a death with an attacker row that still carries a pawn class is touched, a
 * self-inflicted one included (the weapon column names the cause; the aggregates keep excluding
 * self hits from kills and teamkills); every other column, `events` and the aggregates are left
 * alone (rebuild the aggregates afterwards with `pnpm db:dossier-reconcile`).
 *
 * Two passes per UTC month, each in the same transaction, and each death goes through exactly one:
 * 1. by victim name through `events.payload` for a death that has an `events` row. The log names
 *    the victim by display name only, which is the key live ingest uses, and `events` keeps every
 *    line, also those stored without a victim id (roster lag). The `combat_events` death is linked
 *    to its `events` row by server, timestamp, attacker, victim id and weapon, and a row is changed
 *    only when every matching event agrees;
 * 2. by player id inside `combat_events` for a death with no `events` row (a dropped partition).
 *    A hit stored without a victim id is invisible to this pass.
 *
 * A dry run never updates `combat_events`: it counts the rows an apply would change from the
 * resolved set, so no row version is written and no lock on a death row is taken.
 *
 * Idempotent: a changed row no longer carries a pawn class, so a second run finds nothing.
 * Retention-aware: the months from the first to the last candidate are planned (an empty one in
 * between reports zeros, one outside is never visited), a hit in a dropped partition simply is not
 * found and the death stays on the raw cause (reported as `unresolved`), and the report names the
 * oldest retained rows so the deaths at the retention edge can be told apart.
 *
 * @param sql - Postgres client.
 * @param options - Dry run by default; see {@link BleedOutBackfillOptions}.
 * @returns Per-month counts and totals.
 * @throws Error when `apply` is set without `writeDump`, or when a month is not `YYYY-MM`.
 */
export async function backfillBleedOutWeapons(
  sql: postgres.Sql,
  options: BleedOutBackfillOptions = {},
): Promise<BleedOutBackfillReport> {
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
        date_trunc('month', min(occurred_at AT TIME ZONE 'UTC')),
        date_trunc('month', max(occurred_at AT TIME ZONE 'UTC')),
        interval '1 month'
      ) AS m
      FROM combat_events
      WHERE event_type = 'death' AND weapon ~ ${PAWN_CAUSE} AND attacker_player_id IS NOT NULL
    ) months
    WHERE (${options.fromMonth ?? null}::text IS NULL OR m >= (${options.fromMonth ?? null}::text || '-01')::date)
      AND (${options.toMonth ?? null}::text IS NULL OR m <= (${options.toMonth ?? null}::text || '-01')::date)
    ORDER BY m
  `;

  const months: BleedOutBackfillMonth[] = [];
  let rowsChanged = 0;
  let unresolvedAtRetentionEdge = 0;
  for (const { month } of monthStarts) {
    const outcome = await backfillMonth(sql, month, apply ? options.writeDump : undefined);
    months.push(outcome.month);
    rowsChanged += outcome.rowsChanged;
    unresolvedAtRetentionEdge += outcome.unresolvedAtRetentionEdge;
  }

  const [oldest] = await sql<{ combat: string | null; events: string | null }[]>`
    SELECT
      (SELECT min(occurred_at) FROM combat_events)::text AS combat,
      (SELECT min(occurred_at) FROM events)::text AS events
  `;
  return {
    applied: apply,
    months,
    rowsChanged,
    oldestCombatEvent: oldest?.combat ?? null,
    oldestEvent: oldest?.events ?? null,
    unresolvedAtRetentionEdge,
  };
}

interface MonthOutcome {
  month: BleedOutBackfillMonth;
  rowsChanged: number;
  unresolvedAtRetentionEdge: number;
}

async function backfillMonth(
  sql: postgres.Sql,
  month: string,
  writeDump: BleedOutBackfillOptions['writeDump'],
): Promise<MonthOutcome> {
  try {
    return await sql.begin(async (tx) => {
      const { outcome, dump } = await planAndApplyMonth(tx, month, writeDump !== undefined);
      if (!writeDump) throw new DryRunRollback(outcome);
      await writeDump(dump);
      return outcome;
    });
  } catch (err) {
    if (err instanceof DryRunRollback) return err.outcome;
    throw err;
  }
}

async function planAndApplyMonth(
  tx: postgres.TransactionSql,
  month: string,
  apply: boolean,
): Promise<{ outcome: MonthOutcome; dump: string[] }> {
  const window = BLEED_OUT_WINDOW_SECONDS;
  // Month bounds are UTC instants computed here, so the session time zone cannot move them.
  const monthStart = `${month}T00:00:00Z`;
  const monthEnd = new Date(monthStart);
  const nextMonthStart = new Date(
    Date.UTC(monthEnd.getUTCFullYear(), monthEnd.getUTCMonth() + 1, 1),
  ).toISOString();
  await tx`
    CREATE TEMP TABLE bleed_out_candidates ON COMMIT DROP AS
    SELECT id, occurred_at, server_id, weapon, attacker_player_id, victim_player_id
    FROM combat_events
    WHERE event_type = 'death'
      AND occurred_at >= ${monthStart}::timestamptz AND occurred_at < ${nextMonthStart}::timestamptz
      AND weapon ~ ${PAWN_CAUSE}
      AND attacker_player_id IS NOT NULL
  `;
  const [{ count: candidates = 0 } = { count: 0 }] = await tx<{ count: number }[]>`
    SELECT count(*)::int AS count FROM bleed_out_candidates
  `;

  await tx`
    CREATE TEMP TABLE bleed_out_plan (
      id bigint NOT NULL,
      occurred_at timestamptz NOT NULL,
      old_weapon text NOT NULL,
      new_weapon text NOT NULL,
      pass text NOT NULL
    ) ON COMMIT DROP
  `;

  // The points where live ingest forgets every wound: a new world (`Bringing World`) and a server
  // exit. Only the exit and the starts of rounds are stored; a world change shows as the start of
  // the next round, or as the end of a round that was still open (`server_restarted`).
  await tx`
    CREATE TEMP TABLE bleed_out_barriers ON COMMIT DROP AS
    SELECT server_id, started_at AS at FROM matches
    WHERE started_at >= ${monthStart}::timestamptz - make_interval(secs => ${2 * window})
      AND started_at < ${nextMonthStart}::timestamptz
    UNION
    SELECT server_id, ended_at FROM matches
    WHERE end_reason IN ('server_crashed', 'server_restarted')
      AND ended_at >= ${monthStart}::timestamptz - make_interval(secs => ${2 * window})
      AND ended_at < ${nextMonthStart}::timestamptz
    UNION
    SELECT server_id, occurred_at FROM events
    WHERE kind IN ('match.started', 'server.stopped', 'server.crashed')
      AND server_id IS NOT NULL
      AND occurred_at >= ${monthStart}::timestamptz - make_interval(secs => ${2 * window})
      AND occurred_at < ${nextMonthStart}::timestamptz
  `;
  await tx`CREATE INDEX ON bleed_out_barriers (server_id, at)`;

  await tx`
    CREATE TEMP TABLE bleed_out_lines ON COMMIT DROP AS
    SELECT e.server_id, e.occurred_at, e.kind,
           lower(regexp_replace(btrim(coalesce(e.payload->>'victim_name', e.payload->>'revived_name', '')),
                                '\\s+', ' ', 'g')) AS victim_key,
           e.payload->>'attacker_player_id' AS attacker_id,
           e.payload->>'victim_player_id' AS victim_id,
           e.payload->>'weapon' AS weapon
    FROM events e
    WHERE e.kind IN ('combat_wound', 'combat_damage', 'combat_death', 'combat_revive')
      AND e.occurred_at >= ${monthStart}::timestamptz - make_interval(secs => ${2 * window})
      AND e.occurred_at < ${nextMonthStart}::timestamptz
  `;
  await tx`CREATE INDEX ON bleed_out_lines (server_id, victim_key, occurred_at)`;

  // The `events` row of each candidate death. It names the victim by display name, the key live
  // ingest uses, and the events beside it include the rows stored without a victim id.
  await tx`
    CREATE TEMP TABLE bleed_out_links ON COMMIT DROP AS
    SELECT c.id, c.occurred_at, c.weapon AS old_weapon,
           d.server_id, d.victim_key, d.attacker_id
    FROM bleed_out_candidates c
    JOIN bleed_out_lines d
      ON d.kind = 'combat_death'
     AND d.server_id = c.server_id
     AND d.occurred_at = c.occurred_at
     AND d.attacker_id = c.attacker_player_id::text
     AND d.victim_id IS NOT DISTINCT FROM c.victim_player_id::text
     AND d.weapon = c.weapon
    WHERE d.victim_key <> ''
  `;

  await tx`
    INSERT INTO bleed_out_plan
    SELECT d.id, d.occurred_at, d.old_weapon, h.weapon, 'name'
    FROM bleed_out_links d
    CROSS JOIN LATERAL (
      SELECT w.weapon
      FROM bleed_out_lines w
      WHERE w.kind IN ('combat_wound', 'combat_damage')
        AND w.server_id = d.server_id
        AND w.victim_key = d.victim_key
        AND w.attacker_id = d.attacker_id
        AND w.occurred_at <= d.occurred_at
        AND w.occurred_at >= d.occurred_at - make_interval(secs => ${window})
        AND w.weapon IS NOT NULL AND w.weapon !~ ${PAWN_CAUSE}
        AND NOT EXISTS (
          SELECT 1 FROM bleed_out_lines x
          WHERE x.server_id = d.server_id
            AND x.victim_key = d.victim_key
            AND x.kind IN ('combat_revive', 'combat_death')
            AND x.occurred_at > w.occurred_at AND x.occurred_at < d.occurred_at)
        AND NOT EXISTS (
          SELECT 1 FROM bleed_out_barriers b
          WHERE b.server_id = d.server_id AND b.at > w.occurred_at AND b.at < d.occurred_at)
        AND (w.kind = 'combat_wound' OR NOT EXISTS (
          SELECT 1 FROM bleed_out_lines k
          WHERE k.kind = 'combat_wound'
            AND k.server_id = d.server_id
            AND k.victim_key = d.victim_key
            AND k.occurred_at < w.occurred_at
            AND k.occurred_at >= w.occurred_at - make_interval(secs => ${window})
            AND NOT EXISTS (
              SELECT 1 FROM bleed_out_lines y
              WHERE y.server_id = d.server_id
                AND y.victim_key = d.victim_key
                AND y.kind IN ('combat_revive', 'combat_death')
                AND y.occurred_at > k.occurred_at AND y.occurred_at < w.occurred_at)
            AND NOT EXISTS (
              SELECT 1 FROM bleed_out_barriers b
              WHERE b.server_id = d.server_id AND b.at > k.occurred_at AND b.at < w.occurred_at)))
      ORDER BY w.occurred_at DESC
      LIMIT 1
    ) h
  `;

  // Only a death without an events row is paired by player id: combat_events carries no row for a
  // hit logged before the victim was in the roster, so this pass can miss the hit that decides.
  await tx`
    INSERT INTO bleed_out_plan
    SELECT d.id, d.occurred_at, d.weapon, h.weapon, 'id'
    FROM bleed_out_candidates d
    CROSS JOIN LATERAL (
      SELECT w.weapon
      FROM combat_events w
      WHERE w.event_type IN ('wound', 'damage')
        AND w.victim_player_id = d.victim_player_id
        AND w.attacker_player_id = d.attacker_player_id
        AND w.server_id = d.server_id
        AND (w.occurred_at, w.id) < (d.occurred_at, d.id)
        AND w.occurred_at >= d.occurred_at - make_interval(secs => ${window})
        AND w.weapon IS NOT NULL AND w.weapon !~ ${PAWN_CAUSE}
        AND NOT EXISTS (
          SELECT 1 FROM combat_events x
          WHERE x.server_id = d.server_id
            AND x.victim_player_id = d.victim_player_id
            AND x.event_type IN ('revive', 'death')
            AND (x.occurred_at, x.id) > (w.occurred_at, w.id)
            AND (x.occurred_at, x.id) < (d.occurred_at, d.id)
            AND x.occurred_at >= w.occurred_at AND x.occurred_at <= d.occurred_at)
        AND NOT EXISTS (
          SELECT 1 FROM bleed_out_barriers b
          WHERE b.server_id = d.server_id AND b.at > w.occurred_at AND b.at < d.occurred_at)
        AND (w.event_type = 'wound' OR NOT EXISTS (
          SELECT 1 FROM combat_events k
          WHERE k.event_type = 'wound'
            AND k.server_id = d.server_id
            AND k.victim_player_id = d.victim_player_id
            AND (k.occurred_at, k.id) < (w.occurred_at, w.id)
            AND k.occurred_at >= w.occurred_at - make_interval(secs => ${window})
            AND NOT EXISTS (
              SELECT 1 FROM combat_events y
              WHERE y.server_id = d.server_id
                AND y.victim_player_id = d.victim_player_id
                AND y.event_type IN ('revive', 'death')
                AND (y.occurred_at, y.id) > (k.occurred_at, k.id)
                AND (y.occurred_at, y.id) < (w.occurred_at, w.id)
                AND y.occurred_at >= k.occurred_at AND y.occurred_at <= w.occurred_at)
            AND NOT EXISTS (
              SELECT 1 FROM bleed_out_barriers b
              WHERE b.server_id = d.server_id AND b.at > k.occurred_at AND b.at < w.occurred_at)))
      ORDER BY w.occurred_at DESC, w.id DESC
      LIMIT 1
    ) h
    WHERE d.victim_player_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM bleed_out_links l WHERE l.id = d.id AND l.occurred_at = d.occurred_at)
  `;

  await tx`
    CREATE TEMP TABLE bleed_out_resolved ON COMMIT DROP AS
    SELECT id, occurred_at, old_weapon, min(new_weapon) AS new_weapon, min(pass) AS pass
    FROM bleed_out_plan
    GROUP BY id, occurred_at, old_weapon
    HAVING count(DISTINCT new_weapon) = 1
  `;
  const [{ byId = 0, byName = 0 } = { byId: 0, byName: 0 }] = await tx<
    { byId: number; byName: number }[]
  >`
    SELECT count(*) FILTER (WHERE pass = 'id')::int AS "byId",
           count(*) FILTER (WHERE pass = 'name')::int AS "byName"
    FROM bleed_out_resolved
  `;
  const dump = await tx<{ line: string }[]>`
    SELECT concat_ws(',', id, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                     old_weapon, new_weapon) AS line
    FROM bleed_out_resolved ORDER BY occurred_at, id
  `;
  const rowsChanged = apply
    ? (
        await tx`
          UPDATE combat_events c SET weapon = r.new_weapon
          FROM bleed_out_resolved r
          WHERE c.id = r.id AND c.occurred_at = r.occurred_at
          RETURNING c.id
        `
      ).length
    : dump.length;
  const [{ count: atEdge = 0 } = { count: 0 }] = await tx<{ count: number }[]>`
    SELECT count(*)::int AS count
    FROM bleed_out_candidates c
    WHERE NOT EXISTS (
        SELECT 1 FROM bleed_out_resolved r WHERE r.id = c.id AND r.occurred_at = c.occurred_at)
      AND c.occurred_at < (SELECT min(occurred_at) FROM combat_events)
        + make_interval(secs => ${window})
  `;

  return {
    outcome: {
      month: {
        month,
        candidates,
        resolvedById: byId,
        resolvedByName: byName,
        unresolved: candidates - byId - byName,
      },
      rowsChanged,
      unresolvedAtRetentionEdge: atEdge,
    },
    dump: dump.map((row) => row.line),
  };
}
