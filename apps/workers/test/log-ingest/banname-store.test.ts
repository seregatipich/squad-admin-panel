import {
  bannedNameRules,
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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { BannedNameRuleCache } from '../../src/log-ingest/banname/rules-cache.js';
import {
  buildBannedNameKickMessage,
  handleBannedNameEvent,
} from '../../src/log-ingest/banname/store.js';

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');

const SERVER_ID = uuidv7();
const KICK_RULE_ID = uuidv7();
const ALERT_RULE_ID = uuidv7();

/**
 * Stores the result worker-rcon would write for an `AdminKick` queued on the RCON stream, so the
 * kick is answered at once instead of after the result timeout. Other XADDs are ignored.
 */
async function storeKickResult(
  set: (key: string, value: string) => Promise<unknown>,
  xaddArgs: string[],
  result: Record<string, unknown>,
): Promise<void> {
  if (xaddArgs[0] !== `rcon:commands:${SERVER_ID}`) return;
  const request = JSON.parse(xaddArgs[xaddArgs.indexOf('request') + 1] ?? '{}');
  await set(
    `rcon:command-result:${request.request_id}`,
    JSON.stringify({
      server_id: SERVER_ID,
      request_id: request.request_id,
      completed_at: new Date().toISOString(),
      duration_ms: 1,
      ...result,
    }),
  );
}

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
    expire: vi.fn(async () => 1),
    del: vi.fn(async (key: string) => (store.delete(key) ? 1 : 0)),
    /** worker-rcon results: `xadd` answers every kick, otherwise it would wait out the result timeout. */
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    /** Queues INCR + EXPIRE so both are sent as one transaction, like ioredis MULTI. */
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
    xadd: vi.fn(async (...args: string[]) => {
      await storeKickResult(redis.set, args, { ok: true, response: '' });
      return 'stream-id';
    }),
    /** Test-only: simulates the 60s cooldown TTL elapsing without touching the escalation counter. */
    __clearCooldowns: () => {
      for (const key of [...store.keys()]) {
        if (key.startsWith('banname:cooldown:')) store.delete(key);
      }
    },
  };
  return redis as unknown as Redis & typeof redis;
}

function connectEvent(
  overrides: { name?: string; eosId?: string | null; steamId64?: string } = {},
): EventEnvelope {
  return {
    event_id: uuidv7(),
    version: 1,
    type: 'player.connected',
    server_id: SERVER_ID,
    ts: new Date().toISOString(),
    actor: null,
    correlation_id: null,
    payload: {
      name: overrides.name ?? 'ProCheaterOne',
      eos_id: overrides.eosId === undefined ? 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1' : overrides.eosId,
      steam_id64: overrides.steamId64 ?? '76561198990000001',
      ip: null,
    },
  };
}

/**
 * `handleBannedNameEvent` also XADDs the `banname.matched` event onto the
 * server's event stream (via publish.ts); these helpers isolate assertions
 * to the RCON command stream specifically, ignoring that unrelated XADD.
 */
function rconXaddCalls(redis: ReturnType<typeof makeRedis>): unknown[][] {
  return redis.xadd.mock.calls.filter((call) => call[0] === `rcon:commands:${SERVER_ID}`);
}

const TEST_PLAYER_NAMES_NORMALIZED = ['procheaterone', 'suspectplayer', 'x'];

async function cleanupPlayers(): Promise<void> {
  // audit_log is append-only (DB trigger denies deletes); the player.created
  // rows it accumulates here are harmless residue in an isolated test DB.
  await db
    .delete(players)
    .where(inArray(players.canonicalNameNormalized, TEST_PLAYER_NAMES_NORMALIZED));
}

beforeAll(async () => {
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'Banname Test Server',
    slug: `banname-test-${SERVER_ID.slice(0, 8)}`,
  });
});

beforeEach(async () => {
  await db.insert(bannedNameRules).values([
    {
      id: KICK_RULE_ID,
      pattern: 'cheater',
      matchType: 'substring',
      action: 'kick',
      reason: 'читер в нике',
      isActive: true,
    },
    {
      id: ALERT_RULE_ID,
      pattern: 'suspect',
      matchType: 'substring',
      action: 'alert',
      reason: 'подозрительный ник',
      isActive: true,
    },
  ]);
});

afterEach(async () => {
  await db.delete(moderationActions).where(eq(moderationActions.serverId, SERVER_ID));
  await db.delete(events).where(eq(events.serverId, SERVER_ID));
  await cleanupPlayers();
  await db.delete(bannedNameRules).where(eq(bannedNameRules.id, KICK_RULE_ID));
  await db.delete(bannedNameRules).where(eq(bannedNameRules.id, ALERT_RULE_ID));
});

