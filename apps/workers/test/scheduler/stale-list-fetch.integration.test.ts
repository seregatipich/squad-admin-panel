import { randomUUID } from 'node:crypto';
import {
  alertEvents,
  alertRules,
  createDatabaseClient,
  matches,
  moderationActions,
  players,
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
const noListBansServerId = randomUUID();
const stoppedExternalServerId = randomUUID();
const noMatchDataServerId = randomUUID();
const ruleIds = { warning: randomUUID(), critical: randomUUID(), other: randomUUID() };
const disabledRuleId = randomUUID();
const serverIds = [
  staleServerId,
  freshServerId,
  stoppedServerId,
  noListBansServerId,
  stoppedExternalServerId,
  noMatchDataServerId,
];
const playerIds: string[] = [];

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

/** Gives the server one permanent ban that is delivered only through the published list. */
async function banThroughList(serverId: string, enforcedVia: 'remote_list' | 'bans_cfg') {
  if (!db) throw new Error('database not configured');
  const [player] = await db
    .insert(players)
    .values({
      steamId64: BigInt(Date.now()) * 1000n + BigInt(playerIds.length),
      canonicalName: 'Banned',
      canonicalNameNormalized: 'banned',
    })
    .returning({ id: players.id });
  const playerId = (player as { id: string }).id;
  playerIds.push(playerId);
  await db.insert(moderationActions).values({
    playerId,
    serverId,
    actionType: 'ban',
    authorSystemLabel: 'stale fetch test',
    context: { enforced_via: enforcedVia },
    createdAt: new Date(NOW.getTime() - 10 * HOUR),
  });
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
      id: noListBansServerId,
      displayName: 'No list bans',
      slug: `no-list-bans-${noListBansServerId}`,
      status: 'running',
    },
    {
      id: stoppedExternalServerId,
      displayName: 'Stopped external',
      slug: `stopped-external-${stoppedExternalServerId}`,
      status: 'running',
      runtime: 'external',
    },
    {
      id: noMatchDataServerId,
      displayName: 'No match data',
      slug: `no-match-data-${noMatchDataServerId}`,
      status: 'running',
      runtime: 'external',
    },
  ]);
  await db.insert(remoteListTokens).values(
    [
      [staleServerId, 55 * MINUTE],
      [freshServerId, 9 * MINUTE],
      [stoppedServerId, 55 * MINUTE],
      [noListBansServerId, 55 * MINUTE],
      [stoppedExternalServerId, 6 * HOUR],
      [noMatchDataServerId, 6 * HOUR],
    ].map(([serverId, agoMs]) => ({
      id: randomUUID(),
      kind: 'bans',
      label: 'stale fetch test',
      tokenHash: randomUUID(),
      serverId: serverId as string,
      lastFetchedAt: new Date(NOW.getTime() - (agoMs as number)),
    })),
  );
  // `agoMs` lists the rounds newest first. The database allows one open round per server
  // (`matches_one_open_per_server_key`), so every round but the newest ends where the next begins.
  const startsAgo = (serverId: string, ...agoMs: number[]) =>
    agoMs.map((ago, index) => {
      const startedAt = new Date(NOW.getTime() - ago);
      const successorAgo = agoMs[index - 1];
      if (successorAgo === undefined) return { serverId, startedAt };
      return { serverId, startedAt, endedAt: new Date(NOW.getTime() - successorAgo) };
    });
  await db
    .insert(matches)
    .values([
      ...startsAgo(staleServerId, 10 * MINUTE, 55 * MINUTE),
      ...startsAgo(freshServerId, 10 * MINUTE, 55 * MINUTE),
      ...startsAgo(stoppedServerId, 10 * MINUTE, 55 * MINUTE),
      ...startsAgo(noListBansServerId, 10 * MINUTE, 55 * MINUTE),
      ...startsAgo(stoppedExternalServerId, 5 * HOUR, 6 * HOUR),
    ]);
  for (const serverId of [
    staleServerId,
    freshServerId,
    stoppedServerId,
    stoppedExternalServerId,
    noMatchDataServerId,
  ]) {
    await banThroughList(serverId, 'remote_list');
  }
  await banThroughList(noListBansServerId, 'bans_cfg');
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
  await db.delete(players).where(inArray(players.id, playerIds));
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
      last_fetched_at: new Date(NOW.getTime() - 55 * MINUTE).toISOString(),
      age_seconds: 55 * 60,
      latest_match_started_at: new Date(NOW.getTime() - 10 * MINUTE).toISOString(),
      list_only_bans: 1,
    });
  });

  it('stays quiet for a fetched match start and for a server that is not running', async () => {
    expect(await alertsFor(freshServerId)).toEqual([]);
    expect(await alertsFor(stoppedServerId)).toEqual([]);
  });

  it('stays quiet when no ban lives only in the published list', async () => {
    expect(await alertsFor(noListBansServerId)).toEqual([]);
  });

  it('stays quiet for a stopped external server that the panel still shows as running', async () => {
    expect(await alertsFor(stoppedExternalServerId)).toEqual([]);
  });

  it('stays quiet for a server the panel cannot assess (no match data): not assessable is no alert', async () => {
    expect(await alertsFor(noMatchDataServerId)).toEqual([]);
  });

  it('does not repeat the alert on the next tick of the same stale episode', async () => {
    const result = await runStaleListFetchTick(deps());

    expect(result.alerted).toBe(0);
    expect(await alertsFor(staleServerId)).toHaveLength(2);
  });

  it('alerts again after a new fetch that went stale in turn', async () => {
    await setFetchedAt(staleServerId, new Date(NOW.getTime() - 70 * MINUTE));

    await runStaleListFetchTick(deps());

    expect(await alertsFor(staleServerId)).toHaveLength(4);
  });

  it('records nothing when no enabled rule listens for the event kind', async () => {
    if (!db) throw new Error('database not configured');
    await db
      .update(alertRules)
      .set({ enabled: false })
      .where(inArray(alertRules.id, [ruleIds.warning, ruleIds.critical]));
    await setFetchedAt(staleServerId, new Date(NOW.getTime() - 80 * MINUTE));

    const result = await runStaleListFetchTick(deps());

    expect(result.alerted).toBe(0);
    expect(await alertsFor(staleServerId)).toHaveLength(4);
  });
});
