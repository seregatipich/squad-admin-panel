import type postgres from 'postgres';

const SECONDS_PER_HOUR = 3600;
const DAY_SECONDS = 86_400;

/**
 * Fallback threshold for the legacy concurrency sweep when no `economy_settings`
 * row exists (mirrors `economy_settings.seed_threshold`'s schema default). The
 * migration seeds the singleton row, so this only guards a genuinely
 * uninitialized database.
 */
const DEFAULT_SEED_THRESHOLD = 40;

/** Ledger reference type used for machine-generated daily presence accruals. */
export const DAILY_PRESENCE_REFERENCE_TYPE = 'daily_presence';

/** Ledger comment on the `adjust` row that forgives an unrecoverable accrual reduction. */
const SHORTFALL_ADJUST_COMMENT =
  'Автокомпенсация: пересчёт уменьшил уже потраченные начисления, баланс не может быть отрицательным';

/** Bonus transaction types written by the daily accrual job. */
export const ACCRUAL_TX_TYPES = ['earn_online', 'earn_boost', 'earn_seed'] as const;

/**
 * A single connected session, clipped to the accrual window, used to derive
 * seed time. `startSec`/`endSec` are epoch seconds; only sessions the player
 * was actually on the server for (online/boost, not queue) should be passed.
 */
export interface SeedSessionInterval {
  playerId: string;
  serverId: string;
  startSec: number;
  endSec: number;
}

/** A single `server.seeding_started`/`server.seeding_ended` transition, for one server. */
export interface SeedingTransitionEvent {
  type: 'started' | 'ended';
  atSec: number;
}

/** A reconstructed seeding window (epoch seconds), for one server. */
export interface SeedingWindow {
  startSec: number;
  endSec: number;
}

/**
 * Reconstructs the seeding windows for a single server from its ordered
 * `server.seeding_started` / `server.seeding_ended` transitions (SEED-1,
 * #140 — see `apps/workers/src/rcon/seeding.ts`).
 *
 * `transitions` must be sorted ascending by `atSec` and may include, as its
 * first element, the latest transition that occurred strictly before
 * `dayStartSec` (recovering whether the server was already seeding when the
 * day began); every other element must fall within `[dayStartSec,
 * dayEndSec]`. A window still open at `dayEndSec` (a `started` with no
 * matching `ended`) is closed there — pass `min(now, actualDayEnd)` as
 * `dayEndSec` so an in-progress window is clipped to "now" rather than
 * assumed to run to the end of the calendar day.
 *
 * Duplicate transitions are tolerated: a `started` while already seeding, or
 * an `ended` while already live, is a no-op (worker-rcon persists
 * transitions best-effort and can retry/duplicate one).
 *
 * @param transitions ordered transitions for one server (see above)
 * @param dayStartSec inclusive start of the accrual day, epoch seconds
 * @param dayEndSec end of the reconstruction window, already clipped to `now`
 * @returns seeding windows clipped to `[dayStartSec, dayEndSec]`
 */
export function computeSeedingWindows(
  transitions: SeedingTransitionEvent[],
  dayStartSec: number,
  dayEndSec: number,
): SeedingWindow[] {
  const windows: SeedingWindow[] = [];
  let seeding = false;
  let openStart: number | null = null;

  for (const transition of transitions) {
    if (transition.atSec < dayStartSec) {
      seeding = transition.type === 'started';
      continue;
    }
    if (transition.atSec > dayEndSec) break;

    if (transition.type === 'started') {
      if (!seeding) {
        seeding = true;
        openStart = Math.max(transition.atSec, dayStartSec);
      }
    } else if (seeding) {
      const start = openStart ?? dayStartSec;
      const end = Math.min(Math.max(transition.atSec, start), dayEndSec);
      if (end > start) windows.push({ startSec: start, endSec: end });
      seeding = false;
      openStart = null;
    }
  }

  if (seeding) {
    const start = openStart ?? dayStartSec;
    if (dayEndSec > start) windows.push({ startSec: start, endSec: dayEndSec });
  }

  return windows;
}