afterAll(async () => {
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

describeIfDb('buildBannedNameKickMessage', () => {
  it('includes the rule reason in both Russian and English', () => {
    const message = buildBannedNameKickMessage('читер в нике');
    expect(message).toContain('читер в нике');
    expect(message.toLowerCase()).toContain('kicked');
  });

  it('omits the parenthetical when there is no reason', () => {
    const message = buildBannedNameKickMessage(null);
    expect(message).not.toContain('()');
  });

  it('strips newlines and caps length so it stays RCON-safe', () => {
    const message = buildBannedNameKickMessage(`bad\r\nreason${'x'.repeat(400)}`);
    expect(message).not.toMatch(/[\r\n]/);
    expect(message.length).toBeLessThanOrEqual(280);
  });
});

describeIfDb('handleBannedNameEvent', () => {
  it('is a no-op for events other than player.connected', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const event: EventEnvelope = {
      event_id: uuidv7(),
      version: 1,
      type: 'player.disconnected',
      server_id: SERVER_ID,
      ts: new Date().toISOString(),
      actor: null,
      correlation_id: null,
      payload: { steam_id64: '76561198990000001', eos_id: null, reason: null },
    };
    const result = await handleBannedNameEvent(db, redis, { serverId: SERVER_ID, event }, cache);
    expect(result).toEqual({ outcome: 'ignored' });
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('returns no_match for a nickname matching no active rule', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const result = await handleBannedNameEvent(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent({ name: 'TotallyFineName' }) },
      cache,
    );
    expect(result).toEqual({ outcome: 'no_match' });
  });

  it('enqueues an AdminKick for a kick rule, targeting eos_id', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const result = await handleBannedNameEvent(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent() },
      cache,
    );

    expect(result).toMatchObject({ outcome: 'handled', ruleId: KICK_RULE_ID, kickEnqueued: true });
    const rconCalls = rconXaddCalls(redis);
    expect(rconCalls).toHaveLength(1);
    const xaddCall = rconCalls[0];
    const requestJson = xaddCall![xaddCall!.indexOf('request') + 1] as string;
    const parsed = rconCommandRequestSchema.parse(JSON.parse(requestJson));
    expect(parsed.command).toBe('AdminKick');
    expect(parsed.args[0]).toBe('a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1');
    expect(parsed.args[1]).toContain('читер в нике');
  });

  it('falls back to steam_id64 as the kick target when eos_id is absent', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    await handleBannedNameEvent(
      db,
      redis,
      {
        serverId: SERVER_ID,
        event: connectEvent({ eosId: null, steamId64: '76561198990000002' }),
      },
      cache,
    );

    const xaddCall = rconXaddCalls(redis)[0];
    const requestJson = xaddCall![xaddCall!.indexOf('request') + 1] as string;
    const parsed = rconCommandRequestSchema.parse(JSON.parse(requestJson));
    expect(parsed.args[0]).toBe('76561198990000002');
  });

  it('records a name_kick moderation action authored by the system', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const result = await handleBannedNameEvent(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent() },
      cache,
    );
    expect(result.outcome).toBe('handled');
    const playerId = result.outcome === 'handled' ? result.playerId : null;
    expect(playerId).not.toBeNull();

    const rows = await db
      .select()
      .from(moderationActions)
      .where(eq(moderationActions.playerId, playerId as string));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actionType).toBe('name_kick');
    expect(rows[0]!.authorSystemLabel).toBe('banname-worker');
    expect(rows[0]!.authorPlayerId).toBeNull();
    expect(rows[0]!.reason).toBe('читер в нике');
    expect(rows[0]!.context).toMatchObject({ rule_id: KICK_RULE_ID, nickname: 'ProCheaterOne' });
  });

  it('creates a new player row when no identity match exists yet', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const result = await handleBannedNameEvent(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent() },
      cache,
    );
    expect(result.outcome).toBe('handled');
    if (result.outcome !== 'handled') throw new Error('expected handled outcome');
    expect(result.playerId).not.toBeNull();

    const seeded = await db
      .select()
      .from(players)
      .where(eq(players.id, result.playerId as string));
    expect(seeded).toHaveLength(1);
    expect(seeded[0]!.eosId).toBe('a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1');
  });

  it('increments hit_count and sets last_hit_at only on the matched rule', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    await handleBannedNameEvent(db, redis, { serverId: SERVER_ID, event: connectEvent() }, cache);

    const kickRule = await db
      .select()
      .from(bannedNameRules)
      .where(eq(bannedNameRules.id, KICK_RULE_ID));
    expect(kickRule[0]!.hitCount).toBe(1);
    expect(kickRule[0]!.lastHitAt).not.toBeNull();

    const alertRule = await db
      .select()
      .from(bannedNameRules)
      .where(eq(bannedNameRules.id, ALERT_RULE_ID));
    expect(alertRule[0]!.hitCount).toBe(0);
    expect(alertRule[0]!.lastHitAt).toBeNull();
  });

  it('persists and publishes a banname.matched event envelope', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const result = await handleBannedNameEvent(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent() },
      cache,
    );
    if (result.outcome !== 'handled') throw new Error('expected handled outcome');

    const eventRows = await db
      .select()
      .from(events)
      .where(and(eq(events.serverId, SERVER_ID), eq(events.kind, 'banname.matched')));
    expect(eventRows).toHaveLength(1);
    expect(eventRows[0]!.payload).toMatchObject({
      rule_id: KICK_RULE_ID,
      nickname: 'ProCheaterOne',
      action: 'kick',
      escalated: false,
      player_id: result.playerId,
    });

    const liveBusCall = redis.publish.mock.calls.find((call) => call[0] === 'live-bus');
    expect(liveBusCall).toBeDefined();
    const frame = JSON.parse(liveBusCall?.[1] as string);
    expect(frame.type).toBe('banname.matched');
    expect(frame.data.action).toBe('kick');
  });

  it('does not kick, but alerts, records, and publishes for an alert rule', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const result = await handleBannedNameEvent(
      db,
      redis,
      {
        serverId: SERVER_ID,
        event: connectEvent({ name: 'SuspectPlayer', steamId64: '76561198990000003' }),
      },
      cache,
    );

    expect(result).toMatchObject({
      outcome: 'handled',
      ruleId: ALERT_RULE_ID,
      kickEnqueued: false,
    });
    expect(rconXaddCalls(redis)).toHaveLength(0);

    const liveBusCall = redis.publish.mock.calls.find((call) => call[0] === 'live-bus');
    const frame = JSON.parse(liveBusCall?.[1] as string);
    expect(frame.data.action).toBe('alert');

    if (result.outcome !== 'handled') throw new Error('expected handled outcome');
    const rows = await db
      .select()
      .from(moderationActions)
      .where(eq(moderationActions.playerId, result.playerId as string));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actionType).toBe('name_kick');
  });

  it('cooldown: a second connect within 60s for the same identity+rule is a no-op', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const first = await handleBannedNameEvent(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent() },
      cache,
    );
    expect(first.outcome).toBe('handled');

    redis.xadd.mockClear();
    const second = await handleBannedNameEvent(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent() },
      cache,
    );
    expect(second).toEqual({ outcome: 'cooldown', ruleId: KICK_RULE_ID });
    expect(redis.xadd).not.toHaveBeenCalled();

    const kickRule = await db
      .select()
      .from(bannedNameRules)
      .where(eq(bannedNameRules.id, KICK_RULE_ID));
    expect(kickRule[0]!.hitCount).toBe(1);
  });

  it('escalation: downgrades the 4th kick within the window to an alert', async () => {
    const redis = makeRedis();
    const cache = new BannedNameRuleCache(db, 0);
    const eosId = 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2';
    const steamId64 = '76561198990000099';
    const results = [];
    for (let i = 0; i < 4; i++) {
      const result = await handleBannedNameEvent(
        db,
        redis,
        { serverId: SERVER_ID, event: connectEvent({ eosId, steamId64 }) },
        cache,
      );
      results.push(result);
      // The 60s cooldown would otherwise block every reconnect after the
      // first; clearing it simulates repeated reconnects >60s apart while
      // the same player is still inside the 10-minute escalation window.
      redis.__clearCooldowns();
    }

    expect(results[0]).toMatchObject({ outcome: 'handled', escalated: false, kickEnqueued: true });
    expect(results[1]).toMatchObject({ outcome: 'handled', escalated: false, kickEnqueued: true });
    expect(results[2]).toMatchObject({ outcome: 'handled', escalated: false, kickEnqueued: true });
    expect(results[3]).toMatchObject({
      outcome: 'handled',
      escalated: true,
      kickEnqueued: false,
      effectiveAction: 'alert',
    });
    expect(rconXaddCalls(redis)).toHaveLength(3);
    expect(redis.multi).toHaveBeenCalledTimes(4);
    expect(redis.expire).toHaveBeenCalledWith(`banname:kicks:${eosId}`, 600, 'NX');
  });

  describe('worker-rcon outcome of the connect-time kick (#192)', () => {
    /** Answers every AdminKick queued on the RCON stream with `result` (stored like worker-rcon does). */
    function answerKicks(redis: ReturnType<typeof makeRedis>, result: Record<string, unknown>) {
      redis.xadd.mockImplementation(async (...args: string[]) => {
        await storeKickResult(redis.set, args, result);
        return 'stream-id';
      });
    }
    const cooldownKey = `banname:cooldown:a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1:${KICK_RULE_ID}`;

    it('releases the cooldown and records not_sent when the kick is dropped twice', async () => {
      const redis = makeRedis();
      answerKicks(redis, { ok: false, error: 'stale' });
      const result = await handleBannedNameEvent(
        db,
        redis,
        { serverId: SERVER_ID, event: connectEvent() },
        new BannedNameRuleCache(db, 0),
      );

      expect(result).toMatchObject({ outcome: 'handled', kickEnqueued: false });
      expect(rconXaddCalls(redis)).toHaveLength(2);
      expect(redis.del).toHaveBeenCalledWith(cooldownKey);
      if (result.outcome !== 'handled') throw new Error('expected handled outcome');
      const rows = await db
        .select()
        .from(moderationActions)
        .where(eq(moderationActions.playerId, result.playerId as string));
      expect(rows[0]?.context).toMatchObject({ kick_enqueued: false, kick_outcome: 'not_sent' });
    });

    it('does not count kicks that never ran towards escalation', async () => {
      const redis = makeRedis();
      answerKicks(redis, { ok: false, error: 'stale' });
      const cache = new BannedNameRuleCache(db, 0);
      const results = [];
      for (let i = 0; i < 5; i++) {
        results.push(
          await handleBannedNameEvent(
            db,
            redis,
            { serverId: SERVER_ID, event: connectEvent() },
            cache,
          ),
        );
      }

      // Every attempt was dropped before the game: none of them used up the kick budget.
      expect(results.map((r) => (r.outcome === 'handled' ? r.escalated : null))).toEqual([
        false,
        false,
        false,
        false,
        false,
      ]);
      expect(redis.decr).toHaveBeenCalledTimes(5);
      expect(await redis.exists('banname:kicks:a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1')).toBe(0);
    });

    it('keeps the cooldown and records the kick as replied when the worker ran it', async () => {
      const redis = makeRedis();
      answerKicks(redis, { ok: true, response: '' });
      const result = await handleBannedNameEvent(
        db,
        redis,
        { serverId: SERVER_ID, event: connectEvent() },
        new BannedNameRuleCache(db, 0),
      );

      expect(result).toMatchObject({ outcome: 'handled', kickEnqueued: true });
      expect(redis.del).not.toHaveBeenCalled();
      if (result.outcome !== 'handled') throw new Error('expected handled outcome');
      const rows = await db
        .select()
        .from(moderationActions)
        .where(eq(moderationActions.playerId, result.playerId as string));
      expect(rows[0]?.context).toMatchObject({ kick_enqueued: true, kick_outcome: 'replied' });
    });
  });

  it('swallows an rcon xadd failure and still writes the ledger with kick_enqueued=false', async () => {
    const redis = makeRedis();
    redis.xadd.mockRejectedValueOnce(new Error('worker-rcon unreachable'));
    const cache = new BannedNameRuleCache(db, 0);
    const result = await handleBannedNameEvent(
      db,
      redis,
      { serverId: SERVER_ID, event: connectEvent() },
      cache,
    );

    expect(result).toMatchObject({ outcome: 'handled', kickEnqueued: false });
    if (result.outcome !== 'handled') throw new Error('expected handled outcome');
    const rows = await db
      .select()
      .from(moderationActions)
      .where(eq(moderationActions.playerId, result.playerId as string));
    expect(rows[0]!.context).toMatchObject({
      kick_enqueued: false,
      kick_outcome: 'enqueue_failed',
    });
    // The kick never ran, so it must not hold the cooldown: a reconnect inside 60 s is enforced.
    expect(redis.del).toHaveBeenCalledWith(
      `banname:cooldown:a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1:${KICK_RULE_ID}`,
    );

    const kickRule = await db
      .select()
      .from(bannedNameRules)
      .where(eq(bannedNameRules.id, KICK_RULE_ID));
    expect(kickRule[0]!.hitCount).toBe(1);
  });
});
