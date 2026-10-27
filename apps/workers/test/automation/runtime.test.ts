import { randomUUID } from 'node:crypto';
import {
  auditLog,
  automationRules,
  automationRuns,
  createDatabaseClient,
  type DatabaseClient,
} from '@squad/db';
import type { AutomationMatch, AutomationRuleInput, EventEnvelope } from '@squad/shared-types';
import { rconCommandStream, runMatch } from '@squad/shared-types';
import { and, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  describeIfDbAndRedis,
  describeIfRedis,
} from '../../../../packages/db/test/helpers/describe-if.js';
import {
  automationRconRequestId,
  createRunMatchDeps,
  loadEnabledAutomationRules,
  resolvePlayerFlags,
} from '../../src/automation/rules/deps.js';
import {
  type AutomationRuntimeDeps,
  processAutomationEnvelope,
} from '../../src/automation/rules/runtime.js';
import { fakeRconRedis } from '../_shared/fake-rcon-redis.js';
import { startFakeRconWorker } from '../_shared/fake-rcon-worker.js';

function envelope(overrides: Partial<EventEnvelope>): EventEnvelope {
  return {
    event_id: randomUUID(),
    version: 1,
    type: 'rcon.players_polled',
    server_id: randomUUID(),
    ts: new Date().toISOString(),
    actor: { kind: 'system', id: null },
    correlation_id: null,
    payload: {},
    ...overrides,
  };
}

function playerCountRule(): AutomationRuleInput {
  return {
    id: randomUUID(),
    serverId: null,
    name: 'full server broadcast',
    conditionType: 'player_count',
    condition: { operator: 'gte', threshold: 2 },
    actionType: 'rcon_command',
    action: { command: 'AdminBroadcast', args: ['full'] },
    enabled: true,
  };
}