/**
 * Computes, per `player_id|server_id`, the seconds each connected session
 * overlaps its server's seeding windows (from {@link computeSeedingWindows}).
 * A session that crosses a seeding→live boundary contributes only the
 * portion inside the window.
 *
 * @param intervals connected sessions clipped to the accrual window
 * @param windowsByServer seeding windows keyed by `serverId`
 * @returns map keyed by `${playerId}|${serverId}` → seed seconds (integer)
 */
export function computeSeedSecondsWithinWindows(
  intervals: SeedSessionInterval[],
  windowsByServer: Map<string, SeedingWindow[]>,
): Map<string, number> {
  const result = new Map<string, number>();
  for (const interval of intervals) {
    if (interval.endSec <= interval.startSec) continue;
    const windows = windowsByServer.get(interval.serverId);
    if (!windows || windows.length === 0) continue;

    let seconds = 0;
    for (const window of windows) {
      const overlapStart = Math.max(interval.startSec, window.startSec);
      const overlapEnd = Math.min(interval.endSec, window.endSec);
      if (overlapEnd > overlapStart) seconds += overlapEnd - overlapStart;
    }
    if (seconds > 0) {
      const key = `${interval.playerId}|${interval.serverId}`;
      result.set(key, (result.get(key) ?? 0) + seconds);
    }
  }
  return result;
}

/**
 * Compute, per `player_id|server_id`, the number of seconds each player was
 * connected while the concurrent player count on that server was strictly below
 * `threshold` ("seed" time — keeping a low-population server alive).
 *
 * A sweep line over the session boundaries splits the window into intervals of
 * constant concurrency; every interval whose active-session count is below the
 * threshold contributes its duration to each session active in it. Intervals
 * must already be clipped to the target window. Concurrency is measured as the
 * number of overlapping sessions (one per connected player).
 *
 * @param intervals connected sessions clipped to the window
 * @param threshold population below which time counts as seed time
 * @returns map keyed by `${playerId}|${serverId}` → seed seconds (integer)
 */
export function computeSeedSecondsByPlayerServer(
  intervals: SeedSessionInterval[],
  threshold: number,
): Map<string, number> {
  const result = new Map<string, number>();
  if (threshold <= 0) return result;

  const byServer = new Map<string, SeedSessionInterval[]>();
  for (const interval of intervals) {
    if (interval.endSec <= interval.startSec) continue;
    let list = byServer.get(interval.serverId);
    if (!list) {
      list = [];
      byServer.set(interval.serverId, list);
    }
    list.push(interval);
  }

  for (const list of byServer.values()) {
    const startsAt = new Map<number, SeedSessionInterval[]>();
    const endsAt = new Map<number, SeedSessionInterval[]>();
    for (const interval of list) {
      const starting = startsAt.get(interval.startSec) ?? [];
      starting.push(interval);
      startsAt.set(interval.startSec, starting);
      const ending = endsAt.get(interval.endSec) ?? [];
      ending.push(interval);
      endsAt.set(interval.endSec, ending);
    }
    const boundaries = [...new Set([...startsAt.keys(), ...endsAt.keys()])].sort((a, b) => a - b);

    // Sessions active between the current boundary and the next one. Contributions
    // are only enumerated while the set is below the threshold, so each interval
    // costs O(threshold) at most and the whole sweep is O(N log N).
    const active = new Set<SeedSessionInterval>();
    for (let i = 0; i < boundaries.length - 1; i += 1) {
      const from = boundaries[i] as number;
      const to = boundaries[i + 1] as number;
      for (const ended of endsAt.get(from) ?? []) active.delete(ended);
      for (const started of startsAt.get(from) ?? []) active.add(started);
      if (active.size === 0 || active.size >= threshold) continue;
      const duration = to - from;
      for (const s of active) {
        const key = `${s.playerId}|${s.serverId}`;
        result.set(key, (result.get(key) ?? 0) + duration);
      }
    }
  }
  return result;
}

export interface AccrueDailyBonusesInput {
  /** UTC day to accrue, `YYYY-MM-DD`. */
  day: string;
  /** Reference clock; open sessions are treated as ending at `now`. */
  now?: Date;
}

export interface AccrueDailyBonusesResult {
  day: string;
  /** False when `economy_settings.economy_enabled` is off — nothing is written. */
  economyEnabled: boolean;
  /** Distinct players whose ledger changed on this run. */
  playersAccrued: number;
  /** Number of `earn_*` ledger rows written this run. */
  transactionsWritten: number;
  /** Net change applied to `players.bonus_balance` across all players. */
  balanceDelta: number;
  /**
   * Bonuses forgiven through compensating `adjust` rows because a negative
   * recompute delta exceeded a player's remaining balance (#18).
   */
  shortfallForgiven: number;
}

