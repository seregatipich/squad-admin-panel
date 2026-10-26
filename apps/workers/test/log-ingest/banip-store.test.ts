import {
  bannedIpRules,
  createDatabaseClient,
  events,
  moderationActions,
  players,
  servers,
} from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import { rconCommandRequestSchema } from '@squad/shared-types';
import { and, eq, inArray } from 'drizzle-orm';
import type Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { BannedIpRuleCache } from '../../src/log-ingest/banip/rules-cache.js';
import { handleBannedIpConnect } from '../../src/log-ingest/banip/store.js';

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');

const SERVER_ID = uuidv7();
const V4_RULE_ID = uuidv7();
const CIDR_RULE_ID = uuidv7();
const INACTIVE_RULE_ID = uuidv7();
const PLAYER_ID = uuidv7();

const CONNECT_EOS = 'd4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4';
const CONNECT_STEAM = '76561198990001001';

function makeRedis() {
  const store = new Map<string, string>();
  const redis = {
    exists: vi.fn(async (key: string) => (store.has(key) ? 1 : 0)),
    set: vi.fn(async (key: string, value: string) => {
      if (store.has(key)) return null;
      store.set(key, String(value));
      return 'OK';
    }),
    incr: vi.fn(async (key: string) => {
      const next = (Number(store.get(key)) || 0) + 1;
      store.set(key, String(next));
      return next;
    }),
    decr: vi.fn(async (key: string) => {
      const next = (Number(store.get(key)) || 0) - 1;
      store.set(key, String(next));
      return next;
    }),
    del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
    expire: vi.fn(async () => 1),
    multi: vi.fn(() => {
      const queued: Array<() => Promise<number>> = [];
      const chain = {
        incr: (key: string) => {
          queued.push(() => redis.incr(key));
          return chain;
        },
        expire: (...args: unknown[]) => {
          queued.push(async () => {
            await (redis.expire as (...a: unknown[]) => Promise<number>)(...args);
            return 1;
          });
          return chain;
        },
        exec: async () => {
          const results: Array<[null, number]> = [];
          for (const run of queued) results.push([null, await run()]);
          return results;
        },
      };
      return chain;
    }),
    publish: vi.fn(async (_channel: string, _frame: string) => 1),
    xadd: vi.fn(async (..._args: string[]) => 'stream-id'),
    /** Test-only: simulate the 60s cooldown TTL elapsing. */
    __clearCooldowns: () => {
      for (const key of [...store.keys()]) {
        if (key.startsWith('banip:cooldown:')) store.delete(key);
      }
    },
  };
  return redis as unknown as Redis & typeof redis;
}

function connectEvent(ip: string | null, overrides: { eosId?: string | null } = {}): EventEnvelope {
  return {
    event_id: uuidv7(),
    version: 1,
    type: 'player.connected',
    server_id: SERVER_ID,
    ts: new Date().toISOString(),
    actor: null,
    correlation_id: null,
    payload: {
      name: 'IpBannedPlayer',
      eos_id: overrides.eosId === undefined ? CONNECT_EOS : overrides.eosId,
      steam_id64: CONNECT_STEAM,
      ip,
    },
  };
}

/** Asserts only the RCON command stream XADDs, not the banip.matched publish. */
function rconXaddCalls(redis: ReturnType<typeof makeRedis>): unknown[][] {
  return redis.xadd.mock.calls.filter((call) => call[0] === `rcon:commands:${SERVER_ID}`);
}

async function cleanupRules(): Promise<void> {
  await db
    .delete(bannedIpRules)
    .where(inArray(bannedIpRules.id, [V4_RULE_ID, CIDR_RULE_ID, INACTIVE_RULE_ID]));
}

beforeAll(async () => {
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'Banip Test Server',
    slug: `banip-test-${SERVER_ID.slice(0, 8)}`,
  });
  // The ledger row needs a resolvable player; the worker's identity upsert
  // normally creates it — here the fixture does it once.
  await db.insert(players).values({
    id: PLAYER_ID,
    steamId64: BigInt(CONNECT_STEAM),
    eosId: CONNECT_EOS,
    canonicalName: 'IpBannedPlayer',
    canonicalNameNormalized: 'ipbannedplayer',
  });
});

beforeEach(async () => {
  await db.insert(bannedIpRules).values([
    { id: V4_RULE_ID, pattern: '203.0.113.7', reason: 'скрипты', isActive: true },
    { id: CIDR_RULE_ID, pattern: '198.51.100.0/24', reason: 'ферма', isActive: true },
    { id: INACTIVE_RULE_ID, pattern: '192.0.2.9', reason: 'выключено', isActive: false },
  ]);
});

afterEach(async () => {
  await db.delete(moderationActions).where(eq(moderationActions.serverId, SERVER_ID));
  await db.delete(events).where(eq(events.serverId, SERVER_ID));
  await cleanupRules();
});