describe('processAutomationEnvelope — mapping & cooldown (mocked deps)', () => {
  function makeDeps(overrides: Partial<AutomationRuntimeDeps> = {}): {
    deps: AutomationRuntimeDeps;
    fired: unknown[];
    setCalls: unknown[][];
  } {
    const fired: unknown[] = [];
    const setCalls: unknown[][] = [];
    const deps: AutomationRuntimeDeps = {
      loadRules: async () => [playerCountRule()],
      resolvePlayerFlags: async () => [],
      runMatch: async (match) => {
        fired.push(match);
        return {
          ruleId: match.ruleId,
          serverId: match.serverId,
          matched: {},
          actionResult: {},
          dryRun: false,
          status: 'executed',
        };
      },
      redis: {
        eval: vi.fn(async (...args: unknown[]) => {
          setCalls.push(args);
          return 1;
        }),
        set: vi.fn(async () => 'OK'),
        del: vi.fn(async () => 0),
      } as never,
      ...overrides,
    };
    return { deps, fired, setCalls };
  }

  it('fires a player_count rule from an rcon.players_polled tick', async () => {
    const { deps, fired } = makeDeps();
    await processAutomationEnvelope(
      deps,
      envelope({ type: 'rcon.players_polled', payload: { players: [{}, {}, {}] } }),
    );
    expect(fired).toHaveLength(1);
  });

  it('fires a player_count rule from the player_count field worker-rcon now sends', async () => {
    const { deps, fired } = makeDeps();
    await processAutomationEnvelope(
      deps,
      envelope({ type: 'rcon.players_polled', payload: { player_count: 3 } }),
    );
    expect(fired).toHaveLength(1);
  });

  it('does not fire player_count when player_count is under threshold', async () => {
    const { deps, fired } = makeDeps();
    await processAutomationEnvelope(
      deps,
      envelope({ type: 'rcon.players_polled', payload: { player_count: 1 } }),
    );
    expect(fired).toHaveLength(0);
  });

  it('does not fire player_count when the count is under threshold', async () => {
    const { deps, fired } = makeDeps();
    await processAutomationEnvelope(
      deps,
      envelope({ type: 'rcon.players_polled', payload: { players: [{}] } }),
    );
    expect(fired).toHaveLength(0);
  });

  it('reports a matched rule whose action no longer validates and does not fire it (#260)', async () => {
    const stale: AutomationRuleInput = {
      ...playerCountRule(),
      actionType: 'rcon_command',
      action: { command: 'AdminSetNextLayer', args: ['Narva RAAS v1'] },
    };
    const onInvalidAction = vi.fn();
    const { deps, fired } = makeDeps({ loadRules: async () => [stale], onInvalidAction });
    await processAutomationEnvelope(
      deps,
      envelope({ type: 'rcon.players_polled', payload: { player_count: 3 } }),
    );
    expect(fired).toHaveLength(0);
    expect(onInvalidAction).toHaveBeenCalledExactlyOnceWith(stale);
  });

  it('resolves player flags for a player.connected event', async () => {
    const resolvePlayerFlags = vi.fn(async () => ['watched']);
    const flagRule: AutomationRuleInput = {
      id: randomUUID(),
      serverId: null,
      name: 'watch',
      conditionType: 'player_flag',
      condition: { flag: 'watched', present: true },
      actionType: 'warn',
      action: { message: 'you are watched' },
      enabled: true,
    };
    const { deps, fired } = makeDeps({ loadRules: async () => [flagRule], resolvePlayerFlags });
    await processAutomationEnvelope(
      deps,
      envelope({
        type: 'player.connected',
        payload: { steam_id64: '76561190000000001', eos_id: null, name: 'Bob', ip: null },
      }),
    );
    expect(resolvePlayerFlags).toHaveBeenCalledWith({
      steamId64: '76561190000000001',
      eosId: null,
    });
    expect(fired).toHaveLength(1);
  });

  it('skips the players lookup when no enabled rule matches on player flags', async () => {
    const resolvePlayerFlags = vi.fn(async () => ['watched']);
    const { deps } = makeDeps({ resolvePlayerFlags });
    await processAutomationEnvelope(
      deps,
      envelope({
        type: 'player.connected',
        payload: { steam_id64: '76561190000000001', eos_id: null, name: 'Bob', ip: null },
      }),
    );
    expect(resolvePlayerFlags).not.toHaveBeenCalled();
  });

  it('gates a time_of_day rule behind the per-rule cooldown', async () => {
    const todRule: AutomationRuleInput = {
      id: randomUUID(),
      serverId: null,
      name: 'nightly',
      conditionType: 'time_of_day',
      condition: { startMinute: 0, endMinute: 1439, timezone: 'UTC' },
      actionType: 'rcon_command',
      action: { command: 'AdminBroadcast', args: ['night'] },
      enabled: true,
    };
    // First tick claims the cooldown (script → 1) and fires; second is gated (script → 0).
    const setImpl = vi
      .fn<(...a: unknown[]) => Promise<number>>()
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0);
    const { deps, fired } = makeDeps({
      loadRules: async () => [todRule],
      redis: { eval: setImpl } as never,
    });
    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', payload: {} }));
    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', payload: {} }));
    expect(setImpl).toHaveBeenCalledTimes(2);
    expect(fired).toHaveLength(1);
  });

  function globalTimeOfDayRule(
    actionType: AutomationRuleInput['actionType'] = 'rcon_command',
  ): AutomationRuleInput {
    return {
      id: randomUUID(),
      serverId: null,
      name: 'nightly everywhere',
      conditionType: 'time_of_day',
      condition: { startMinute: 0, endMinute: 1439, timezone: 'UTC' },
      actionType,
      action:
        actionType === 'notify_admin'
          ? { message: 'night', channels: [] }
          : { command: 'AdminBroadcast', args: ['night'] },
      enabled: true,
    };
  }

  /**
   * A Redis fake that honours key existence like the real cooldown: the claim script returns 1
   * for an absent key only. The failure-marker and fingerprint semantics are covered against a
   * real Redis below.
   */
  function cooldownRedis() {
    const keys = new Set<string>();
    return {
      keys,
      redis: {
        eval: vi.fn(async (_script: string, _keyCount: number, key: string) => {
          if (keys.has(key)) return 0;
          keys.add(key);
          return 1;
        }),
        set: vi.fn(async (key: string) => {
          keys.add(key);
          return 'OK';
        }),
        del: vi.fn(async (key: string) => (keys.delete(key) ? 1 : 0)),
      },
    };
  }

  it('keeps a separate time_of_day cooldown per server for a global rule (#842)', async () => {
    const rule = globalTimeOfDayRule();
    const { redis } = cooldownRedis();
    const { deps, fired } = makeDeps({ loadRules: async () => [rule], redis: redis as never });
    const serverA = randomUUID();
    const serverB = randomUUID();

    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: serverA }));
    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: serverB }));
    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: serverA }));

    expect(fired.map((m) => (m as { serverId: string }).serverId)).toEqual([serverA, serverB]);
  });

  it('never spends a server-bound time_of_day cooldown on a serverless events:global envelope (#842)', async () => {
    const rule = globalTimeOfDayRule();
    const { redis, keys } = cooldownRedis();
    const { deps, fired } = makeDeps({ loadRules: async () => [rule], redis: redis as never });
    const serverId = randomUUID();

    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: null }));
    expect(fired).toHaveLength(0);
    expect(keys.size).toBe(0);

    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: serverId }));
    expect(fired).toHaveLength(1);
  });

  it('still fires a serverless notify_admin time_of_day rule once per window', async () => {
    const rule = globalTimeOfDayRule('notify_admin');
    const { redis } = cooldownRedis();
    const { deps, fired } = makeDeps({ loadRules: async () => [rule], redis: redis as never });

    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: null }));
    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: null }));

    expect(fired).toHaveLength(1);
  });

  it('releases the time_of_day cooldown when runMatch throws so the next event retries (#842)', async () => {
    const rule = globalTimeOfDayRule();
    const { redis, keys } = cooldownRedis();
    const runMatch = vi
      .fn<AutomationRuntimeDeps['runMatch']>()
      .mockRejectedValueOnce(new Error('db down'))
      .mockImplementation(async (match) => ({
        ruleId: match.ruleId,
        serverId: match.serverId,
        matched: {},
        actionResult: {},
        dryRun: false,
        status: 'executed',
      }));
    const { deps } = makeDeps({
      loadRules: async () => [rule],
      redis: redis as never,
      runMatch,
      log: { error: vi.fn() },
    });
    const serverId = randomUUID();

    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: serverId }));
    expect(keys.size).toBe(0);
    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: serverId }));
    expect(keys.size).toBe(1);
    expect(runMatch).toHaveBeenCalledTimes(2);
  });

  it('shortens the time_of_day cooldown to the retry backoff after a failure a later attempt can fix', async () => {
    const rule = globalTimeOfDayRule();
    const { redis, keys } = cooldownRedis();
    const runMatch = vi.fn<AutomationRuntimeDeps['runMatch']>(async (match) => ({
      ruleId: match.ruleId,
      serverId: match.serverId,
      matched: {},
      actionResult: { error: 'rcon command not delivered: not_sent', retryable: true },
      dryRun: false,
      status: 'failed',
    }));
    const { deps } = makeDeps({ loadRules: async () => [rule], redis: redis as never, runMatch });
    const serverId = randomUUID();

    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: serverId }));
    await processAutomationEnvelope(deps, envelope({ type: 'server.ready', server_id: serverId }));

    expect(runMatch).toHaveBeenCalledTimes(1);
    expect(keys.size).toBe(1);
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringContaining(rule.id),
      expect.stringMatching(/^retry:/),
      'EX',
      60,
      'XX',
    );
  });

  it('keeps the full time_of_day cooldown after a failure that will repeat', async () => {
    const rule = globalTimeOfDayRule();
    const { redis } = cooldownRedis();
    const runMatch = vi.fn<AutomationRuntimeDeps['runMatch']>(async (match) => ({
      ruleId: match.ruleId,
      serverId: match.serverId,
      matched: {},
      actionResult: { error: 'rcon command not delivered: rejected', retryable: false },
      dryRun: false,
      status: 'failed',
    }));
    const { deps } = makeDeps({ loadRules: async () => [rule], redis: redis as never, runMatch });

    await processAutomationEnvelope(deps, envelope({ type: 'server.ready' }));

    expect(redis.set).toHaveBeenCalledWith(
      expect.stringContaining(rule.id),
      expect.stringMatching(/^rejected:/),
      'KEEPTTL',
      'XX',
    );
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('keeps the claim and still returns the run when the back-off after a failed run cannot be written', async () => {
    const rule = globalTimeOfDayRule();
    const { redis, keys } = cooldownRedis();
    redis.set.mockRejectedValue(new Error('redis down'));
    const runMatch = vi.fn<AutomationRuntimeDeps['runMatch']>(async (match) => ({
      ruleId: match.ruleId,
      serverId: match.serverId,
      matched: {},
      actionResult: { error: 'rcon command not delivered: not_sent', retryable: true },
      dryRun: false,
      status: 'failed',
    }));
    const log = { error: vi.fn() };
    const { deps } = makeDeps({
      loadRules: async () => [rule],
      redis: redis as never,
      runMatch,
      log,
    });
    const serverId = randomUUID();

    const first = await processAutomationEnvelope(
      deps,
      envelope({ type: 'server.ready', server_id: serverId }),
    );
    const second = await processAutomationEnvelope(
      deps,
      envelope({ type: 'server.ready', server_id: serverId }),
    );

    expect(first.map((draft) => draft.status)).toEqual(['failed']);
    expect(second).toEqual([]);
    expect(runMatch).toHaveBeenCalledTimes(1);
    expect(redis.del).not.toHaveBeenCalled();
    expect(keys.size).toBe(1);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'redis down', ruleId: rule.id }),
      expect.stringContaining('back-off'),
    );
  });

  it('rejects when the rules cannot be loaded so the dispatcher leaves the entry pending (#841)', async () => {
    const { deps } = makeDeps({
      loadRules: async () => {
        throw new Error('database unavailable');
      },
    });

    await expect(
      processAutomationEnvelope(deps, envelope({ type: 'server.ready', payload: {} })),
    ).rejects.toThrow('database unavailable');
  });
});