interface SettingsRow {
  k_online: number;
  k_boost: number;
  k_seed: number;
  seed_threshold: number;
  economy_enabled: boolean;
}

interface SessionRow {
  player_id: string;
  server_id: string;
  start_sec: number;
  end_sec: number;
}

interface PresenceAggRow {
  player_id: string;
  online_seconds: number;
  boost_seconds: number;
  seed_seconds: number;
}

/** `events.kind` values for the SEED-1 (#140) seeding state-machine transitions. */
const SEEDING_EVENT_KINDS = ['server.seeding_started', 'server.seeding_ended'] as const;

interface SeedingEventRow {
  server_id: string;
  kind: string;
  at_sec: number;
}

function toTransition(row: SeedingEventRow): SeedingTransitionEvent {
  return {
    type: row.kind === 'server.seeding_started' ? 'started' : 'ended',
    atSec: Math.floor(Number(row.at_sec)),
  };
}

/**
 * Accrue online/boost/seed bonuses for every player with presence on `day`.
 *
 * Runs after {@link recomputeDailyPresence} has (re)built `player_daily_presence`
 * for the day. Steps, all in one transaction:
 *  1. read `economy_settings`;
 *  2. derive `seed_seconds` per (player, server) from the day's connected
 *     sessions (every session overlapping the day, however long ago it
 *     connected — the same rule as {@link recomputeDailyPresence}): for a server that has ever emitted a `server.seeding_started`/
 *     `server.seeding_ended` event (SEED-1, #140), seed time is the
 *     intersection of the player's connected sessions with that server's
 *     reconstructed seeding windows ({@link computeSeedingWindows} /
 *     {@link computeSeedSecondsWithinWindows}); servers with no seeding
 *     events at all fall back to the legacy concurrency-vs-`seed_threshold`
 *     sweep ({@link computeSeedSecondsByPlayerServer}), preserving behavior
 *     for history predating SEED-1. The result is persisted into
 *     `player_daily_presence.seed_seconds`. This attribution runs regardless
 *     of `economy_settings.economy_enabled`: seeding accounting feeds the
 *     LEAD-6 seeding leaderboard and must not be gated on the monetization
 *     flag (#177);
 *  3. if the economy is disabled, stop here — `seed_seconds` is persisted but
 *     no ledger rows or balances are touched;
 *  4. for each player, compute `round(k × seconds / 3600)` per bonus type and
 *     write one `earn_online`/`earn_boost`/`earn_seed` transaction each
 *     (`reference = (player_id, day)`), skipping zero amounts;
 *  5. keep `players.bonus_balance` in sync. A recompute can shrink a day's
 *     accrual (a lowered coefficient, retroactive seed attribution, late
 *     sessions); when the player already spent it and the balance cannot
 *     absorb the negative delta, the balance stops at zero and the uncovered
 *     part is forgiven with an `adjust` row (`reference = (player_id, day)`),
 *     so one player's spend never fails the whole day's transaction (#18).
 *
 * Idempotent: existing accrual rows for the day are deleted and replaced, and
 * the balance is adjusted by the net delta, so re-running for the same day never
 * double-counts. A forgiveness `adjust` row is permanent: the ledger still sums
 * to the balance, and later re-runs compare against the reduced accrual. Accruals are machine-generated and intentionally not written to
 * `audit_log`.
 *
 * Note: switching a server's attribution from the threshold sweep to
 * seeding-window intersection (the moment its first seeding event lands)
 * changes that day's `seed_seconds` retroactively for any day still inside
 * the worker's recompute window; this is expected and idempotent.
 *
 * @param sql postgres.js connection
 * @param input target day and reference clock
 * @returns a summary suitable for worker observability
 */
