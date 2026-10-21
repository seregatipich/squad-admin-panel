import { randomUUID } from 'node:crypto';
import {
  alertEvents,
  alertRules,
  createDatabaseClient,
  matches,
  remoteListTokens,
  servers,
} from '@squad/db';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { createStaleListFetchDeps } from '../../src/scheduler/deps.js';
import {
  runStaleListFetchTick,
  STALE_LIST_FETCH_EVENT_KIND,
} from '../../src/scheduler/stale-list-fetch-tick.js';

/**
 * Issue #196, S6: the scheduler's stale ban-list fetch tick against a real Postgres, through the
 * production deps (`createStaleListFetchDeps`), the shared staleness verdict in `@squad/db` and
 * the alert rules a deployment configures.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDatabaseClient(DATABASE_URL) : null;

const NOW = new Date('2026-10-21T12:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 3_600_000;

const staleServerId = randomUUID();
const freshServerId = randomUUID();
const stoppedServerId = randomUUID();
const measuredServerId = randomUUID();
const ruleIds = { warning: randomUUID(), critical: randomUUID(), other: randomUUID() };
const disabledRuleId = randomUUID();
const serverIds = [staleServerId, freshServerId, stoppedServerId, measuredServerId];

function deps() {
  if (!db) throw new Error('database not configured');
  return { ...createStaleListFetchDeps(db), now: NOW, diag: { emit: vi.fn() } };
}

async function alertsFor(serverId: string) {
  if (!db) throw new Error('database not configured');
  const rows = await db
    .select({
      ruleId: alertEvents.ruleId,
      severity: alertEvents.severity,
      payload: alertEvents.payload,
    })
    .from(alertEvents)
    .where(inArray(alertEvents.ruleId, [...Object.values(ruleIds), disabledRuleId]));
  return rows.filter((row) => (row.payload as { server_id?: string }).server_id === serverId);
}

async function setFetchedAt(serverId: string, lastFetchedAt: Date) {
  if (!db) throw new Error('database not configured');
  await db
    .update(remoteListTokens)
    .set({ lastFetchedAt })
    .where(eq(remoteListTokens.serverId, serverId));
}

beforeAll(async () => {
  if (!db) return;
  await db.insert(servers).values([
    {
      id: staleServerId,
      displayName: 'Stale fetch',
      slug: `stale-${staleServerId}`,
      status: 'running',
    },
    {
      id: freshServerId,
      displayName: 'Fresh fetch',
      slug: `fresh-${freshServerId}`,
      status: 'running',
    },
    {
      id: stoppedServerId,
      displayName: 'Stopped',
      slug: `stopped-${stoppedServerId}`,
      status: 'stopped',
    },
    {
      id: measuredServerId,
      displayName: 'Measured',
      slug: `measured-${measuredServerId}`,
      status: 'running',
    },
  ]);
  await db.insert(remoteListTokens).values(
    [
      [staleServerId, 4 * HOUR],
      [freshServerId, 20 * MINUTE],
      [stoppedServerId, 4 * HOUR],
      [measuredServerId, 110 * MINUTE],
    ].map(([serverId, agoMs]) => ({
      id: randomUUID(),
      kind: 'bans',
      label: 'stale fetch test',
      tokenHash: randomUUID(),
      serverId: serverId as string,
      lastFetchedAt: new Date(NOW.getTime() - (agoMs as number)),
    })),
  );
  await db.insert(matches).values(
    Array.from({ length: 8 }, (_, index) => ({
      serverId: measuredServerId,
      startedAt: new Date(NOW.getTime() - 30 * MINUTE - index * 45 * MINUTE),
    })),
  );
  await db.insert(alertRules).values([
    {
      id: ruleIds.warning,
      name: 'stale fetch (default severity)',
      type: 'custom',
      config: { eventKind: STALE_LIST_FETCH_EVENT_KIND },
    },
    {
      id: ruleIds.critical,
      name: 'stale fetch (critical)',
      type: 'custom',
      config: { eventKind: STALE_LIST_FETCH_EVENT_KIND, severity: 'critical' },
    },
    {
      id: ruleIds.other,
      name: 'another custom rule',
      type: 'custom',
      config: { eventKind: 'bansync.failed' },
    },
    {
      id: disabledRuleId,
      name: 'stale fetch (disabled)',
      type: 'custom',
      enabled: false,
      config: { eventKind: STALE_LIST_FETCH_EVENT_KIND },
    },
  ]);
});

afterAll(async () => {
  if (!db) return;
  await db
    .delete(alertRules)
    .where(inArray(alertRules.id, [...Object.values(ruleIds), disabledRuleId]));
  await db.delete(servers).where(inArray(servers.id, serverIds));
  await db.$client.end();
});

describeIfDb('stale ban-list fetch tick (#196, S6)', () => {
  it('alerts for a running server whose fetch is overdue, once per enabled matching rule', async () => {
    const result = await runStaleListFetchTick(deps());

    expect(result.failed).toBe(0);
    const alerts = await alertsFor(staleServerId);
    expect(alerts.map((alert) => [alert.ruleId, alert.severity]).sort()).toEqual(
      [
        [ruleIds.warning, 'warning'],
        [ruleIds.critical, 'critical'],
      ].sort(),
    );
    expect(alerts[0]?.payload).toEqual({
      server_id: staleServerId,
      server_name: 'Stale fetch',
      last_fetched_at: new Date(NOW.getTime() - 4 * HOUR).toISOString(),
      age_seconds: 4 * 3600,
      window_seconds: 3 * 3600,
      window_source: 'fixed',
    });
  });

  it('measures the window from the server matches and alerts on it', async () => {
    const alerts = await alertsFor(measuredServerId);

    expect(alerts).toHaveLength(2);
    expect(alerts[0]?.payload).toMatchObject({
      age_seconds: 110 * 60,
      window_seconds: 100 * 60,
      window_source: 'matches',
    });
  });

  it('stays quiet for a fresh fetch and for a server that is not running', async () => {
    expect(await alertsFor(freshServerId)).toEqual([]);
    expect(await alertsFor(stoppedServerId)).toEqual([]);
  });

  it('does not repeat the alert on the next tick of the same stale episode', async () => {
    const result = await runStaleListFetchTick(deps());

    expect(result.alerted).toBe(0);
    expect(await alertsFor(staleServerId)).toHaveLength(2);
  });

  it('alerts again after a new fetch that went stale in turn', async () => {
    await setFetchedAt(staleServerId, new Date(NOW.getTime() - 5 * HOUR));

    await runStaleListFetchTick(deps());

    expect(await alertsFor(staleServerId)).toHaveLength(4);
  });

  it('records nothing when no enabled rule listens for the event kind', async () => {
    if (!db) throw new Error('database not configured');
    await db
      .update(alertRules)
      .set({ enabled: false })
      .where(inArray(alertRules.id, [ruleIds.warning, ruleIds.critical]));
    await setFetchedAt(staleServerId, new Date(NOW.getTime() - 6 * HOUR));

    const result = await runStaleListFetchTick(deps());

    expect(result.alerted).toBe(0);
    expect(await alertsFor(staleServerId)).toHaveLength(4);
  });
});