describeIfRedis(
  'processAutomationEnvelope — player_count is edge-triggered (real Redis, #34)',
  () => {
    let redis: Redis;

    beforeAll(() => {
      redis = new Redis(
        process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/13',
      );
    });

    afterAll(async () => {
      await redis?.quit().catch(() => undefined);
    });

    function edgeDeps(rule: AutomationRuleInput): { deps: AutomationRuntimeDeps; fired: string[] } {
      const fired: string[] = [];
      const deps: AutomationRuntimeDeps = {
        loadRules: async () => [rule],
        resolvePlayerFlags: async () => [],
        runMatch: async (match) => {
          fired.push(match.serverId ?? 'global');
          return {
            ruleId: match.ruleId,
            serverId: match.serverId,
            matched: {},
            actionResult: {},
            dryRun: false,
            status: 'executed',
          };
        },
        redis,
      };
      return { deps, fired };
    }

    const poll = (serverId: string, count: number) =>
      envelope({
        type: 'rcon.players_polled',
        server_id: serverId,
        payload: { players: Array.from({ length: count }, () => ({})) },
      });

    it('fires once while the count stays above the threshold, again only after it drops', async () => {
      const rule = playerCountRule();
      const serverId = randomUUID();
      const { deps, fired } = edgeDeps(rule);

      await processAutomationEnvelope(deps, poll(serverId, 3));
      await processAutomationEnvelope(deps, poll(serverId, 3));
      await processAutomationEnvelope(deps, poll(serverId, 4));
      expect(fired).toHaveLength(1);

      await processAutomationEnvelope(deps, poll(serverId, 1));
      await processAutomationEnvelope(deps, poll(serverId, 3));
      expect(fired).toHaveLength(2);

      await redis.del(`automation:pc:${rule.id}:${serverId}`);
    });

    it('tracks the edge per server for a global rule', async () => {
      const rule = playerCountRule();
      const [serverA, serverB] = [randomUUID(), randomUUID()];
      const { deps, fired } = edgeDeps(rule);

      await processAutomationEnvelope(deps, poll(serverA, 3));
      await processAutomationEnvelope(deps, poll(serverB, 3));
      await processAutomationEnvelope(deps, poll(serverA, 3));
      expect(fired).toEqual([serverA, serverB]);

      await redis.del(`automation:pc:${rule.id}:${serverA}`, `automation:pc:${rule.id}:${serverB}`);
    });

    it('a player.connected event carries no count and never re-arms the latch', async () => {
      const rule = playerCountRule();
      const serverId = randomUUID();
      const { deps, fired } = edgeDeps(rule);

      await processAutomationEnvelope(deps, poll(serverId, 3));
      await processAutomationEnvelope(
        deps,
        envelope({ type: 'player.connected', server_id: serverId, payload: {} }),
      );
      await processAutomationEnvelope(deps, poll(serverId, 3));
      expect(fired).toHaveLength(1);

      await redis.del(`automation:pc:${rule.id}:${serverId}`);
    });
  },
);

