import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { accrueDailyBonuses } from '../src/economy/accrual.js';
import { recomputeDailyPresence } from '../src/presence/daily.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

const PLAYER_STEAM = '000000a1-0000-4000-8000-000000000000';
const PLAYER_EOS = '000000e0-0000-4000-8000-000000000000';
const SERVER_1 = '00000011-0000-4000-8000-000000000000';
const SERVER_2 = '00000012-0000-4000-8000-000000000000';
const DAY = '2026-07-06';
const NOW = new Date('2026-07-07T00:00:00.000Z');

let sql: ReturnType<typeof postgres>;

interface SeedSession {
  playerId: string;
  serverId: string;
  connectedAt: string;
  disconnectedAt: string;
  mode?: string;
}

async function seedSession(session: SeedSession) {
  await sql`
    INSERT INTO player_sessions
      (player_id, server_id, connected_at, disconnected_at, duration_seconds, closed_reason, mode)
    VALUES (
      ${session.playerId},
      ${session.serverId},
      ${session.connectedAt}::timestamptz,
      ${session.disconnectedAt}::timestamptz,
      GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (${session.disconnectedAt}::timestamptz - ${session.connectedAt}::timestamptz))))::int,
      'disconnect',
      ${session.mode ?? 'online'}
    )
  `;
}

async function setEconomy(overrides: { enabled: boolean; kOnline?: number; kBoost?: number }) {
  await sql`
    UPDATE economy_settings
    SET economy_enabled = ${overrides.enabled},
        k_online = ${overrides.kOnline ?? 1},
        k_boost = ${overrides.kBoost ?? 2}
    WHERE id = 1
  `;
}

async function balanceOf(playerId: string): Promise<number> {
  const [row] = await sql<{ bonus_balance: number }[]>`
    SELECT bonus_balance FROM players WHERE id = ${playerId}
  `;
  return row?.bonus_balance ?? 0;
}

async function ledgerFor(playerId: string) {
  return sql<{ type: string; amount: number; reference_id: string | null }[]>`
    SELECT type, amount, reference_id
    FROM bonus_transactions
    WHERE player_id = ${playerId}
    ORDER BY type
  `;
}

async function recompute() {
  await recomputeDailyPresence(sql, { fromDay: DAY, toDay: DAY });
}

async function seedSecondsOf(playerId: string, serverId: string): Promise<number | undefined> {
  const [presence] = await sql<{ seed_seconds: number }[]>`
    SELECT seed_seconds FROM player_daily_presence
    WHERE player_id = ${playerId} AND day = ${DAY}::date AND server_id = ${serverId}
  `;
  return presence?.seed_seconds;
}

async function clearTestRows() {
  await sql`
    DELETE FROM bonus_transactions
    WHERE player_id = ANY(${[PLAYER_STEAM, PLAYER_EOS]})
  `;
  await sql`
    DELETE FROM player_daily_presence
    WHERE player_id = ANY(${[PLAYER_STEAM, PLAYER_EOS]})
  `;
  await sql`
    DELETE FROM player_sessions
    WHERE player_id = ANY(${[PLAYER_STEAM, PLAYER_EOS]})
  `;
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  await sql`
    INSERT INTO players (id, canonical_name, canonical_name_normalized, steam_id64, eos_id)
    VALUES (${PLAYER_STEAM}, 'Steamer', 'steamer', 76561190000000001, 'eos-steamer')
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    INSERT INTO players (id, canonical_name, canonical_name_normalized, steam_id64, eos_id)
    VALUES (${PLAYER_EOS}, 'EosOnly', 'eosonly', NULL, 'eos-only-1')
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    INSERT INTO servers (id, display_name, slug)
    VALUES (${SERVER_1}, 'srv-1', 'srv-1')
    ON CONFLICT (id) DO NOTHING
  `;
  await sql`
    INSERT INTO servers (id, display_name, slug)
    VALUES (${SERVER_2}, 'srv-2', 'srv-2')
    ON CONFLICT (id) DO NOTHING
  `;
});

