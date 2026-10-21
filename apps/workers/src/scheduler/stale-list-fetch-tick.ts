import type { Diag } from '@squad/diag';

/** `config.eventKind` of the `custom` alert rule that receives the stale-fetch alert. */
export const STALE_LIST_FETCH_EVENT_KIND = 'remotelist.stale_fetch';

/**
 * A running server whose game missed the ban-list fetch of its latest match start while bans live
 * only in the published list.
 */
export interface StaleListFetchServer {
  serverId: string;
  serverName: string;
  /** The newest fetch of a ban token bound to the server; identifies the stale episode. */
  lastFetchedAt: Date;
  ageMs: number;
  /** The match start whose fetch is missing. */
  latestMatchStartedAt: Date;
  /** In-force panel bans of the server that live only in the published list. */
  listOnlyBans: number;
}

export interface StaleListFetchTickDeps {
  now?: Date | undefined;
  /** Servers the staleness check applies to and flags as stale at `now`. */
  loadStaleServers(now: Date): Promise<StaleListFetchServer[]>;
  /**
   * Records the alert for one stale server in `alert_events`, once per enabled
   * {@link STALE_LIST_FETCH_EVENT_KIND} rule and once per stale episode (a server's alert is not
   * repeated until a newer fetch has happened and gone stale again). Resolves with the number of
   * alert rows written.
   */
  raiseAlert(server: StaleListFetchServer): Promise<number>;
  diag: Pick<Diag, 'emit'>;
}

export interface StaleListFetchTickResult {
  stale: number;
  alerted: number;
  failed: number;
}

/**
 * Warns when a server's game missed the fetch of the ban list the panel publishes at a match start
 * (issue #196, S6): a start whose fetch fails makes the game load no bans, so every ban that lives
 * only in the list is lifted for that match. A server with no such ban is not reported. The pass changes nothing about how bans are delivered; it
 * only writes the alert, and only when an operator created a `custom` alert rule with
 * `eventKind = 'remotelist.stale_fetch'` (`alert_events.rule_id` is a required reference).
 *
 * A server whose alert fails is counted and retried on the next tick; a failure to load the
 * stale servers is fatal for the tick and rethrown, like the other scheduler ticks.
 */
export async function runStaleListFetchTick(
  deps: StaleListFetchTickDeps,
): Promise<StaleListFetchTickResult> {
  const now = deps.now ?? new Date();
  let alerted = 0;
  let failed = 0;

  try {
    const staleServers = await deps.loadStaleServers(now);
    for (const server of staleServers) {
      try {
        alerted += await deps.raiseAlert(server);
      } catch (error) {
        failed++;
        await deps.diag.emit({
          component: 'worker-scheduler',
          kind: 'stale_list_fetch.alert_failed',
          severity: 'error',
          message: `stale ban-list fetch alert for server ${server.serverId} failed: ${String(error)}`,
          payload: { server_id: server.serverId, err: String(error) },
        });
      }
    }

    if (alerted > 0) {
      await deps.diag.emit({
        component: 'worker-scheduler',
        kind: 'stale_list_fetch.run_ok',
        severity: 'warn',
        message: `${alerted} stale ban-list fetch alert${alerted === 1 ? '' : 's'} raised`,
        payload: { stale: staleServers.length, alerted, failed },
      });
    }
    return { stale: staleServers.length, alerted, failed };
  } catch (error) {
    await deps.diag.emit({
      component: 'worker-scheduler',
      kind: 'stale_list_fetch.run_failed',
      severity: 'error',
      message: `stale ban-list fetch tick failed: ${String(error)}`,
      payload: { err: String(error) },
    });
    throw error;
  }
}