describeIfRedis(
  'processAutomationEnvelope — a rule edit re-arms a failed rule (real Redis)',
  () => {
    let redis: Redis;

    beforeAll(() => {
      redis = new Redis(
        process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/13',
      );
    });

    afterAll(async () => {
      await redis?.quit().catch(() => undefined);
    });

    const rejection = {
      error: 'rcon command not delivered: rejected',
      retryable: false,
    };

    /**
     * A rule that fails with `failure` until `acceptNow()` is called, loaded from a mutable list.
     * The default failure is a game rejection, which will repeat.
     */
    function harness(initial: AutomationRuleInput[], failure: Record<string, unknown> = rejection) {
      let rules = initial;
      let accepting = false;
      const ran: string[] = [];
      const deps: AutomationRuntimeDeps = {
        loadRules: async () => rules,
        resolvePlayerFlags: async () => [],
        runMatch: async (match) => {
          ran.push(match.ruleId);
          return {
            ruleId: match.ruleId,
            serverId: match.serverId,
            matched: {},
            actionResult: accepting ? {} : failure,
            dryRun: false,
            status: accepting ? 'executed' : 'failed',
          };
        },
        redis,
        retryBackoffSeconds: 60,
      };
      return {
        deps,
        ran,
        setRules: (next: AutomationRuleInput[]) => {
          rules = next;
        },
        acceptNow: () => {
          accepting = true;
        },
      };
    }

    const poll = (serverId: string, count: number) =>
      envelope({
        type: 'rcon.players_polled',
        server_id: serverId,
        payload: { players: Array.from({ length: count }, () => ({})) },
      });
    const tick = (serverId: string) => envelope({ type: 'server.ready', server_id: serverId });

    function timeOfDayRule(): AutomationRuleInput {
      return {
        ...playerCountRule(),
        conditionType: 'time_of_day',
        condition: { startMinute: 0, endMinute: 1439, timezone: 'UTC' },
      };
    }

    /** The same rule after a PATCH: `updated_at` moves on, plus whatever the PATCH changed. */
    const edited = (rule: AutomationRuleInput, changes: Partial<AutomationRuleInput> = {}) => ({
      ...rule,
      updatedAt: new Date(Date.now() + 1_000),
      ...changes,
    });

    const keysOf = (rule: AutomationRuleInput, serverId: string) => [
      `automation:pc:${rule.id}:${serverId}`,
      `automation:tod:${rule.id}:${serverId}`,
    ];

    it('keeps a rejected player_count rule silent for the full latch lifetime while it is not edited', async () => {
      const rule = { ...playerCountRule(), updatedAt: new Date() };
      const serverId = randomUUID();
      const { deps, ran } = harness([rule]);

      await processAutomationEnvelope(deps, poll(serverId, 3));
      expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);

      expect(ran).toHaveLength(1);
      expect(await redis.ttl(`automation:pc:${rule.id}:${serverId}`)).toBeGreaterThan(60);
      await redis.del(...keysOf(rule, serverId));
    });

    it.each([
      ['its action', { action: { command: 'AdminBroadcast', args: ['fixed'] } }],
      ['its condition', { condition: { operator: 'gte', threshold: 3 } }],
      ['only its name', { name: 'renamed' }],
    ] as const)(
      'fires a rejected player_count rule on the next poll once %s is edited',
      async (_what, changes) => {
        const rule = { ...playerCountRule(), updatedAt: new Date() };
        const serverId = randomUUID();
        const { deps, ran, setRules, acceptNow } = harness([rule]);

        await processAutomationEnvelope(deps, poll(serverId, 3));
        expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);

        acceptNow();
        setRules([edited(rule, changes)]);
        const drafts = await processAutomationEnvelope(deps, poll(serverId, 3));

        expect(drafts.map((draft) => draft.status)).toEqual(['executed']);
        expect(ran).toHaveLength(2);
        expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);
        await redis.del(...keysOf(rule, serverId));
      },
    );

    it('fires a rejected time_of_day rule on the next event once its action is edited', async () => {
      const rule = { ...timeOfDayRule(), updatedAt: new Date() };
      const serverId = randomUUID();
      const { deps, ran, setRules, acceptNow } = harness([rule]);

      await processAutomationEnvelope(deps, tick(serverId));
      expect(await processAutomationEnvelope(deps, tick(serverId))).toEqual([]);
      expect(await redis.ttl(`automation:tod:${rule.id}:${serverId}`)).toBeGreaterThan(60);

      acceptNow();
      setRules([edited(rule, { action: { command: 'AdminBroadcast', args: ['fixed'] } })]);
      const drafts = await processAutomationEnvelope(deps, tick(serverId));

      expect(drafts.map((draft) => draft.status)).toEqual(['executed']);
      expect(ran).toHaveLength(2);
      expect(await processAutomationEnvelope(deps, tick(serverId))).toEqual([]);
      await redis.del(...keysOf(rule, serverId));
    });

    it('fires a rejected rule again after it is disabled and enabled', async () => {
      const rule = { ...playerCountRule(), updatedAt: new Date() };
      const serverId = randomUUID();
      const { deps, ran, setRules, acceptNow } = harness([rule]);

      await processAutomationEnvelope(deps, poll(serverId, 3));
      setRules([]);
      expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);

      acceptNow();
      setRules([edited(rule)]);
      const drafts = await processAutomationEnvelope(deps, poll(serverId, 3));

      expect(drafts.map((draft) => draft.status)).toEqual(['executed']);
      expect(ran).toHaveLength(2);
      await redis.del(...keysOf(rule, serverId));
    });

    it('fires a recreated rule at once: it has a new id and so a claim of its own', async () => {
      const rule = { ...playerCountRule(), updatedAt: new Date() };
      const recreated = { ...playerCountRule(), updatedAt: new Date() };
      const serverId = randomUUID();
      const { deps, ran, setRules, acceptNow } = harness([rule]);

      await processAutomationEnvelope(deps, poll(serverId, 3));
      acceptNow();
      setRules([recreated]);
      const drafts = await processAutomationEnvelope(deps, poll(serverId, 3));

      expect(drafts.map((draft) => draft.status)).toEqual(['executed']);
      expect(ran).toEqual([rule.id, recreated.id]);
      await redis.del(...keysOf(rule, serverId), ...keysOf(recreated, serverId));
    });

    it('re-arms a rule that is in its retry backoff when it is edited, and does not extend the backoff otherwise', async () => {
      const rule = { ...playerCountRule(), updatedAt: new Date() };
      const serverId = randomUUID();
      const { deps, setRules } = harness([rule]);
      const retryable = {
        ...deps,
        runMatch: async (match: AutomationMatch) => ({
          ruleId: match.ruleId,
          serverId: match.serverId,
          matched: {},
          actionResult: { error: 'rcon command not delivered: not_sent', retryable: true },
          dryRun: false,
          status: 'failed' as const,
        }),
      };

      await processAutomationEnvelope(retryable, poll(serverId, 3));
      expect(await processAutomationEnvelope(retryable, poll(serverId, 3))).toEqual([]);
      expect(await redis.ttl(`automation:pc:${rule.id}:${serverId}`)).toBeLessThanOrEqual(60);

      setRules([edited(rule)]);
      const drafts = await processAutomationEnvelope(retryable, poll(serverId, 3));
      expect(drafts.map((draft) => draft.status)).toEqual(['failed']);
      await redis.del(...keysOf(rule, serverId));
    });

    it('does not re-fire a successful rule when it is edited: the cooldown and the latch stand', async () => {
      const todRule = { ...timeOfDayRule(), updatedAt: new Date() };
      const pcRule = { ...playerCountRule(), updatedAt: new Date() };
      const serverId = randomUUID();
      const { deps, ran, setRules, acceptNow } = harness([todRule, pcRule]);
      acceptNow();

      await processAutomationEnvelope(deps, tick(serverId));
      await processAutomationEnvelope(deps, poll(serverId, 3));
      const firedBefore = ran.length;

      setRules([edited(todRule), edited(pcRule)]);
      expect(await processAutomationEnvelope(deps, tick(serverId))).toEqual([]);
      expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);

      expect(ran).toHaveLength(firedBefore);
      await redis.del(...keysOf(todRule, serverId), ...keysOf(pcRule, serverId));
    });

    describe('claims written by the previous release', () => {
      const latchKey = (rule: AutomationRuleInput, serverId: string) =>
        `automation:pc:${rule.id}:${serverId}`;

      it('keeps a plain "1" latch: a matching poll fires nothing and refreshes its lifetime', async () => {
        const rule = { ...playerCountRule(), updatedAt: new Date() };
        const serverId = randomUUID();
        const { deps, ran, acceptNow } = harness([rule]);
        acceptNow();
        await redis.set(latchKey(rule, serverId), '1', 'EX', 30);

        expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);

        expect(ran).toEqual([]);
        expect(await redis.ttl(latchKey(rule, serverId))).toBeGreaterThan(60);
        await redis.del(latchKey(rule, serverId));
      });

      it('keeps a plain "1" time_of_day cooldown', async () => {
        const rule = { ...timeOfDayRule(), updatedAt: new Date() };
        const serverId = randomUUID();
        const { deps, ran, acceptNow } = harness([rule]);
        acceptNow();
        await redis.set(`automation:tod:${rule.id}:${serverId}`, '1', 'EX', 30);

        expect(await processAutomationEnvelope(deps, tick(serverId))).toEqual([]);

        expect(ran).toEqual([]);
        await redis.del(...keysOf(rule, serverId));
      });

      it('treats a plain "retry" latch as a back-off: matching polls do not extend it and the rule fires once it has run out', async () => {
        const rule = { ...playerCountRule(), updatedAt: new Date() };
        const serverId = randomUUID();
        const { deps, ran, acceptNow } = harness([rule]);
        acceptNow();
        await redis.set(latchKey(rule, serverId), 'retry', 'PX', 1_500);

        expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);
        expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);

        expect(ran).toEqual([]);
        expect(await redis.ttl(latchKey(rule, serverId))).toBeLessThanOrEqual(2);
        await new Promise((resolve) => setTimeout(resolve, 1_700));
        const drafts = await processAutomationEnvelope(deps, poll(serverId, 3));

        expect(drafts.map((draft) => draft.status)).toEqual(['executed']);
        expect(await redis.get(latchKey(rule, serverId))).toBe('1');
        await redis.del(latchKey(rule, serverId));
      }, 15_000);
    });

    describe.each([
      ['rejected', { error: 'rcon command not delivered: rejected', retryable: false }],
      ['retry', { error: 'rcon command not delivered: not_sent', retryable: true }],
    ])('a "%s" marker on a player_count latch', (state, failure) => {
      async function failOnce() {
        const rule = { ...playerCountRule(), updatedAt: new Date() };
        const serverId = randomUUID();
        const harnessed = harness([rule], failure);
        await processAutomationEnvelope(harnessed.deps, poll(serverId, 3));
        const key = `automation:pc:${rule.id}:${serverId}`;
        expect(await redis.get(key)).toMatch(new RegExp(`^${state}:[0-9a-f]{16}$`));
        return { rule, serverId, key, ...harnessed };
      }

      it('of the same rule version holds: the poll fires nothing', async () => {
        const { deps, ran, key, serverId } = await failOnce();

        expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);

        expect(ran).toHaveLength(1);
        expect(await redis.get(key)).toMatch(new RegExp(`^${state}:`));
        await redis.del(key);
      });

      it('of another rule version counts as unclaimed: the poll fires and the latch is a plain "1"', async () => {
        const { deps, ran, rule, key, serverId, setRules, acceptNow } = await failOnce();
        acceptNow();
        setRules([edited(rule)]);

        const drafts = await processAutomationEnvelope(deps, poll(serverId, 3));

        expect(drafts.map((draft) => draft.status)).toEqual(['executed']);
        expect(ran).toHaveLength(2);
        expect(await redis.get(key)).toBe('1');
        await redis.del(key);
      });
    });

    it.each([
      ['retryable', { error: 'rcon command not delivered: not_sent', retryable: true }],
      ['rejected', { error: 'rcon command not delivered: rejected', retryable: false }],
    ])(
      'does not bring back a latch that was deleted while a %s firing was running',
      async (_what, failure) => {
        const rule = { ...playerCountRule(), updatedAt: new Date() };
        const serverId = randomUUID();
        const key = `automation:pc:${rule.id}:${serverId}`;
        const { deps } = harness([rule]);
        const deleting: AutomationRuntimeDeps = {
          ...deps,
          runMatch: async (match) => {
            await redis.del(key);
            return {
              ruleId: match.ruleId,
              serverId: match.serverId,
              matched: {},
              actionResult: failure,
              dryRun: false,
              status: 'failed',
            };
          },
        };

        const drafts = await processAutomationEnvelope(deleting, poll(serverId, 3));

        expect(drafts.map((draft) => draft.status)).toEqual(['failed']);
        expect(await redis.exists(key)).toBe(0);
      },
    );
  },
);

