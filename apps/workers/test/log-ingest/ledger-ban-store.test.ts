import { createDatabaseClient, moderationActions, players, servers } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import { eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  describeIfDb,
  describeIfDbAndRedis,
} from '../../../../packages/db/test/helpers/describe-if.js';

vi.mock('../../src/log-ingest/kick-enforcement.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/log-ingest/kick-enforcement.js')>()),
  enqueueKick: vi.fn(),
}));

import { enqueueKick } from '../../src/log-ingest/kick-enforcement.js';
import { handleLedgerBanConnect } from '../../src/log-ingest/ledger-ban/store.js';

/**
 * #196 phase 2: a ban held only by the published list (`context.enforced_via = 'remote_list'`)
 * must still keep a reconnecting player out until the game's next list fetch. Real Postgres; the
 * RCON queue is replaced by a recording stand-in.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = '00000000-0000-7000-8000-000000000201';
const OTHER_SERVER_ID = '00000000-0000-7000-8000-000000000202';
const PLAYER_STEAM = '76561198100000201';
const PLAYER_EOS = '0002aa0186d9414e8e15c66eb3dbf201';
const DAY = 86_400_000;
let playerId: string;

function makeRedis() {
  const keys = new Set<string>();
  return {
    set: vi.fn(async (key: string) => {
      if (keys.has(key)) return null;
      keys.add(key);
      return 'OK';
    }),
    del: vi.fn(async (key: string) => (keys.delete(key) ? 1 : 0)),
  } as unknown as Redis & { set: ReturnType<typeof vi.fn>; del: ReturnType<typeof vi.fn> };
}

function connectEvent(overrides: Partial<{ eos: string | null; type: 'player.connected' }> = {}) {
  return {
    event_id: '00000000-0000-7000-8000-000000000203',
    version: 1,
    type: overrides.type ?? 'player.connected',
    server_id: SERVER_ID,
    ts: new Date().toISOString(),
    actor: null,
    correlation_id: null,
    payload: {
      steam_id64: PLAYER_STEAM,
      eos_id: overrides.eos === undefined ? PLAYER_EOS : overrides.eos,
      name: 'LedgerBanPlayer',
      ip: null,
    },
  } as EventEnvelope;
}

async function seedBan(opts: {
  serverId?: string;
  context: Record<string, unknown>;
  createdAt?: Date;
  revertedAt?: Date;
  reason?: string;
}) {
  await db.insert(moderationActions).values({
    playerId,
    serverId: opts.serverId ?? SERVER_ID,
    actionType: 'ban',
    authorSystemLabel: 'test',
    reason: opts.reason ?? 'cheating',
    context: opts.context,
    createdAt: opts.createdAt ?? new Date(),
    revertedAt: opts.revertedAt ?? null,
  });
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  await db.insert(servers).values([
    { id: SERVER_ID, displayName: 'Ledger ban server', slug: 'ledger-ban-server' },
    { id: OTHER_SERVER_ID, displayName: 'Ledger ban other', slug: 'ledger-ban-other' },
  ]);
  const [row] = await db
    .insert(players)
    .values({
      steamId64: BigInt(PLAYER_STEAM),
      eosId: PLAYER_EOS,
      canonicalName: 'LedgerBanPlayer',
      canonicalNameNormalized: 'ledgerbanplayer',
    })
    .returning({ id: players.id });
  if (!row) throw new Error('player seed failed');
  playerId = row.id;
});

beforeEach(() => {
  vi.mocked(enqueueKick).mockReset().mockResolvedValue({ enqueued: true, outcome: 'replied' });
});

afterEach(async () => {
  if (!DATABASE_URL) return;
  await db.delete(moderationActions).where(eq(moderationActions.playerId, playerId));
});

afterAll(async () => {
  if (DATABASE_URL) {
    await db.delete(players).where(eq(players.id, playerId));
    await db.delete(servers).where(eq(servers.id, SERVER_ID));
    await db.delete(servers).where(eq(servers.id, OTHER_SERVER_ID));
  }
  await db.$client.end();
});

describeIfDb('handleLedgerBanConnect', () => {
  it('kicks a connecting player whose list-held ban is in force, by EOS id, with the ban reason', async () => {
    await seedBan({ context: { ban_length: '7d', enforced_via: 'remote_list' }, reason: 'toxic' });
    const result = await handleLedgerBanConnect(db, makeRedis(), {
      serverId: SERVER_ID,
      event: connectEvent(),
    });
    expect(result).toMatchObject({ outcome: 'kicked' });
    expect(enqueueKick).toHaveBeenCalledWith(
      expect.anything(),
      SERVER_ID,
      PLAYER_EOS,
      'Banned: toxic',
    );
  });

  it('falls back to the SteamID64 when the connect event carries no EOS id', async () => {
    await seedBan({ context: { ban_length: '0', enforced_via: 'remote_list' } });
    const result = await handleLedgerBanConnect(db, makeRedis(), {
      serverId: SERVER_ID,
      event: connectEvent({ eos: null }),
    });
    expect(result.outcome).toBe('kicked');
    expect(vi.mocked(enqueueKick).mock.calls[0]?.[2]).toBe(PLAYER_STEAM);
  });

  it.each([
    [
      'a file-held ban (AdminBan already refuses the join)',
      { ban_length: '0', enforced_via: 'bans_cfg' },
    ],
    ['a ban recorded before enforced_via existed', { ban_length: '0' }],
    [
      'an expired list-held ban',
      {
        ban_length: '1d',
        enforced_via: 'remote_list',
        expires_at: new Date(Date.now() - DAY).toISOString(),
      },
    ],
  ])('does not kick for %s', async (_name, context) => {
    await seedBan({ context });
    const result = await handleLedgerBanConnect(db, makeRedis(), {
      serverId: SERVER_ID,
      event: connectEvent(),
    });
    expect(result.outcome).toBe('no_match');
    expect(enqueueKick).not.toHaveBeenCalled();
  });

  it('does not kick for a reverted ban or a ban issued on another server', async () => {
    await seedBan({
      context: { ban_length: '0', enforced_via: 'remote_list' },
      revertedAt: new Date(),
    });
    await seedBan({
      serverId: OTHER_SERVER_ID,
      context: { ban_length: '0', enforced_via: 'remote_list' },
    });
    const result = await handleLedgerBanConnect(db, makeRedis(), {
      serverId: SERVER_ID,
      event: connectEvent(),
    });
    expect(result.outcome).toBe('no_match');
    expect(enqueueKick).not.toHaveBeenCalled();
  });

  it('kicks a ban whose ban_length is expired but whose recorded expires_at lies in the future', async () => {
    await seedBan({
      createdAt: new Date(Date.now() - 3 * DAY),
      context: {
        ban_length: '1d',
        enforced_via: 'remote_list',
        expires_at: new Date(Date.now() + DAY).toISOString(),
      },
    });
    const result = await handleLedgerBanConnect(db, makeRedis(), {
      serverId: SERVER_ID,
      event: connectEvent(),
    });
    expect(result.outcome).toBe('kicked');
  });

  it('kicks once per cooldown window, and lets the next connect retry after a failed kick', async () => {
    await seedBan({ context: { ban_length: '0', enforced_via: 'remote_list' } });
    const redis = makeRedis();
    const args = { serverId: SERVER_ID, event: connectEvent() };

    expect((await handleLedgerBanConnect(db, redis, args)).outcome).toBe('kicked');
    expect((await handleLedgerBanConnect(db, redis, args)).outcome).toBe('cooldown');
    expect(enqueueKick).toHaveBeenCalledTimes(1);

    const failing = makeRedis();
    vi.mocked(enqueueKick).mockResolvedValue({ enqueued: false, outcome: 'dropped' as never });
    expect((await handleLedgerBanConnect(db, failing, args)).outcome).toBe('kick_failed');
    vi.mocked(enqueueKick).mockResolvedValue({ enqueued: true, outcome: 'replied' });
    expect((await handleLedgerBanConnect(db, failing, args)).outcome).toBe('kicked');
  });

  it('ignores every event but player.connected', async () => {
    await seedBan({ context: { ban_length: '0', enforced_via: 'remote_list' } });
    const event = { ...connectEvent(), type: 'player.disconnected' } as EventEnvelope;
    const result = await handleLedgerBanConnect(db, makeRedis(), { serverId: SERVER_ID, event });
    expect(result.outcome).toBe('ignored');
    expect(enqueueKick).not.toHaveBeenCalled();
  });
});

describeIfDbAndRedis('handleLedgerBanConnect dedupe window (real Redis)', () => {
  let redis: Redis;

  beforeAll(() => {
    redis = new Redis(process.env.REDIS_URL ?? '', { maxRetriesPerRequest: 1 });
  });

  afterEach(async () => {
    const keys = await redis.keys('ledgerban:cooldown:*');
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await redis.quit().catch(() => undefined);
  });

  it('holds the claim for seconds, not the 60 s kick-loop window, so a player who reconnects is kicked again', async () => {
    await seedBan({ context: { ban_length: '0', enforced_via: 'remote_list' } });
    const args = { serverId: SERVER_ID, event: connectEvent() };
    expect((await handleLedgerBanConnect(db, redis, args)).outcome).toBe('kicked');

    const key = `ledgerban:cooldown:${SERVER_ID}:${PLAYER_EOS}`;
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(5);

    await redis.del(key);
    expect((await handleLedgerBanConnect(db, redis, args)).outcome).toBe('kicked');
    expect(enqueueKick).toHaveBeenCalledTimes(2);
  });

  it('keys the claim by server, so a kick on one server does not silence the same player on another', async () => {
    await seedBan({ context: { ban_length: '0', enforced_via: 'remote_list' } });
    await seedBan({
      serverId: OTHER_SERVER_ID,
      context: { ban_length: '0', enforced_via: 'remote_list' },
    });
    const onFirst = { serverId: SERVER_ID, event: connectEvent() };
    const onOther = { serverId: OTHER_SERVER_ID, event: connectEvent() };
    expect((await handleLedgerBanConnect(db, redis, onFirst)).outcome).toBe('kicked');
    expect((await handleLedgerBanConnect(db, redis, onOther)).outcome).toBe('kicked');
    expect((await handleLedgerBanConnect(db, redis, onFirst)).outcome).toBe('cooldown');
  });
});
