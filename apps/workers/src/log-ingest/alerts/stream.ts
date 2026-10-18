import type { DatabaseClient } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import { parseStreamEnvelope, runStreamConsumer } from '@squad/worker-kit';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import type { AlertSinkDeps } from './sink.js';
import { type AlertRuleCache, handleAlertEvent } from './store.js';

/**
 * Consumer group of the alert reader of the event streams; separate from the
 * dedup group `handleAlertEvent` keys its per-event claim on.
 */
export const ALERT_STREAM_GROUP = 'log-ingest-alert-stream:v1';

/**
 * Event kinds worker-rcon publishes to the event streams and nothing else
 * evaluates, so a `custom` alert rule on one of them can only fire from here
 * (#27). The log-derived kinds are evaluated inline by the log tail, where
 * `admin_login_new_ip` must run before the connect IP is recorded; the kinds
 * with their own alert producers (`bansync.failed`, `externalban.matched`,
 * `alt.ban_evasion_suspected`, `reports.spam_flagged`) raise their alerts
 * directly, so evaluating them here would alert twice. Seeding transitions
 * (`server.seeding_*`) are state, not alerts, and are not evaluated either.
 */
const STREAM_ALERT_KINDS: ReadonlySet<string> = new Set([
  'rcon.connected',
  'rcon.disconnected',
  'rcon.players_polled',
  'performance.degraded',
  'squad.created',
  'squad.leader_changed',
  'squad.disbanded',
]);

export interface AlertStreamDeps {
  db: DatabaseClient;
  /** The worker's shared connection: dedup claims, rule counters and the live-bus publish. */
  redis: Redis;
  rules: Pick<AlertRuleCache, 'enabledRules'>;
  sink: AlertSinkDeps;
  log: Pick<Logger, 'warn' | 'error'>;
}

/**
 * Evaluates the alert rules against one event read from an event stream.
 * Events outside {@link STREAM_ALERT_KINDS} are skipped. A database or Redis
 * failure rejects, so the entry stays pending and is retried: the dedup key in
 * `handleAlertEvent` is only set after the alerts were stored, so the retry
 * evaluates the event again, and a delivered entry is not raised twice.
 *
 * @param deps - database, Redis, the rule cache and the delivery transports
 * @param envelope - the event read from the stream
 */
async function handleAlertStreamEntry(
  deps: AlertStreamDeps,
  envelope: EventEnvelope,
): Promise<void> {
  if (!STREAM_ALERT_KINDS.has(envelope.type)) return;
  await handleAlertEvent(deps.db, deps.redis, deps.rules, envelope, deps.sink);
}

/**
 * Runs the alert reader of the event streams until `shouldStop` returns true.
 *
 * @param deps - see {@link AlertStreamDeps}
 * @param blocking - a connection dedicated to the blocking reads
 * @param shouldStop - polled once per read
 * @param onIteration - called each time a read iteration completes; see `StreamConsumerOptions.onIteration`
 */
export function runAlertStreamConsumer(
  deps: AlertStreamDeps,
  blocking: Redis,
  shouldStop: () => boolean,
  onIteration?: () => void,
): Promise<void> {
  return runStreamConsumer({
    redis: blocking,
    log: deps.log,
    group: ALERT_STREAM_GROUP,
    consumer: `log-ingest-alerts-${process.pid}`,
    parse: (_stream, fields) => parseStreamEnvelope(fields),
    handle: (envelope) => handleAlertStreamEntry(deps, envelope),
    shouldStop,
    onIteration,
  });
}