export async function accrueDailyBonuses(
  sql: postgres.Sql,
  input: AccrueDailyBonusesInput,
): Promise<AccrueDailyBonusesResult> {
  const { day } = input;
  const now = input.now ?? new Date();
  const dayStartSec = Math.floor(Date.parse(`${day}T00:00:00.000Z`) / 1000);
  if (!Number.isFinite(dayStartSec)) throw new Error(`invalid day: ${day}`);
  const dayEndSec = dayStartSec + DAY_SECONDS;

  return sql.begin(async (tx) => {
    // Serialize concurrent accrual runs for the same day (e.g. presence-daily's
    // regular tick racing a one-off `COPLAY_FULL_REBUILD=1` re-run): without
    // this, two transactions can both DELETE-then-INSERT before either commits,
    // each computing its own `removedSum` against a stale view of the ledger
    // and double-accruing the day's bonus (#1102).
    await tx`SELECT pg_advisory_xact_lock(hashtext('economy-accrual:' || ${day}))`;

    const [settings] = await tx<SettingsRow[]>`
      SELECT k_online, k_boost, k_seed, seed_threshold, economy_enabled
      FROM economy_settings
      WHERE id = 1
    `;

    const seedThreshold = Number(settings?.seed_threshold ?? DEFAULT_SEED_THRESHOLD);

    const sessions = await tx<SessionRow[]>`
      SELECT
        player_id,
        server_id,
        EXTRACT(EPOCH FROM connected_at)::double precision AS start_sec,
        EXTRACT(EPOCH FROM COALESCE(disconnected_at, ${now}::timestamptz))::double precision AS end_sec
      FROM player_sessions
      WHERE COALESCE(mode, 'online') <> 'queue'
        AND connected_at < to_timestamp(${dayEndSec})
        AND (
          disconnected_at > to_timestamp(${dayStartSec})
          OR (disconnected_at IS NULL AND ${now}::timestamptz > to_timestamp(${dayStartSec}))
        )
    `;

    const intervals: SeedSessionInterval[] = sessions.map((s) => ({
      playerId: s.player_id,
      serverId: s.server_id,
      startSec: Math.max(Math.floor(Number(s.start_sec)), dayStartSec),
      endSec: Math.min(Math.floor(Number(s.end_sec)), dayEndSec),
    }));

    const nowSec = Math.floor(now.getTime() / 1000);
    const effectiveDayEnd = Math.min(dayEndSec, nowSec);

    const inDaySeedingEvents = await tx<SeedingEventRow[]>`
      SELECT server_id, kind, EXTRACT(EPOCH FROM occurred_at)::double precision AS at_sec
      FROM events
      WHERE kind = ANY(${SEEDING_EVENT_KINDS})
        AND server_id IS NOT NULL
        AND occurred_at >= to_timestamp(${dayStartSec})
        AND occurred_at < to_timestamp(${dayEndSec})
      ORDER BY server_id, occurred_at ASC
    `;
    const preDaySeedingEvents = await tx<SeedingEventRow[]>`
      SELECT DISTINCT ON (server_id)
        server_id, kind, EXTRACT(EPOCH FROM occurred_at)::double precision AS at_sec
      FROM events
      WHERE kind = ANY(${SEEDING_EVENT_KINDS})
        AND server_id IS NOT NULL
        AND occurred_at < to_timestamp(${dayStartSec})
      ORDER BY server_id, occurred_at DESC
    `;

    const inDayByServer = new Map<string, SeedingTransitionEvent[]>();
    for (const row of inDaySeedingEvents) {
      const list = inDayByServer.get(row.server_id) ?? [];
      list.push(toTransition(row));
      inDayByServer.set(row.server_id, list);
    }
    const preDayByServer = new Map<string, SeedingTransitionEvent>();
    for (const row of preDaySeedingEvents) {
      preDayByServer.set(row.server_id, toTransition(row));
    }

    const seedingServerIds = new Set<string>([...preDayByServer.keys(), ...inDayByServer.keys()]);

    const windowsByServer = new Map<string, SeedingWindow[]>();
    for (const serverId of seedingServerIds) {
      const preDay = preDayByServer.get(serverId);
      const transitions: SeedingTransitionEvent[] = preDay ? [preDay] : [];
      transitions.push(...(inDayByServer.get(serverId) ?? []));
      windowsByServer.set(
        serverId,
        computeSeedingWindows(transitions, dayStartSec, effectiveDayEnd),
      );
    }

    const windowIntervals = intervals.filter((i) => seedingServerIds.has(i.serverId));
    const fallbackIntervals = intervals.filter((i) => !seedingServerIds.has(i.serverId));

    const seedByKey = computeSeedSecondsWithinWindows(windowIntervals, windowsByServer);
    for (const [key, seconds] of computeSeedSecondsByPlayerServer(
      fallbackIntervals,
      seedThreshold,
    )) {
      seedByKey.set(key, (seedByKey.get(key) ?? 0) + seconds);
    }

    await tx`UPDATE player_daily_presence SET seed_seconds = 0 WHERE day = ${day}::date`;
    // One set-based UPDATE instead of one round-trip per (player, server) key
    // (#1107): a busy day can have thousands of entries in `seedByKey`.
    const seedRows = [...seedByKey]
      .map(([key, seconds]) => {
        const [playerId, serverId] = key.split('|');
        return playerId && serverId ? { player_id: playerId, server_id: serverId, seconds } : null;
      })
      .filter(
        (row): row is { player_id: string; server_id: string; seconds: number } => row !== null,
      );
    if (seedRows.length > 0) {
      await tx`
        UPDATE player_daily_presence pdp
        SET seed_seconds = updates.seconds
        FROM jsonb_to_recordset(${tx.json(seedRows)})
          AS updates(player_id uuid, server_id uuid, seconds int)
        WHERE pdp.day = ${day}::date
          AND pdp.player_id = updates.player_id
          AND pdp.server_id = updates.server_id
      `;
    }

    if (!settings?.economy_enabled) {
      return {
        day,
        economyEnabled: false,
        playersAccrued: 0,
        transactionsWritten: 0,
        balanceDelta: 0,
        shortfallForgiven: 0,
      };
    }

    const kOnline = Number(settings.k_online);
    const kBoost = Number(settings.k_boost);
    const kSeed = Number(settings.k_seed);

    const aggregates = await tx<PresenceAggRow[]>`
      SELECT
        player_id,
        SUM(online_seconds)::bigint AS online_seconds,
        SUM(boost_seconds)::bigint AS boost_seconds,
        SUM(seed_seconds)::bigint AS seed_seconds
      FROM player_daily_presence
      WHERE day = ${day}::date
      GROUP BY player_id
    `;

    // Set-based ledger rewrite (#1107): one DELETE, one INSERT, one balance
    // read and one balance UPDATE for the whole day instead of a round-trip
    // per player, so the `players` row locks are held for milliseconds and VIP
    // grants (`SELECT ... FOR UPDATE`) no longer queue behind a long loop.
    const desiredRows: Array<{
      player_id: string;
      type: (typeof ACCRUAL_TX_TYPES)[number];
      amount: number;
    }> = [];
    for (const row of aggregates) {
      const hours = {
        earn_online: (kOnline * Number(row.online_seconds)) / SECONDS_PER_HOUR,
        earn_boost: (kBoost * Number(row.boost_seconds)) / SECONDS_PER_HOUR,
        earn_seed: (kSeed * Number(row.seed_seconds)) / SECONDS_PER_HOUR,
      } as const;
      for (const type of ACCRUAL_TX_TYPES) {
        desiredRows.push({ player_id: row.player_id, type, amount: Math.round(hours[type]) });
      }
    }
    const playerIds = aggregates.map((row) => row.player_id);

    const removed =
      playerIds.length === 0
        ? []
        : await tx<{ player_id: string; amount: number }[]>`
            DELETE FROM bonus_transactions
            WHERE player_id = ANY(${playerIds}::uuid[])
              AND reference_type = ${DAILY_PRESENCE_REFERENCE_TYPE}
              AND reference_id = ${day}
              AND type IN ('earn_online', 'earn_boost', 'earn_seed')
            RETURNING player_id, amount
          `;
    const removedByPlayer = new Map<string, number>();
    for (const r of removed) {
      removedByPlayer.set(r.player_id, (removedByPlayer.get(r.player_id) ?? 0) + Number(r.amount));
    }

    const insertRows = desiredRows.filter((r) => r.amount !== 0);
    if (insertRows.length > 0) {
      await tx`
        INSERT INTO bonus_transactions
          (player_id, amount, type, reference_type, reference_id, created_at)
        SELECT r.player_id, r.amount, r.type, ${DAILY_PRESENCE_REFERENCE_TYPE}, ${day},
               to_timestamp(${dayStartSec})
        FROM jsonb_to_recordset(${tx.json(insertRows)})
          AS r(player_id uuid, type text, amount int)
      `;
    }
    const addedByPlayer = new Map<string, number>();
    for (const r of insertRows) {
      addedByPlayer.set(r.player_id, (addedByPlayer.get(r.player_id) ?? 0) + r.amount);
    }

    const deltaByPlayer = new Map<string, number>();
    for (const playerId of playerIds) {
      deltaByPlayer.set(
        playerId,
        (addedByPlayer.get(playerId) ?? 0) - (removedByPlayer.get(playerId) ?? 0),
      );
    }

    // A recompute can shrink an accrual the player has already spent
    // (coefficient lowered, seed time re-attributed, late sessions). The
    // balance must never go negative (`players_bonus_balance_nonneg_chk`),
    // so the part it cannot cover is forgiven through an `adjust` row that
    // keeps the ledger summing to the balance. Locks are taken in id order so
    // concurrent writers cannot deadlock against this batch.
    const shrinkingIds = [...deltaByPlayer].filter(([, delta]) => delta < 0).map(([id]) => id);
    const shortfallByPlayer = new Map<string, number>();
    if (shrinkingIds.length > 0) {
      const balances = await tx<{ id: string; bonus_balance: number }[]>`
        SELECT id, bonus_balance FROM players
        WHERE id = ANY(${shrinkingIds}::uuid[])
        ORDER BY id
        FOR UPDATE
      `;
      for (const { id, bonus_balance } of balances) {
        const delta = deltaByPlayer.get(id) ?? 0;
        const shortfall = Math.max(0, -(Number(bonus_balance) + delta));
        if (shortfall > 0) shortfallByPlayer.set(id, shortfall);
      }
      if (shortfallByPlayer.size > 0) {
        await tx`
          INSERT INTO bonus_transactions
            (player_id, amount, type, reference_type, reference_id, comment, created_at)
          SELECT r.player_id, r.amount, 'adjust', ${DAILY_PRESENCE_REFERENCE_TYPE}, ${day},
                 ${SHORTFALL_ADJUST_COMMENT}, to_timestamp(${dayStartSec})
          FROM jsonb_to_recordset(${tx.json(
            [...shortfallByPlayer].map(([player_id, amount]) => ({ player_id, amount })),
          )}) AS r(player_id uuid, amount int)
        `;
      }
    }

    const balanceChanges = [...deltaByPlayer]
      .map(([player_id, delta]) => ({
        player_id,
        change: delta + (shortfallByPlayer.get(player_id) ?? 0),
      }))
      .filter((row) => row.change !== 0);
    if (balanceChanges.length > 0) {
      await tx`
        UPDATE players
        SET bonus_balance = bonus_balance + c.change, updated_at = now()
        FROM jsonb_to_recordset(${tx.json(balanceChanges)}) AS c(player_id uuid, change int)
        WHERE players.id = c.player_id
      `;
    }

    const playersAccrued = playerIds.filter(
      (id) => (addedByPlayer.get(id) ?? 0) !== 0 || (removedByPlayer.get(id) ?? 0) !== 0,
    ).length;
    const transactionsWritten = insertRows.length;
    const balanceDelta = balanceChanges.reduce((acc, row) => acc + row.change, 0);
    const shortfallForgiven = [...shortfallByPlayer.values()].reduce((acc, v) => acc + v, 0);

    return {
      day,
      economyEnabled: true,
      playersAccrued,
      transactionsWritten,
      balanceDelta,
      shortfallForgiven,
    };
  });
}

/**
 * Inclusive list of UTC day keys spanning `[fromDay, toDay]`.
 * Used by the worker to accrue every finalized day in the recompute window.
 */
export function daysInWindow(fromDay: string, toDay: string): string[] {
  const fromMs = Date.parse(`${fromDay}T00:00:00.000Z`);
  const toMs = Date.parse(`${toDay}T00:00:00.000Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) return [];
  const days: string[] = [];
  for (let ms = fromMs; ms <= toMs; ms += DAY_SECONDS * 1000) {
    days.push(new Date(ms).toISOString().slice(0, 10));
  }
  return days;
}