afterAll(async () => {
  if (!sql) return;
  await clearTestRows();
  await sql`DELETE FROM servers WHERE id = ANY(${[SERVER_1, SERVER_2]})`;
  await sql`DELETE FROM players WHERE id = ANY(${[PLAYER_STEAM, PLAYER_EOS]})`;
  await sql`UPDATE economy_settings SET economy_enabled = false WHERE id = 1`;
  await sql.end({ timeout: 5 });
});

beforeEach(async () => {
  if (!sql) return;
  await clearTestRows();
  await sql`
    UPDATE players
    SET bonus_balance = 0
    WHERE id = ANY(${[PLAYER_STEAM, PLAYER_EOS]})
  `;
});

describeIfDb('accrueDailyBonuses', () => {
  it('accrues 2h online + 1h boost at default coefficients', async () => {
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_1,
      connectedAt: `${DAY}T10:00:00.000Z`,
      disconnectedAt: `${DAY}T12:00:00.000Z`,
      mode: 'online',
    });
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_1,
      connectedAt: `${DAY}T13:00:00.000Z`,
      disconnectedAt: `${DAY}T14:00:00.000Z`,
      mode: 'boost',
    });
    await recompute();
    await setEconomy({ enabled: true });

    const result = await accrueDailyBonuses(sql, { day: DAY });

    expect(result.economyEnabled).toBe(true);
    expect(result.balanceDelta).toBe(4);
    const ledger = await ledgerFor(PLAYER_STEAM);
    expect(ledger).toEqual([
      { type: 'earn_boost', amount: 2, reference_id: DAY },
      { type: 'earn_online', amount: 2, reference_id: DAY },
    ]);
    expect(await balanceOf(PLAYER_STEAM)).toBe(4);
  });

  it('is idempotent: re-running the same day does not double the balance', async () => {
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_1,
      connectedAt: `${DAY}T10:00:00.000Z`,
      disconnectedAt: `${DAY}T12:00:00.000Z`,
      mode: 'online',
    });
    await recompute();
    await setEconomy({ enabled: true });

    await accrueDailyBonuses(sql, { day: DAY });
    const secondRun = await accrueDailyBonuses(sql, { day: DAY });

    expect(secondRun.balanceDelta).toBe(0);
    expect(await balanceOf(PLAYER_STEAM)).toBe(2);
    const online = await sql<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM bonus_transactions
      WHERE player_id = ${PLAYER_STEAM} AND type = 'earn_online' AND reference_id = ${DAY}
    `;
    expect(online[0]?.n).toBe(1);
  });

  it('accrues seeding time like online time at k_online, with no seed bonus (#206)', async () => {
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_1,
      connectedAt: `${DAY}T10:00:00.000Z`,
      disconnectedAt: `${DAY}T11:00:00.000Z`,
      mode: 'online',
    });
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_2,
      connectedAt: `${DAY}T11:00:00.000Z`,
      disconnectedAt: `${DAY}T11:30:00.000Z`,
      mode: 'seed',
    });
    await recompute();
    await setEconomy({ enabled: true, kOnline: 2 });

    const result = await accrueDailyBonuses(sql, { day: DAY });

    // round(2 * (3600 + 1800) / 3600) = 3, one earn_online row and nothing else.
    expect(await ledgerFor(PLAYER_STEAM)).toEqual([
      { type: 'earn_online', amount: 3, reference_id: DAY },
    ]);
    expect(result.balanceDelta).toBe(3);
    expect(await balanceOf(PLAYER_STEAM)).toBe(3);
    // The seed-time counter stays the seed-mode session time.
    expect(await seedSecondsOf(PLAYER_STEAM, SERVER_2)).toBe(1800);
    expect(await seedSecondsOf(PLAYER_STEAM, SERVER_1)).toBe(0);
  });

  it('counts no seed time for online play on a low-population server', async () => {
    // Regression guard for the retired concurrency-threshold sweep: a lone player on a server that
    // never entered the seeding state is online, not seeding.
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_1,
      connectedAt: `${DAY}T10:00:00.000Z`,
      disconnectedAt: `${DAY}T11:00:00.000Z`,
      mode: 'online',
    });
    await recompute();
    await setEconomy({ enabled: true });

    await accrueDailyBonuses(sql, { day: DAY });

    expect(await seedSecondsOf(PLAYER_STEAM, SERVER_1)).toBe(0);
    expect(await ledgerFor(PLAYER_STEAM)).toEqual([
      { type: 'earn_online', amount: 1, reference_id: DAY },
    ]);
  });

  it('replaces an earn_seed row left from before #206 instead of paying the seed time twice', async () => {
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_2,
      connectedAt: `${DAY}T10:00:00.000Z`,
      disconnectedAt: `${DAY}T11:00:00.000Z`,
      mode: 'seed',
    });
    await recompute();
    await sql`
      INSERT INTO bonus_transactions (player_id, amount, type, reference_type, reference_id)
      VALUES (${PLAYER_STEAM}, 3, 'earn_seed', 'daily_presence', ${DAY})
    `;
    await sql`UPDATE players SET bonus_balance = 3 WHERE id = ${PLAYER_STEAM}`;
    await setEconomy({ enabled: true });

    const result = await accrueDailyBonuses(sql, { day: DAY });

    expect(await ledgerFor(PLAYER_STEAM)).toEqual([
      { type: 'earn_online', amount: 1, reference_id: DAY },
    ]);
    expect(result.balanceDelta).toBe(-2);
    expect(await balanceOf(PLAYER_STEAM)).toBe(1);
  });

  it('accrues for an EOS-only player (no steam_id64) the same as everyone', async () => {
    await seedSession({
      playerId: PLAYER_EOS,
      serverId: SERVER_1,
      connectedAt: `${DAY}T08:00:00.000Z`,
      disconnectedAt: `${DAY}T10:00:00.000Z`,
      mode: 'online',
    });
    await recompute();
    await setEconomy({ enabled: true });

    await accrueDailyBonuses(sql, { day: DAY });

    const ledger = await ledgerFor(PLAYER_EOS);
    expect(ledger).toEqual([{ type: 'earn_online', amount: 2, reference_id: DAY }]);
    expect(await balanceOf(PLAYER_EOS)).toBe(2);
  });

  it('writes no ledger rows when the economy is disabled', async () => {
    // Seed attribution still runs with the economy off, but no bonus ledger rows or balance changes
    // may be produced.
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_1,
      connectedAt: `${DAY}T10:00:00.000Z`,
      disconnectedAt: `${DAY}T12:00:00.000Z`,
      mode: 'online',
    });
    await recompute();
    await setEconomy({ enabled: false });

    const result = await accrueDailyBonuses(sql, { day: DAY });

    expect(result.economyEnabled).toBe(false);
    expect(result.transactionsWritten).toBe(0);
    expect(result.balanceDelta).toBe(0);
    expect(await balanceOf(PLAYER_STEAM)).toBe(0);
    const ledger = await ledgerFor(PLAYER_STEAM);
    expect(ledger).toEqual([]);
  });

  it('keeps the seed-time counter with the economy off and writes no ledger rows (LEAD-6, #177)', async () => {
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_2,
      connectedAt: `${DAY}T10:00:00.000Z`,
      disconnectedAt: `${DAY}T10:30:00.000Z`,
      mode: 'seed',
    });
    await recompute();
    await setEconomy({ enabled: false });

    const result = await accrueDailyBonuses(sql, { day: DAY });

    expect(result.economyEnabled).toBe(false);
    expect(result.transactionsWritten).toBe(0);
    expect(await ledgerFor(PLAYER_STEAM)).toEqual([]);
    expect(await seedSecondsOf(PLAYER_STEAM, SERVER_2)).toBe(1800);
  });
});

describeIfDb('accrueDailyBonuses with a negative recompute delta (#18)', () => {
  async function ledgerSum(playerId: string): Promise<number> {
    const [row] = await sql<{ total: number }[]>`
      SELECT COALESCE(SUM(amount), 0)::int AS total
      FROM bonus_transactions
      WHERE player_id = ${playerId}
    `;
    return row?.total ?? 0;
  }

  async function spendEverything(playerId: string, amount: number) {
    await sql`
      INSERT INTO bonus_transactions (player_id, amount, type)
      VALUES (${playerId}, ${-amount}, 'spend')
    `;
    await sql`UPDATE players SET bonus_balance = bonus_balance - ${amount} WHERE id = ${playerId}`;
  }

  async function seedTenHoursOnline() {
    for (const playerId of [PLAYER_STEAM, PLAYER_EOS]) {
      await seedSession({
        playerId,
        serverId: playerId === PLAYER_STEAM ? SERVER_1 : SERVER_2,
        connectedAt: `${DAY}T08:00:00.000Z`,
        disconnectedAt: `${DAY}T18:00:00.000Z`,
        mode: 'online',
      });
    }
    await recompute();
  }

  it('lowering k_online after a player spent the accrual clamps that balance at zero and still re-accrues everyone else', async () => {
    await seedTenHoursOnline();
    await setEconomy({ enabled: true, kOnline: 10 });
    await accrueDailyBonuses(sql, { day: DAY });
    expect(await balanceOf(PLAYER_STEAM)).toBe(100);
    expect(await balanceOf(PLAYER_EOS)).toBe(100);

    await spendEverything(PLAYER_STEAM, 100);
    await setEconomy({ enabled: true, kOnline: 5 });

    const result = await accrueDailyBonuses(sql, { day: DAY });

    expect(await balanceOf(PLAYER_STEAM)).toBe(0);
    expect(await balanceOf(PLAYER_EOS)).toBe(50);
    expect(result.balanceDelta).toBe(-50);
    expect(result.shortfallForgiven).toBe(50);
    expect(await ledgerFor(PLAYER_STEAM)).toEqual([
      { type: 'adjust', amount: 50, reference_id: DAY },
      { type: 'earn_online', amount: 50, reference_id: DAY },
      { type: 'spend', amount: -100, reference_id: null },
    ]);
    expect(await ledgerSum(PLAYER_STEAM)).toBe(await balanceOf(PLAYER_STEAM));
    expect(await ledgerSum(PLAYER_EOS)).toBe(await balanceOf(PLAYER_EOS));
  });

  it('stays idempotent after a clamp: re-running writes no further compensation', async () => {
    await seedTenHoursOnline();
    await setEconomy({ enabled: true, kOnline: 10 });
    await accrueDailyBonuses(sql, { day: DAY });
    await spendEverything(PLAYER_STEAM, 100);
    await setEconomy({ enabled: true, kOnline: 5 });
    await accrueDailyBonuses(sql, { day: DAY });

    const rerun = await accrueDailyBonuses(sql, { day: DAY });

    expect(rerun.balanceDelta).toBe(0);
    expect(rerun.shortfallForgiven).toBe(0);
    expect(await balanceOf(PLAYER_STEAM)).toBe(0);
    const adjusts = await sql<{ n: number }[]>`
      SELECT COUNT(*)::int AS n FROM bonus_transactions
      WHERE player_id = ${PLAYER_STEAM} AND type = 'adjust'
    `;
    expect(adjusts[0]?.n).toBe(1);
  });

  it('only forgives the part of a negative delta the balance cannot cover', async () => {
    await seedTenHoursOnline();
    await setEconomy({ enabled: true, kOnline: 10 });
    await accrueDailyBonuses(sql, { day: DAY });
    await spendEverything(PLAYER_STEAM, 80);
    await setEconomy({ enabled: true, kOnline: 5 });

    const result = await accrueDailyBonuses(sql, { day: DAY });

    expect(await balanceOf(PLAYER_STEAM)).toBe(0);
    expect(result.shortfallForgiven).toBe(30);
    expect(await ledgerSum(PLAYER_STEAM)).toBe(0);
  });
});

describeIfDb('accrueDailyBonuses with a session that connected days before the accrual day', () => {
  it('does not claw back a paid accrual when a multi-day session is closed late', async () => {
    await sql`
      INSERT INTO player_sessions (player_id, server_id, connected_at, mode)
      VALUES (${PLAYER_STEAM}, ${SERVER_1}, '2026-07-02T00:00:00.000Z', 'online')
    `;
    await seedSession({
      playerId: PLAYER_STEAM,
      serverId: SERVER_2,
      connectedAt: `${DAY}T10:00:00.000Z`,
      disconnectedAt: `${DAY}T11:00:00.000Z`,
    });
    await setEconomy({ enabled: true, kOnline: 1 });
    await recompute();
    await accrueDailyBonuses(sql, { day: DAY });
    expect(await balanceOf(PLAYER_STEAM)).toBe(25);

    // RCON reconnect after an outage closes the stale session at its first poll.
    await sql`
      UPDATE player_sessions
      SET disconnected_at = ${NOW.toISOString()}::timestamptz,
          duration_seconds = 5 * 86400,
          closed_reason = 'disconnect'
      WHERE player_id = ${PLAYER_STEAM} AND server_id = ${SERVER_1}
    `;
    await recompute();
    const result = await accrueDailyBonuses(sql, { day: DAY });

    expect(result.balanceDelta).toBe(0);
    expect(result.shortfallForgiven).toBe(0);
    expect(await balanceOf(PLAYER_STEAM)).toBe(25);
    expect(await ledgerFor(PLAYER_STEAM)).toEqual([
      { type: 'earn_online', amount: 25, reference_id: DAY },
    ]);
  });
});

describeIfDb('accrueDailyBonuses statement count', () => {
  it('rewrites the ledger and balances with a fixed number of statements, not one per player (#1107)', async () => {
    for (const playerId of [PLAYER_STEAM, PLAYER_EOS]) {
      await seedSession({
        playerId,
        serverId: SERVER_1,
        connectedAt: `${DAY}T10:00:00.000Z`,
        disconnectedAt: `${DAY}T12:00:00.000Z`,
      });
    }
    await setEconomy({ enabled: true, kOnline: 5 });
    await recompute();

    const statements: string[] = [];
    const counting = postgres(DATABASE_URL as string, {
      max: 1,
      onnotice: () => undefined,
      debug: (_connection, query) => {
        statements.push(query);
      },
    });
    try {
      await accrueDailyBonuses(counting, { day: DAY });
    } finally {
      await counting.end({ timeout: 5 });
    }

    const count = (pattern: RegExp) => statements.filter((s) => pattern.test(s)).length;
    expect(count(/DELETE FROM bonus_transactions/)).toBe(1);
    expect(count(/INSERT INTO bonus_transactions/)).toBe(1);
    expect(count(/UPDATE players/)).toBe(1);
    expect(await balanceOf(PLAYER_STEAM)).toBe(10);
    expect(await balanceOf(PLAYER_EOS)).toBe(10);
  });
});

describeIfDb('accrueDailyBonuses edge cases', () => {
  it.each(['not-a-day', '2026-13-45', ''])(
    'rejects the invalid day %j before touching the ledger',
    async (day) => {
      await setEconomy({ enabled: true });

      await expect(accrueDailyBonuses(sql, { day })).rejects.toThrow(`invalid day: ${day}`);

      expect(await ledgerFor(PLAYER_STEAM)).toEqual([]);
    },
  );

  it('writes nothing for an enabled economy on a day nobody was present', async () => {
    await setEconomy({ enabled: true });

    const result = await accrueDailyBonuses(sql, { day: '2026-07-01' });

    expect(result).toEqual({
      day: '2026-07-01',
      economyEnabled: true,
      playersAccrued: 0,
      transactionsWritten: 0,
      balanceDelta: 0,
      shortfallForgiven: 0,
    });
    expect(await ledgerFor(PLAYER_STEAM)).toEqual([]);
  });
});
