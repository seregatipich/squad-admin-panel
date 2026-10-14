import type { EventEnvelope } from '@squad/shared-types';
import { describe, expect, it, vi } from 'vitest';
import type { AlertRuleInput } from '../../src/log-ingest/alerts/engine.js';
import { handleAlertEvent } from '../../src/log-ingest/alerts/store.js';

/**
 * Regression tests for the dedup claim order of `handleAlertEvent`: a failure
 * while storing an alert must leave the event retryable. They run against an
 * in-memory Redis and a recording database, so they need neither service.
 */

const SERVER_ID = '00000000-0000-7000-8000-000000002001';

function crashRule(id: string): AlertRuleInput {
  return {
    id,
    name: 'Crash',
    type: 'server_crashed',
    config: {},
    channels: [],
    enabled: true,
  } as AlertRuleInput;
}

function floodRule(id: string): AlertRuleInput {
  return {
    id,
    name: 'Flood',
    type: 'unusual_activity',
    config: { windowMinutes: 5, connectThreshold: 1 },
    channels: [],
    enabled: true,
  } as AlertRuleInput;
}

function event(id: string, type: string, ts = new Date().toISOString()): EventEnvelope {
  return {
    event_id: id,
    version: 1,
    type,
    server_id: SERVER_ID,
    ts,
    actor: null,
    correlation_id: null,
    payload: { name: 'P', steam_id64: '76561198100020001', eos_id: null, ip: null },
  } as EventEnvelope;
}

/** The slice of ioredis the alert runtime uses, backed by a Map. */
function memoryRedis() {
  const strings = new Map<string, string>();
  const sorted = new Map<string, Map<string, number>>();
  return {
    strings,
    exists: vi.fn(async (key: string) => (strings.has(key) ? 1 : 0)),
    set: vi.fn(async (key: string, value: string, ...flags: (string | number)[]) => {
      if (flags.includes('NX') && strings.has(key)) return null;
      strings.set(key, value);
      return 'OK';
    }),
    del: vi.fn(async (key: string) => (strings.delete(key) ? 1 : 0)),
    publish: vi.fn(async () => 1),
    incr: vi.fn(async (key: string) => {
      const next = Number(strings.get(key) ?? 0) + 1;
      strings.set(key, String(next));
      return next;
    }),
    zadd: vi.fn(async (key: string, score: number, member: string) => {
      sorted.set(key, (sorted.get(key) ?? new Map()).set(member, score));
      return 1;
    }),
    zremrangebyscore: vi.fn(async () => 0),
    pexpire: vi.fn(async () => 1),
    zcount: vi.fn(async (key: string, min: number, max: number) => {
      const members = [...(sorted.get(key)?.values() ?? [])];
      return members.filter((score) => score >= min && score <= max).length;
    }),
  };
}

/** A database whose `alert_events` insert fails for the first `failures` calls. */
function recordingDb(failures: number) {
  const stored: unknown[] = [];
  let remaining = failures;
  const db = {
    insert: () => ({
      values: async (row: unknown) => {
        if (remaining > 0) {
          remaining -= 1;
          throw new Error('alert_events insert failed');
        }
        stored.push(row);
      },
    }),
  };
  return { db: db as never, stored };
}

function rulesOf(...rules: AlertRuleInput[]) {
  return { enabledRules: async () => rules };
}

