import type postgres from 'postgres';

const SECONDS_PER_HOUR = 3600;
const DAY_SECONDS = 86_400;

/** Ledger reference type used for machine-generated daily presence accruals. */
export const DAILY_PRESENCE_REFERENCE_TYPE = 'daily_presence';

/** Ledger comment on the `adjust` row that forgives an unrecoverable accrual reduction. */
const SHORTFALL_ADJUST_COMMENT =
  'Автокомпенсация: пересчёт уменьшил уже потраченные начисления, баланс не может быть отрицательным';

/**
 * Bonus transaction types the daily accrual job owns: it writes `earn_online`
 * and `earn_boost`, and replaces every type listed here when it recomputes a
 * day. `earn_seed` is no longer written (seeding earns no bonus, #206); it is
 * listed so a recompute of a day that still holds an old `earn_seed` row
 * replaces it instead of paying the seed time twice, and so the 30-day accrual
 * window keeps counting what was already earned.
 */
export const ACCRUAL_TX_TYPES = ['earn_online', 'earn_boost', 'earn_seed'] as const;

/** The types {@link accrueDailyBonuses} writes. */
type WrittenAccrualType = 'earn_online' | 'earn_boost';

export interface AccrueDailyBonusesInput {
  /** UTC day to accrue, `YYYY-MM-DD`. */
  day: string;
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
   * recompute delta exceeded a player's remaining balance.
   */
  shortfallForgiven: number;
}

interface SettingsRow {
  k_online: number;
  k_boost: number;
  economy_enabled: boolean;
}

interface PresenceAggRow {
  player_id: string;
  online_seconds: number;
  boost_seconds: number;
  seed_seconds: number;
}

/**
 * Accrue online/boost bonuses for every player with presence on `day`.
 *
 * Runs after {@link recomputeDailyPresence} has (re)built `player_daily_presence`
 * for the day. Steps, all in one transaction:
 *  1. read `economy_settings`; if the economy is disabled, stop — no ledger
 *     rows or balances are touched;
 *  2. for each player, compute `round(k × seconds / 3600)` per bonus type and
 *     write one `earn_online`/`earn_boost` transaction each
 *     (`reference = (player_id, day)`), skipping zero amounts. Time played
 *     while a server was seeding (`seed_seconds`) earns exactly like online
 *     time (`k_online`): seeding carries no bonus of its own;
 *  3. keep `players.bonus_balance` in sync. A recompute can shrink a day's
 *     accrual (a lowered coefficient, late sessions, an old `earn_seed` row
 *     replaced); when the player already spent it and the balance cannot
 *     absorb the negative delta, the balance stops at zero and the uncovered
 *     part is forgiven with an `adjust` row (`reference = (player_id, day)`),
 *     so one player's spend never fails the whole day's transaction.
 *
 * `player_daily_presence.seed_seconds` itself (the seed-time counter) is
 * written by {@link recomputeDailyPresence} from the sessions worker-rcon opens
 * in `seed` mode; this function only reads it.
 *
 * Idempotent: existing accrual rows for the day are deleted and replaced, and
 * the balance is adjusted by the net delta, so re-running for the same day never
 * double-counts. A forgiveness `adjust` row is permanent: the ledger still sums
 * to the balance, and later re-runs compare against the reduced accrual. Accruals are machine-generated and intentionally not written to
 * `audit_log`.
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
  const dayStartSec = Math.floor(Date.parse(`${day}T00:00:00.000Z`) / 1000);
  if (!Number.isFinite(dayStartSec)) throw new Error(`invalid day: ${day}`);

  return sql.begin(async (tx) => {
    // Serialize concurrent accrual runs for the same day (e.g. presence-daily's
    // regular tick racing a one-off `COPLAY_FULL_REBUILD=1` re-run): without
    // this, two transactions can both DELETE-then-INSERT before either commits,
    // each computing its own `removedSum` against a stale view of the ledger
    // and double-accruing the day's bonus.
    await tx`SELECT pg_advisory_xact_lock(hashtext('economy-accrual:' || ${day}))`;

    const [settings] = await tx<SettingsRow[]>`
      SELECT k_online, k_boost, economy_enabled
      FROM economy_settings
      WHERE id = 1
    `;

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

    // Set-based ledger rewrite: one DELETE, one INSERT, one balance
    // read and one balance UPDATE for the whole day instead of a round-trip
    // per player, so the `players` row locks are held for milliseconds and VIP
    // grants (`SELECT ... FOR UPDATE`) do not queue behind a long loop.
    const desiredRows: Array<{ player_id: string; type: WrittenAccrualType; amount: number }> = [];
    for (const row of aggregates) {
      const onlineSeconds = Number(row.online_seconds) + Number(row.seed_seconds);
      const amounts: Record<WrittenAccrualType, number> = {
        earn_online: Math.round((kOnline * onlineSeconds) / SECONDS_PER_HOUR),
        earn_boost: Math.round((kBoost * Number(row.boost_seconds)) / SECONDS_PER_HOUR),
      };
      desiredRows.push({
        player_id: row.player_id,
        type: 'earn_online',
        amount: amounts.earn_online,
      });
      desiredRows.push({
        player_id: row.player_id,
        type: 'earn_boost',
        amount: amounts.earn_boost,
      });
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
              AND type = ANY(${[...ACCRUAL_TX_TYPES]})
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
    // (coefficient lowered, an old `earn_seed` row replaced, late sessions). The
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