describeIfDbAndRedis('processAutomationEnvelope — real DB + Redis firing', () => {
  let db: DatabaseClient;
  let redis: Redis;
  let ruleId: string;

  beforeAll(async () => {
    db = createDatabaseClient(process.env.DATABASE_URL as string);
    redis = new Redis(
      process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/13',
    );
    const [row] = await db
      .insert(automationRules)
      .values({
        serverId: null,
        name: `rt-fire-${Date.now()}`,
        conditionType: 'player_count',
        condition: { operator: 'gte', threshold: 2 },
        actionType: 'rcon_command',
        action: { command: 'AdminBroadcast', args: ['full server'] },
        enabled: true,
      })
      .returning({ id: automationRules.id });
    ruleId = row?.id as string;
  }, 30_000);

  afterAll(async () => {
    if (ruleId) await db.delete(automationRules).where(eq(automationRules.id, ruleId));
    await redis?.quit().catch(() => undefined);
  });

  it('an enabled player_count rule fires: RCON enqueued + run + audit rows', async () => {
    const serverId = randomUUID();
    const streamKey = rconCommandStream(serverId);
    const before = await redis.xlen(streamKey);

    const deps: AutomationRuntimeDeps = {
      loadRules: () => loadEnabledAutomationRules(db),
      resolvePlayerFlags: (ref) => resolvePlayerFlags(db, ref),
      runMatch: (match, opts) =>
        runMatch(createRunMatchDeps(db, redis, pino({ level: 'silent' })), match, opts),
      redis,
    };

    const drafts = await processAutomationEnvelope(
      deps,
      envelope({
        type: 'rcon.players_polled',
        server_id: serverId,
        payload: { players: [{}, {}, {}], polled_at: new Date().toISOString(), latency_ms: 5 },
      }),
    );

    expect(drafts.some((d) => d.ruleId === ruleId && d.status === 'executed')).toBe(true);

    const after = await redis.xlen(streamKey);
    expect(after).toBe(before + 1);

    const runs = await db
      .select()
      .from(automationRuns)
      .where(and(eq(automationRuns.ruleId, ruleId), eq(automationRuns.dryRun, false)));
    expect(runs.length).toBeGreaterThanOrEqual(1);
    expect(runs.some((r) => r.status === 'executed')).toBe(true);

    const audits = await db.select().from(auditLog).where(eq(auditLog.targetId, ruleId));
    expect(audits.some((a) => a.actionType === 'automation_rule.fire')).toBe(true);

    await redis.del(streamKey).catch(() => undefined);
  }, 30_000);
});