describe('handleAlertEvent retry after a failed alert write', () => {
  it('raises the alert on the retry instead of reporting the event as a duplicate', async () => {
    const redis = memoryRedis();
    const { db, stored } = recordingDb(1);
    const rules = rulesOf(crashRule('00000000-0000-7000-8000-000000002011'));
    const crashed = event('00000000-0000-7000-8000-000000002021', 'server.crashed');

    await expect(handleAlertEvent(db, redis as never, rules, crashed)).rejects.toThrow(
      'alert_events insert failed',
    );
    const retry = await handleAlertEvent(db, redis as never, rules, crashed);

    expect(retry).toEqual({ outcome: 'evaluated', raised: 1, suppressed: 0 });
    expect(stored).toHaveLength(1);
  });

  it('still drops a replay of an event that was evaluated successfully', async () => {
    const redis = memoryRedis();
    const { db, stored } = recordingDb(0);
    const rules = rulesOf(crashRule('00000000-0000-7000-8000-000000002012'));
    const crashed = event('00000000-0000-7000-8000-000000002022', 'server.crashed');

    await handleAlertEvent(db, redis as never, rules, crashed);
    const replay = await handleAlertEvent(db, redis as never, rules, crashed);

    expect(replay).toEqual({ outcome: 'duplicate' });
    expect(stored).toHaveLength(1);
  });

  it('does not raise an event twice when two evaluations of it overlap', async () => {
    const redis = memoryRedis();
    const { db, stored } = recordingDb(0);
    const rules = rulesOf(crashRule('00000000-0000-7000-8000-000000002013'));
    const crashed = event('00000000-0000-7000-8000-000000002023', 'server.crashed');

    const outcomes = await Promise.all([
      handleAlertEvent(db, redis as never, rules, crashed),
      handleAlertEvent(db, redis as never, rules, crashed),
    ]);

    expect(outcomes.map((outcome) => outcome.outcome).sort()).toEqual(['duplicate', 'evaluated']);
    expect(stored).toHaveLength(1);
  });

  it('releases the unusual_activity cooldown of a failed alert so the retry is not suppressed', async () => {
    const redis = memoryRedis();
    const { db, stored } = recordingDb(1);
    const rules = rulesOf(floodRule('00000000-0000-7000-8000-000000002014'));
    const joined = event('00000000-0000-7000-8000-000000002024', 'player.connected');

    await expect(handleAlertEvent(db, redis as never, rules, joined)).rejects.toThrow();
    const retry = await handleAlertEvent(db, redis as never, rules, joined);

    expect(retry).toEqual({ outcome: 'evaluated', raised: 1, suppressed: 0 });
    expect(stored).toHaveLength(1);
  });

  it('does not store the alert of an earlier rule again when a later rule failed and the event is retried', async () => {
    const redis = memoryRedis();
    const stored: Array<{ ruleId: string }> = [];
    let inserts = 0;
    const db = {
      insert: () => ({
        values: async (row: { ruleId: string }) => {
          inserts += 1;
          if (inserts === 2) throw new Error('alert_events insert failed');
          stored.push(row);
        },
      }),
    } as never;
    const first = '00000000-0000-7000-8000-000000002015';
    const second = '00000000-0000-7000-8000-000000002016';
    const rules = rulesOf(crashRule(first), crashRule(second));
    const crashed = event('00000000-0000-7000-8000-000000002025', 'server.crashed');

    await expect(handleAlertEvent(db, redis as never, rules, crashed)).rejects.toThrow(
      'alert_events insert failed',
    );
    const retry = await handleAlertEvent(db, redis as never, rules, crashed);

    expect(retry).toEqual({ outcome: 'evaluated', raised: 1, suppressed: 0 });
    expect(stored.map((row) => row.ruleId).sort()).toEqual([first, second]);
  });

  it('keeps the stored alert and does not fail the event when the live-bus publish fails', async () => {
    const redis = memoryRedis();
    redis.publish.mockRejectedValueOnce(new Error('redis publish failed'));
    const { db, stored } = recordingDb(0);
    const rules = rulesOf(crashRule('00000000-0000-7000-8000-000000002017'));
    const crashed = event('00000000-0000-7000-8000-000000002026', 'server.crashed');

    const outcome = await handleAlertEvent(db, redis as never, rules, crashed);

    expect(outcome).toEqual({ outcome: 'evaluated', raised: 1, suppressed: 0 });
    expect(stored).toHaveLength(1);
  });

  it('does not insert the alert again when the evaluation is retried after the publish failed', async () => {
    const redis = memoryRedis();
    redis.publish.mockRejectedValueOnce(new Error('redis publish failed'));
    const { db, stored } = recordingDb(0);
    const rules = rulesOf(crashRule('00000000-0000-7000-8000-000000002018'));
    const crashed = event('00000000-0000-7000-8000-000000002027', 'server.crashed');

    await handleAlertEvent(db, redis as never, rules, crashed);
    // The stream reader redelivers an entry that was not acked (a crash after the
    // alerts were stored but before the event's dedup key was set).
    redis.strings.delete(`dedup:log-ingest-alerts:v1:${crashed.event_id}`);
    const retry = await handleAlertEvent(db, redis as never, rules, crashed);

    expect(retry).toEqual({ outcome: 'evaluated', raised: 0, suppressed: 0 });
    expect(stored).toHaveLength(1);
  });
});