afterAll(async () => {
  await db.delete(players).where(eq(players.id, PLAYER_ID));
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

describeIfDb('handleBannedIpConnect', () => {
  it('kicks on an exact-IP match, records ip_kick and bumps the rule', async () => {
    const redis = makeRedis();
    const cache = new BannedIpRuleCache(db);
    const outcome = await handleBannedIpConnect(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent('203.0.113.7') },
      cache,
    );
    expect(outcome).toMatchObject({ outcome: 'handled', ruleId: V4_RULE_ID, kickEnqueued: true });

    const calls = rconXaddCalls(redis);
    expect(calls).toHaveLength(1);
    // xadd(stream, 'MAXLEN', '~', '500', '*', 'request', <json>) — JSON is index 6.
    const request = rconCommandRequestSchema.parse(JSON.parse(String(calls[0]?.[6])));
    expect(request.command).toBe('AdminKick');
    expect(request.args[0]).toBe(CONNECT_EOS);

    const actions = await db
      .select()
      .from(moderationActions)
      .where(
        and(eq(moderationActions.playerId, PLAYER_ID), eq(moderationActions.actionType, 'ip_kick')),
      );
    expect(actions).toHaveLength(1);
    expect((actions[0]?.context as Record<string, unknown>).rule_id).toBe(V4_RULE_ID);

    const [rule] = await db
      .select({ hitCount: bannedIpRules.hitCount })
      .from(bannedIpRules)
      .where(eq(bannedIpRules.id, V4_RULE_ID));
    expect(rule?.hitCount).toBe(1);
  });

  it('matches a CIDR rule and rejects outside addresses', async () => {
    const redis = makeRedis();
    const cache = new BannedIpRuleCache(db);
    const hit = await handleBannedIpConnect(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent('198.51.100.42') },
      cache,
    );
    expect(hit).toMatchObject({ outcome: 'handled', ruleId: CIDR_RULE_ID });

    const miss = await handleBannedIpConnect(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent('198.51.101.42', { eosId: null }) },
      new BannedIpRuleCache(db),
    );
    expect(miss.outcome).toBe('no_match');
  });

  it('ignores events without an IP, non-connect events and inactive rules', async () => {
    const redis = makeRedis();
    const cache = new BannedIpRuleCache(db);
    expect(
      (
        await handleBannedIpConnect(
          db,
          redis,
          { serverId: SERVER_ID, event: connectEvent(null) },
          cache,
        )
      ).outcome,
    ).toBe('no_match');
    expect(
      (
        await handleBannedIpConnect(
          db,
          redis,
          { serverId: SERVER_ID, event: connectEvent('192.0.2.9') },
          cache,
        )
      ).outcome,
    ).toBe('no_match');
    const { ...rest } = connectEvent('203.0.113.7');
    expect(
      (
        await handleBannedIpConnect(
          db,
          redis,
          { serverId: SERVER_ID, event: { ...rest, type: 'player.disconnected' } },
          cache,
        )
      ).outcome,
    ).toBe('ignored');
  });

  it('suppresses repeat kicks by cooldown then escalates past the kick threshold', async () => {
    const redis = makeRedis();
    const cache = new BannedIpRuleCache(db);
    const event = connectEvent('203.0.113.7');
    const first = await handleBannedIpConnect(db, redis, { serverId: SERVER_ID, event }, cache);
    expect(first.outcome).toBe('handled');
    const second = await handleBannedIpConnect(db, redis, { serverId: SERVER_ID, event }, cache);
    expect(second).toEqual({ outcome: 'cooldown', ruleId: V4_RULE_ID });
    expect(rconXaddCalls(redis)).toHaveLength(1);

    // Cooldown elapsed, but the 4th kick inside the window is suppressed.
    redis.__clearCooldowns();
    await handleBannedIpConnect(db, redis, { serverId: SERVER_ID, event }, cache);
    redis.__clearCooldowns();
    await handleBannedIpConnect(db, redis, { serverId: SERVER_ID, event }, cache);
    redis.__clearCooldowns();
    const fourth = await handleBannedIpConnect(db, redis, { serverId: SERVER_ID, event }, cache);
    expect(fourth).toMatchObject({ outcome: 'handled', kickEnqueued: false, escalated: true });
    expect(rconXaddCalls(redis)).toHaveLength(3);
  });

  it('does not count kicks that never ran towards escalation', async () => {
    const redis = makeRedis();
    // worker-rcon answers every queued kick as dropped before the game (stale).
    const results = new Map<string, string>();
    Object.assign(redis, { get: vi.fn(async (key: string) => results.get(key) ?? null) });
    redis.xadd.mockImplementation(async (...args: string[]) => {
      if (args[0] === `rcon:commands:${SERVER_ID}`) {
        const request = JSON.parse(args[args.indexOf('request') + 1] ?? '{}');
        results.set(
          `rcon:command-result:${request.request_id}`,
          JSON.stringify({
            server_id: SERVER_ID,
            request_id: request.request_id,
            completed_at: new Date().toISOString(),
            duration_ms: 1,
            ok: false,
            error: 'stale',
          }),
        );
      }
      return 'stream-id';
    });
    const cache = new BannedIpRuleCache(db);
    const event = connectEvent('203.0.113.7');

    const outcomes = [];
    for (let i = 0; i < 5; i++) {
      outcomes.push(await handleBannedIpConnect(db, redis, { serverId: SERVER_ID, event }, cache));
    }

    // Every attempt was dropped before the game: none of them used up the kick budget.
    expect(outcomes.map((o) => (o.outcome === 'handled' ? o.escalated : null))).toEqual(
      Array(5).fill(false),
    );
    expect(redis.decr).toHaveBeenCalledTimes(5);
    expect(await redis.exists(`banip:kicks:${CONNECT_EOS}`)).toBe(0);
  });

  it('publishes banip.matched on the live bus', async () => {
    const redis = makeRedis();
    const cache = new BannedIpRuleCache(db);
    await handleBannedIpConnect(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent('203.0.113.7') },
      cache,
    );
    const liveBusCall = redis.publish.mock.calls.find((call) => call[0] === 'live-bus');
    expect(liveBusCall).toBeDefined();
    const frame = JSON.parse(String(liveBusCall?.[1]));
    expect(frame.type).toBe('banip.matched');
    expect(frame.data.ip).toBe('203.0.113.7');
  });
});
