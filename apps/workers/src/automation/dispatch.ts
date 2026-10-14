import type { EventEnvelope } from '@squad/shared-types';
import {
  parseStreamEnvelope,
  runStreamConsumer,
  type StreamConsumerOptions,
} from '@squad/worker-kit';

/** Consumer group every automation-worker process shares when reading event streams. */
export const DISPATCH_CONSUMER_GROUP = 'automation-dispatch:v1';

export interface RunDispatchLoopOpts
  extends Pick<
    StreamConsumerOptions<EventEnvelope>,
    | 'redis'
    | 'log'
    | 'shouldStop'
    | 'onIteration'
    | 'discoverStreams'
    | 'now'
    | 'blockMs'
    | 'batchSize'
    | 'reclaimMinIdleMs'
    | 'reclaimBatchSize'
    | 'reclaimIntervalMs'
    | 'maxDeliveries'
    | 'streamRefreshMs'
  > {
  group?: string;
  consumer?: string;
  /**
   * Runs inside the dedup-guarded block, so a completed run is not repeated for the same event.
   * AUTO-1 (#72) wires the automation rule engine here. A rejection leaves the entry unacked and
   * without a dedup key, so the reclaim sweep retries it (at-least-once).
   */
  onEnvelope: (envelope: EventEnvelope) => Promise<void>;
}

/**
 * The automation worker's event-stream consumer: every envelope of the shared event streams goes
 * to `onEnvelope` (the rule engine) at least once, and at most once per `event_id` and group
 * (#841). See `runStreamConsumer` in `@squad/worker-kit` for the loop.
 */
export function runDispatchLoop(opts: RunDispatchLoopOpts): Promise<void> {
  const { onEnvelope, group = DISPATCH_CONSUMER_GROUP, consumer, ...loop } = opts;
  return runStreamConsumer({
    ...loop,
    group,
    consumer: consumer ?? `automation-dispatch-${process.pid}`,
    parse: (_stream, fields) => parseStreamEnvelope(fields),
    dedupKey: (envelope) => envelope.event_id,
    handle: onEnvelope,
  });
}
