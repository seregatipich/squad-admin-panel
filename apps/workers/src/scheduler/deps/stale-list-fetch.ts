import { type DatabaseClient, loadBanListFetchStaleness } from '@squad/db';
import { alertEvents, alertRules, remoteListTokens, servers } from '@squad/db/schema';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import {
  STALE_LIST_FETCH_EVENT_KIND,
  type StaleListFetchServer,
  type StaleListFetchTickDeps,
} from '../stale-list-fetch-tick.js';

// Issue #196, S6 — stale ban-list fetch alert.

/** The slice of a `custom` alert rule's free-form config this module reads. */
const customAlertRuleConfig = z.object({
  eventKind: z.string().optional().catch(undefined),
  severity: z.enum(['info', 'warning', 'critical']).optional().catch(undefined),
});

/**
 * Running servers with an active bound ban token the game has fetched at least once, filtered to
 * those `loadBanListFetchStaleness` flags as stale (a missed fetch of the latest match start and a
 * ban that lives only in the list). The query only narrows the candidates; the verdict stays in
 * `@squad/db`, shared with the API.
 */
async function loadStaleServers(db: DatabaseClient, now: Date): Promise<StaleListFetchServer[]> {
  const candidates = await db
    .selectDistinct({ id: servers.id, displayName: servers.displayName })
    .from(servers)
    .innerJoin(remoteListTokens, eq(remoteListTokens.serverId, servers.id))
    .where(
      and(
        isNull(servers.deletedAt),
        eq(servers.status, 'running'),
        eq(remoteListTokens.kind, 'bans'),
        isNull(remoteListTokens.revokedAt),
        isNotNull(remoteListTokens.lastFetchedAt),
      ),
    );

  const stale: StaleListFetchServer[] = [];
  for (const candidate of candidates) {
    const verdict = await loadBanListFetchStaleness(db, candidate.id, now);
    if (!verdict?.stale || verdict.latestMatchStartedAt === null) continue;
    stale.push({
      serverId: candidate.id,
      serverName: candidate.displayName,
      lastFetchedAt: verdict.lastFetchedAt,
      ageMs: verdict.ageMs,
      latestMatchStartedAt: verdict.latestMatchStartedAt,
      listOnlyBans: verdict.listOnlyBans,
    });
  }
  return stale;
}

/**
 * Inserts one `alert_events` row per enabled `custom` rule whose `eventKind` is
 * {@link STALE_LIST_FETCH_EVENT_KIND}, unless that rule already has a row for the same server and
 * the same `last_fetched_at`: the stale episode is identified by the fetch it started from, so the
 * 30 s ticks do not repeat the alert, and a fetch followed by a new stale stretch alerts again.
 * Like `bansync.failed`, the alert is recorded in `alert_events` only; no live-bus frame is sent.
 */
async function raiseStaleFetchAlert(
  db: DatabaseClient,
  server: StaleListFetchServer,
): Promise<number> {
  const rules = await db
    .select({ id: alertRules.id, config: alertRules.config })
    .from(alertRules)
    .where(and(eq(alertRules.type, 'custom'), eq(alertRules.enabled, true)));

  const lastFetchedAt = server.lastFetchedAt.toISOString();
  let raised = 0;
  for (const rule of rules) {
    const config = customAlertRuleConfig.safeParse(rule.config);
    if (!config.success || config.data.eventKind !== STALE_LIST_FETCH_EVENT_KIND) continue;

    const [existing] = await db
      .select({ id: alertEvents.id })
      .from(alertEvents)
      .where(
        and(
          eq(alertEvents.ruleId, rule.id),
          sql`${alertEvents.payload} ->> 'server_id' = ${server.serverId}`,
          sql`${alertEvents.payload} ->> 'last_fetched_at' = ${lastFetchedAt}`,
        ),
      )
      .limit(1);
    if (existing) continue;

    await db.insert(alertEvents).values({
      id: uuidv7(),
      ruleId: rule.id,
      severity: config.data.severity ?? 'warning',
      payload: {
        server_id: server.serverId,
        server_name: server.serverName,
        last_fetched_at: lastFetchedAt,
        age_seconds: Math.floor(server.ageMs / 1000),
        latest_match_started_at: server.latestMatchStartedAt.toISOString(),
        list_only_bans: server.listOnlyBans,
      },
    });
    raised++;
  }
  return raised;
}

export function createStaleListFetchDeps(
  db: DatabaseClient,
): Omit<StaleListFetchTickDeps, 'now' | 'diag'> {
  return {
    loadStaleServers: (now) => loadStaleServers(db, now),
    raiseAlert: (server) => raiseStaleFetchAlert(db, server),
  };
}
