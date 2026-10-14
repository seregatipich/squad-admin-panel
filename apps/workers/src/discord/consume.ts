import { DEDUP_KEY, DEDUP_TTL_SECONDS, type EventEnvelope } from '@squad/shared-types';
import {
  parseStreamEnvelope,
  runStreamConsumer,
  type StreamConsumerOptions,
  type StreamEntryOutcome,
} from '@squad/worker-kit';
import type Redis from 'ioredis';
import type { Logger } from 'pino';

import { mapEventToDiscordType } from './mapping.js';

import {
  type DeliveryResult,
  deliverEnvelope,
  type SenderDeps,
  type WebhookDeliveryLedger,
} from './sender.js';

/** Consumer group name every worker-discord process shares when reading event streams. */
export const NOTIFY_CONSUMER_GROUP = 'discord-notify:v1';

/**
 * How many times an entry whose delivery failed for at least one webhook is
 * retried before it is acknowledged anyway. Each retry happens when the
 * reclaim sweep picks the entry up again (after `reclaimMinIdleMs`), so the
 * default 30 s idle window rides out roughly five minutes of Discord or DNS
 * outage without holding a poisoned entry forever.
 */
export const MAX_DELIVERY_ATTEMPTS = 10;

/** Redis counter of failed delivery attempts for one event in one consumer group. */
function deliveryAttemptsKey(group: string, eventId: string): string {
  return `discord:notify:attempts:${group}:${eventId}`;
}

/**
 * Per-webhook delivery marks for one event, stored next to the per-event
 * dedup key (`dedup:<group>:<event_id>:<webhook_id>`) with the same TTL. A
 * retried entry skips every webhook that already received the embed, so a
 * failure on one webhook never re-posts the message to the others.
 */
function redisDeliveryLedger(redis: Redis, group: string, eventId: string): WebhookDeliveryLedger {
  const keyFor = (webhookId: string) => DEDUP_KEY(group, `${eventId}:${webhookId}`);
  return {
    isDelivered: async (webhookId) => (await redis.get(keyFor(webhookId))) !== null,
    markDelivered: async (webhookId) => {
      await redis.set(keyFor(webhookId), '1', 'EX', DEDUP_TTL_SECONDS, 'NX');
    },
  };
}

interface NotifyDeps extends SenderDeps {
  redis: Redis;
  log: Logger;
}

/**
 * Delivers one event to the subscribed webhooks: crash-safe, at-least-once.
 *
 * The consumer sets the per-event dedup key only after this resolves, and acks only after that
 * SET, so a kill at any point before the XACK leaves the entry pending and it is redelivered
 * (at worst re-sending an embed that was in flight). An event whose dedup key exists was
 * delivered by an earlier, acknowledged delivery and never reaches this function.
 *
 * A delivery that failed for any webhook (network error, 5xx, exhausted 429 retries) is *not*
 * finished: it resolves to `'retry'`, the entry stays pending and the reclaim sweep retries it,
 * skipping webhooks already marked in the per-webhook ledger. After `MAX_DELIVERY_ATTEMPTS`
 * failed attempts the entry is acknowledged with an error log so one permanently broken webhook
 * cannot pin it in the pending list forever.
 */
async function deliverEntry(
  deps: NotifyDeps,
  group: string,
  stream: string,
  id: string,
  envelope: EventEnvelope,
  onDelivery?: (result: DeliveryResult) => void,
): Promise<StreamEntryOutcome> {
  const { redis, log } = deps;
  if (!mapEventToDiscordType(envelope.type)) return;

  const result = await deliverEnvelope(
    deps,
    envelope,
    redisDeliveryLedger(redis, group, envelope.event_id),
  );
  onDelivery?.(result);
  const attemptsKey = deliveryAttemptsKey(group, envelope.event_id);
  if (result.failed > 0) {
    const attempts = await redis.incr(attemptsKey);
    await redis.expire(attemptsKey, DEDUP_TTL_SECONDS);
    const detail = { stream, id, eventId: envelope.event_id, failed: result.failed, attempts };
    if (attempts < MAX_DELIVERY_ATTEMPTS) {
      log.warn(detail, 'discord delivery failed; entry left pending for a retry');
      return 'retry';
    }
    log.error(detail, 'discord delivery still failing after every retry; acknowledging the entry');
  }
  await redis.del(attemptsKey);
}

export interface RunNotifyLoopOpts
  extends NotifyDeps,
    Pick<
      StreamConsumerOptions<EventEnvelope>,
      | 'shouldStop'
      | 'onIteration'
      | 'discoverStreams'
      | 'now'
      | 'blockMs'
      | 'batchSize'
      | 'reclaimMinIdleMs'
      | 'reclaimBatchSize'
      | 'reclaimIntervalMs'
      | 'streamRefreshMs'
    > {
  group?: string;
  consumer?: string;
  /** Invoked with the per-envelope delivery counters, e.g. for heartbeat status. */
  onDelivery?: (result: DeliveryResult) => void;
}

/**
 * The discord-notify worker's event-stream consumer: reads envelopes from the event streams
 * (`runStreamConsumer` in `@squad/worker-kit`) and delivers each to the subscribed Discord
 * webhooks via {@link deliverEnvelope}. An entry whose delivery throws (e.g. the DB connection
 * dropping) stays unacked for the reclaim sweep, which dead-letters it after
 * {@link MAX_DELIVERY_ATTEMPTS} deliveries.
 */
export function runNotifyLoop(opts: RunNotifyLoopOpts): Promise<void> {
  const {
    group = NOTIFY_CONSUMER_GROUP,
    consumer = `discord-notify-${process.pid}`,
    onDelivery,
  } = opts;
  return runStreamConsumer({
    ...opts,
    group,
    consumer,
    maxDeliveries: MAX_DELIVERY_ATTEMPTS,
    parse: (_stream, fields) => parseStreamEnvelope(fields),
    dedupKey: (envelope) => (mapEventToDiscordType(envelope.type) ? envelope.event_id : null),
    handle: (envelope, stream, id) => deliverEntry(opts, group, stream, id, envelope, onDelivery),
  });
}