describe('resolvePlayerFlags — lookup keys (fake db)', () => {
  function fakeDb(rowsBySelect: Array<Array<Record<string, unknown>>>) {
    const select = vi.fn(() => ({
      from: () => ({ where: () => ({ limit: async () => rowsBySelect.shift() ?? [] }) }),
    }));
    return { db: { select } as unknown as DatabaseClient, select };
  }

  it('ignores a non-numeric steam id instead of throwing', async () => {
    const { db, select } = fakeDb([]);
    await expect(
      resolvePlayerFlags(db, { steamId64: 'not-a-steam-id', eosId: null }),
    ).resolves.toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it('prefers the steam match over the eos match', async () => {
    const { db, select } = fakeDb([
      [{ steamEosConflict: false, roleId: 'r1', roleExpiresAt: null }],
    ]);
    const flags = await resolvePlayerFlags(db, { steamId64: '76561190000000001', eosId: 'eos1' });
    expect(flags).toEqual(['has_role']);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('falls back to the eos id when the steam id matches no player', async () => {
    const { db } = fakeDb([[], [{ steamEosConflict: true, roleId: null, roleExpiresAt: null }]]);
    const flags = await resolvePlayerFlags(db, { steamId64: '76561190000000001', eosId: 'eos1' });
    expect(flags).toEqual(['steam_eos_conflict']);
  });
});

describe('createRunMatchDeps — RCON request id', () => {
  it('enqueues under the deterministic request id of the firing, so a redelivery is deduped by worker-rcon', async () => {
    const xadd = vi.fn(async (..._args: unknown[]) => '1-0');
    const eventId = '019f9000-0000-7000-8000-000000000001';
    const ruleId = '019f9000-0000-7000-8000-000000000002';
    const deps = createRunMatchDeps(
      {} as DatabaseClient,
      { xadd } as unknown as Redis,
      pino({ level: 'silent' }),
      automationRconRequestId(eventId, ruleId),
    );

    await deps.enqueueRcon({ serverId: randomUUID(), command: 'AdminWarn', args: ['p', 'x'] });
    await deps.enqueueRcon({ serverId: randomUUID(), command: 'AdminWarn', args: ['p', 'x'] });

    const requestIds = xadd.mock.calls.map(
      (call) => JSON.parse(String(call[call.indexOf('request') + 1])).request_id as string,
    );
    expect(requestIds).toEqual([
      `automation:${eventId}:${ruleId}`,
      `automation:${eventId}:${ruleId}`,
    ]);
  });
});

describe('createRunMatchDeps — RCON outcome (#192)', () => {
  const command = { serverId: randomUUID(), command: 'AdminWarn' as const, args: ['p', 'x'] };

  it('throws when worker-rcon drops the command before the game, after one re-send', async () => {
    const redis = fakeRconRedis(() => ({ ok: false, error: 'stale' }));
    const deps = createRunMatchDeps(
      {} as DatabaseClient,
      redis as unknown as Redis,
      pino({ level: 'silent' }),
      'automation:e:r',
    );

    await expect(deps.enqueueRcon(command)).rejects.toThrow('rcon command not delivered: not_sent');
    expect(redis.requests.map((request) => request.request_id)).toEqual([
      'automation:e:r',
      'automation:e:r#1',
    ]);
  });

  it('throws when the game rejects the command', async () => {
    const redis = fakeRconRedis(() => ({
      ok: true,
      response: 'ERROR: Unable to find player with name or id (p)',
    }));
    const deps = createRunMatchDeps(
      {} as DatabaseClient,
      redis as unknown as Redis,
      pino({ level: 'silent' }),
    );

    await expect(deps.enqueueRcon(command)).rejects.toThrow('rcon command not delivered: rejected');
  });

  it('resolves when the command was answered', async () => {
    const redis = fakeRconRedis();
    const deps = createRunMatchDeps(
      {} as DatabaseClient,
      redis as unknown as Redis,
      pino({ level: 'silent' }),
    );

    await expect(deps.enqueueRcon(command)).resolves.toBeUndefined();
  });
});

describe('processAutomationEnvelope — firing identity', () => {
  it('passes the triggering event id to runMatch', async () => {
    const rule = playerCountRule();
    const runMatch = vi.fn<AutomationRuntimeDeps['runMatch']>(async (match) => ({
      ruleId: match.ruleId,
      serverId: match.serverId,
      matched: match.matched,
      actionResult: null,
      dryRun: false,
      status: 'executed',
    }));
    const serverId = randomUUID();
    const env = envelope({
      type: 'rcon.players_polled',
      server_id: serverId,
      payload: { players: [{}, {}, {}], polled_at: new Date().toISOString(), latency_ms: 5 },
    });

    await processAutomationEnvelope(
      {
        loadRules: async () => [rule],
        resolvePlayerFlags: async () => [],
        runMatch,
        redis: { eval: async () => 1, set: async () => 'OK', del: async () => 1 } as never,
      },
      env,
    );

    expect(runMatch).toHaveBeenCalledWith(
      expect.objectContaining({ ruleId: rule.id }),
      { dryRun: false },
      env.event_id,
    );
  });
});

describeIfDbAndRedis(
  'processAutomationEnvelope — failed firings and their claim (real DB + Redis)',
  () => {
    const log = pino({ level: 'silent' });
    const ruleIds: string[] = [];
    const serverIds: string[] = [];
    let db: DatabaseClient;
    let redis: Redis;

    beforeAll(() => {
      db = createDatabaseClient(process.env.DATABASE_URL as string);
      redis = new Redis(
        process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/13',
      );
    });

    afterAll(async () => {
      for (const id of ruleIds) await db.delete(automationRules).where(eq(automationRules.id, id));
      for (const id of serverIds) await redis.del(rconCommandStream(id));
      await redis?.quit().catch(() => undefined);
    });

    async function insertRule(
      conditionType: 'player_count' | 'time_of_day',
    ): Promise<AutomationRuleInput> {
      const [row] = await db
        .insert(automationRules)
        .values({
          serverId: null,
          name: `rt-failed-${conditionType}-${Date.now()}`,
          conditionType,
          condition:
            conditionType === 'player_count'
              ? { operator: 'gte', threshold: 2 }
              : { startMinute: 0, endMinute: 1439, timezone: 'UTC' },
          actionType: 'rcon_command',
          action: { command: 'AdminBroadcast', args: ['hello'] },
          enabled: true,
        })
        .returning();
      const rule = row as NonNullable<typeof row>;
      ruleIds.push(rule.id);
      return {
        id: rule.id,
        serverId: null,
        name: rule.name,
        conditionType,
        condition: rule.condition,
        actionType: 'rcon_command',
        action: rule.action,
        enabled: true,
      } as AutomationRuleInput;
    }

    function runtimeDeps(
      rule: AutomationRuleInput,
      extra: Partial<AutomationRuntimeDeps> = {},
    ): AutomationRuntimeDeps {
      return {
        loadRules: async () => [rule],
        resolvePlayerFlags: async () => [],
        runMatch: (match, opts, eventId) =>
          runMatch(
            createRunMatchDeps(db, redis, log, automationRconRequestId(eventId, match.ruleId)),
            match,
            opts,
          ),
        redis,
        ...extra,
      };
    }

    const runsOf = (ruleId: string) =>
      db.select().from(automationRuns).where(eq(automationRuns.ruleId, ruleId));

    const poll = (serverId: string, count: number) =>
      envelope({
        type: 'rcon.players_polled',
        server_id: serverId,
        payload: { players: Array.from({ length: count }, () => ({})) },
      });

    function newServer(): string {
      const id = randomUUID();
      serverIds.push(id);
      return id;
    }

    it('records one failed run, not one per roster poll, for a command the game rejects (player_count)', async () => {
      const rule = await insertRule('player_count');
      const serverId = newServer();
      const worker = startFakeRconWorker(redis, serverId, () => ({
        ok: true,
        response: 'ERROR: Unable to parse argument',
      }));
      const deps = runtimeDeps(rule);

      const statuses: string[] = [];
      for (let i = 0; i < 3; i++) {
        const drafts = await processAutomationEnvelope(deps, poll(serverId, 3));
        statuses.push(...drafts.map((draft) => draft.status));
      }

      expect(statuses).toEqual(['failed']);
      expect(await redis.xlen(rconCommandStream(serverId))).toBe(1);
      expect(await runsOf(rule.id)).toHaveLength(1);
      expect((await runsOf(rule.id))[0]?.actionResult).toMatchObject({ retryable: false });
      expect(await redis.ttl(`automation:pc:${rule.id}:${serverId}`)).toBeGreaterThan(60);

      await processAutomationEnvelope(deps, poll(serverId, 1));
      const refired = await processAutomationEnvelope(deps, poll(serverId, 3));
      await worker.stop();
      expect(refired.map((draft) => draft.status)).toEqual(['failed']);
      await redis.del(`automation:pc:${rule.id}:${serverId}`);
    }, 30_000);

    it('records one failed run per window, not per event, while RCON is disconnected (time_of_day)', async () => {
      const rule = await insertRule('time_of_day');
      const serverId = newServer();
      const worker = startFakeRconWorker(redis, serverId, () => ({
        ok: false,
        error: 'rcon not connected',
      }));
      const deps = runtimeDeps(rule);

      const statuses: string[] = [];
      for (let i = 0; i < 3; i++) {
        const drafts = await processAutomationEnvelope(
          deps,
          envelope({ type: 'server.ready', server_id: serverId }),
        );
        statuses.push(...drafts.map((draft) => draft.status));
      }
      await worker.stop();

      expect(statuses).toEqual(['failed']);
      // The one firing is sent twice: the original and the single re-send of a dropped command.
      expect(await redis.xlen(rconCommandStream(serverId))).toBe(2);
      expect(await runsOf(rule.id)).toHaveLength(1);
      expect((await runsOf(rule.id))[0]?.actionResult).toMatchObject({ retryable: true });
      expect(await redis.ttl(`automation:tod:${rule.id}:${serverId}`)).toBeLessThanOrEqual(60);
      await redis.del(`automation:tod:${rule.id}:${serverId}`);
    }, 30_000);

    it('fires again once the retry backoff has run out and RCON is back (time_of_day)', async () => {
      const rule = await insertRule('time_of_day');
      const serverId = newServer();
      let connected = false;
      const worker = startFakeRconWorker(redis, serverId, () =>
        connected ? { ok: true, response: '' } : { ok: false, error: 'rcon not connected' },
      );
      const deps = runtimeDeps(rule, { retryBackoffSeconds: 1 });
      const event = () => envelope({ type: 'server.ready', server_id: serverId });

      const first = await processAutomationEnvelope(deps, event());
      expect(first.map((draft) => draft.status)).toEqual(['failed']);
      expect(await processAutomationEnvelope(deps, event())).toEqual([]);

      connected = true;
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      const retried = await processAutomationEnvelope(deps, event());
      await worker.stop();

      expect(retried.map((draft) => draft.status)).toEqual(['executed']);
      expect(await processAutomationEnvelope(deps, event())).toEqual([]);
      await redis.del(`automation:tod:${rule.id}:${serverId}`);
    }, 30_000);

    it('fires a rejected rule on the next poll once an operator edits it in the database (PATCH, disable, enable)', async () => {
      const rule = await insertRule('player_count');
      const serverId = newServer();
      let accepting = false;
      const worker = startFakeRconWorker(redis, serverId, () =>
        accepting
          ? { ok: true, response: '' }
          : { ok: true, response: 'ERROR: Unable to parse argument' },
      );
      const deps = runtimeDeps(rule, {
        loadRules: async () =>
          (await loadEnabledAutomationRules(db)).filter((loaded) => loaded.id === rule.id),
      });
      const statusesOf = async () =>
        (await processAutomationEnvelope(deps, poll(serverId, 3))).map((draft) => draft.status);
      const edit = (changes: Partial<typeof automationRules.$inferInsert>) =>
        db
          .update(automationRules)
          .set({ ...changes, updatedAt: new Date() })
          .where(eq(automationRules.id, rule.id));

      expect(await statusesOf()).toEqual(['failed']);
      expect(await statusesOf()).toEqual([]);

      await edit({ action: { command: 'AdminBroadcast', args: ['still rejected'] } });
      expect(await statusesOf()).toEqual(['failed']);
      expect(await statusesOf()).toEqual([]);

      await edit({ enabled: false });
      expect(await statusesOf()).toEqual([]);
      accepting = true;
      await edit({ enabled: true });
      expect(await statusesOf()).toEqual(['executed']);
      expect(await statusesOf()).toEqual([]);
      await worker.stop();

      expect((await runsOf(rule.id)).map((run) => run.status).sort()).toEqual([
        'executed',
        'failed',
        'failed',
      ]);
      await redis.del(`automation:pc:${rule.id}:${serverId}`);
    }, 30_000);

    it.each([
      ['action', { action: { command: 'AdminBroadcast', args: ['edited in SQL'] } }],
      ['condition', { condition: { operator: 'gte', threshold: 3 } }],
    ] as const)(
      'fires a rejected rule on the next poll once its %s is edited without updated_at moving',
      async (_what, changes) => {
        const rule = await insertRule('player_count');
        const serverId = newServer();
        const worker = startFakeRconWorker(redis, serverId, () => ({
          ok: true,
          response: 'ERROR: Unable to parse argument',
        }));
        const deps = runtimeDeps(rule, {
          loadRules: async () =>
            (await loadEnabledAutomationRules(db)).filter((loaded) => loaded.id === rule.id),
        });
        const statusesOf = async () =>
          (await processAutomationEnvelope(deps, poll(serverId, 3))).map((draft) => draft.status);

        expect(await statusesOf()).toEqual(['failed']);
        expect(await statusesOf()).toEqual([]);
        const [before] = await db
          .select()
          .from(automationRules)
          .where(eq(automationRules.id, rule.id));

        await db.update(automationRules).set(changes).where(eq(automationRules.id, rule.id));
        const [after] = await db
          .select()
          .from(automationRules)
          .where(eq(automationRules.id, rule.id));
        expect(after?.updatedAt).toEqual(before?.updatedAt);

        expect(await statusesOf()).toEqual(['failed']);
        expect(await statusesOf()).toEqual([]);
        await worker.stop();
        await redis.del(`automation:pc:${rule.id}:${serverId}`);
      },
      30_000,
    );

    it('retries a player_count rule after the backoff, and a steady matching poll does not extend it', async () => {
      const rule = await insertRule('player_count');
      const serverId = newServer();
      let connected = false;
      const worker = startFakeRconWorker(redis, serverId, () =>
        connected ? { ok: true, response: '' } : { ok: false, error: 'rcon not connected' },
      );
      const deps = runtimeDeps(rule, { retryBackoffSeconds: 1 });

      expect(
        (await processAutomationEnvelope(deps, poll(serverId, 3))).map((draft) => draft.status),
      ).toEqual(['failed']);
      expect(await processAutomationEnvelope(deps, poll(serverId, 3))).toEqual([]);
      expect(await redis.ttl(`automation:pc:${rule.id}:${serverId}`)).toBeLessThanOrEqual(1);

      connected = true;
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      const retried = await processAutomationEnvelope(deps, poll(serverId, 3));
      await worker.stop();

      expect(retried.map((draft) => draft.status)).toEqual(['executed']);
      await redis.del(`automation:pc:${rule.id}:${serverId}`);
    }, 30_000);
  },
);

describe('createRunMatchDeps — an unconfirmed, pending or indeterminate command is never a failed run (#192)', () => {
  const match: AutomationMatch = {
    ruleId: randomUUID(),
    ruleName: 'broadcast',
    serverId: randomUUID(),
    conditionType: 'player_count',
    matched: {},
    player: null,
    actionType: 'rcon_command',
    action: { command: 'AdminBroadcast', args: ['hello'] },
  };

  async function runWith(redis: ReturnType<typeof fakeRconRedis>) {
    const rconDeps = createRunMatchDeps(
      {} as DatabaseClient,
      redis as unknown as Redis,
      pino({ level: 'silent' }),
    );
    return runMatch(
      { ...rconDeps, recordRun: async () => undefined, writeAudit: async () => undefined },
      match,
      { dryRun: false },
    );
  }

  it.each([
    ['an empty reply', () => ({ ok: true, response: '' }) as const],
    ['a reply with unknown wording', () => ({ ok: true, response: 'Warned player' }) as const],
    [
      'a command that timed out on the socket',
      () => ({ ok: false, error: 'rcon exec timeout' }) as const,
    ],
    [
      'a command that closed the socket',
      () => ({ ok: false, error: 'rcon socket closed' }) as const,
    ],
    ['a command without a result yet', () => null],
  ])(
    'records %s as executed',
    async (_name, answer) => {
      const draft = await runWith(fakeRconRedis(answer));

      expect(draft.status).toBe('executed');
    },
    15_000,
  );

  it.each([
    [
      'rejected by the game',
      { ok: true, response: 'ERROR: Unable to parse argument' } as const,
      false,
    ],
    [
      'invalid for worker-rcon',
      { ok: false, error: 'AdminBroadcast expects 1 argument' } as const,
      false,
    ],
    ['dropped as stale', { ok: false, error: 'stale' } as const, true],
    ['sent while RCON is not connected', { ok: false, error: 'rcon not connected' } as const, true],
  ])('marks a command %s as failed with retryable=%s', async (_name, answer, retryable) => {
    const draft = await runWith(fakeRconRedis(() => answer));

    expect(draft.status).toBe('failed');
    expect(draft.actionResult).toMatchObject({ retryable });
  });
});
