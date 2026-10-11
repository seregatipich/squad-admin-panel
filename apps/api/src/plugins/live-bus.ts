import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { LiveEvent } from '@squad/shared-types';
import fp from 'fastify-plugin';
import { z } from 'zod';

export type {
  IssueCommentLiveView,
  IssueLabelRef,
  IssueLiveView,
  IssuePlayerRef,
  LiveEvent,
  ReportLiveView,
} from '@squad/shared-types';

export interface LiveBus {
  publish(event: LiveEvent): void;
  subscribe(cb: (event: LiveEvent) => void): () => void;
}

declare module 'fastify' {
  interface FastifyInstance {
    liveBus: LiveBus;
  }
}

/**
 * Which sockets may receive a LiveEvent type over `/api/v1/ws/live`:
 * `server` needs only the connection's baseline `server:view`, `combat` also
 * needs combat:view. `satisfies` makes the map list every LiveEvent type and
 * nothing else, so it is also the allow-list of types accepted from Redis.
 * `canReceiveLiveEvent` (`lib/live-event-access.ts`) applies the further
 * per-type filters on top: the permission the matching REST route requires,
 * and the own-session, own-upload and per-kind alert audiences.
 */
export const LIVE_EVENT_AUDIENCE = {
  'server.status': 'server',
  'server.deleted': 'server',
  'server.restored': 'server',
  'rcon.status': 'server',
  'server.events.appended': 'server',
  'rcon.roster': 'server',
  'server.seeding': 'server',
  'bridge.connection': 'server',
  'note.created': 'server',
  'note.updated': 'server',
  'note.deleted': 'server',
  'mark_type.changed': 'server',
  'session.revoked': 'server',
  'issue.created': 'server',
  'issue.updated': 'server',
  'issue.comment.created': 'server',
  'mark.changed': 'server',
  'chat.message': 'server',
  'combat.event': 'combat',
  'combat.vehicle': 'combat',
  'vote.ended': 'server',
  'report.created': 'server',
  'report.updated': 'server',
  'appeal.created': 'server',
  'appeal.updated': 'server',
  'server.map.changed': 'server',
  'externalban.matched': 'server',
  'media.uploaded': 'server',
  'alert.triggered': 'server',
} as const satisfies Record<LiveEvent['type'], 'server' | 'combat'>;

function isLiveEventType(type: unknown): type is LiveEvent['type'] {
  return typeof type === 'string' && Object.hasOwn(LIVE_EVENT_AUDIENCE, type);
}

/**
 * Checks the envelope of a frame read from the Redis `live-bus` channel:
 * workers publish there without the API's types, so a frame is forwarded only
 * when its `type` is a known LiveEvent type, `ts` is a string and `data` an
 * object (#37). The per-type payload shape is not validated.
 */
function toLiveFrame(frame: unknown): (LiveEvent & { _origin?: string }) | null {
  if (typeof frame !== 'object' || frame === null) return null;
  const { type, ts, data } = frame as { type?: unknown; ts?: unknown; data?: unknown };
  if (!isLiveEventType(type) || typeof ts !== 'string') return null;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  return frame as LiveEvent & { _origin?: string };
}

const LIVE_BUS_CHANNEL = 'live-bus';
const RCON_STATUS_CHANNEL = 'rcon:status:changed';

/** Shape of an `rcon:status:changed` message; checked rather than cast (#1301). */
const rconStatusMessage = z.object({
  server_id: z.string().min(1),
  state: z.string().min(1),
  player_count: z.number().optional(),
});

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export default fp(async (app) => {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(1024);

  // Identifies events this instance already delivered to local subscribers
  // via `localEmit`, so the Redis round-trip echo of our own publish (this
  // instance is both publisher and subscriber of LIVE_BUS_CHANNEL) can be
  // recognized and skipped instead of delivering every local publish twice.
  // Events tagged with another instance's id (or untagged, e.g. published
  // directly by a worker) are still emitted for cross-process fan-out.
  const instanceId = randomUUID();
  // How `publish` serialises the tag below: `JSON.stringify` emits no spaces.
  const ownOriginTag = `"_origin":"${instanceId}"`;

  const localEmit = (event: LiveEvent) => emitter.emit('event', event);
  // Types already reported as dropped, so a worker publishing an unknown type
  // on every tick logs it once instead of flooding the log.
  const droppedFrameTypes = new Set<string>();

  let subscriber: ReturnType<typeof app.redis.duplicate> | null = null;
  const canDuplicate = typeof app.redis?.duplicate === 'function';
  if (canDuplicate) {
    subscriber = app.redis.duplicate();
    subscriber.on('error', (err: Error) => {
      app.log.warn({ err: err.message }, 'live-bus subscriber error');
    });
    subscriber.on('message', (channel: string, raw: string) => {
      if (channel === LIVE_BUS_CHANNEL) {
        // The echo of this instance's own publish carries its origin tag and is
        // dropped below; checking the raw text first spares parsing it.
        if (raw.includes(ownOriginTag)) return;
        const parsed = parseJson(raw);
        const frame = toLiveFrame(parsed);
        if (!frame) {
          const type = (parsed as { type?: unknown } | null | undefined)?.type;
          const key = typeof type === 'string' ? type : '<malformed>';
          if (!droppedFrameTypes.has(key)) {
            droppedFrameTypes.add(key);
            app.log.warn(
              { type: key, raw: raw.slice(0, 200) },
              'live-bus: dropping frame that is not a known LiveEvent (logged once per type)',
            );
          }
          return;
        }
        const { _origin, ...evt } = frame;
        if (_origin === instanceId) return;
        localEmit(evt as LiveEvent);
        return;
      }
      if (channel === RCON_STATUS_CHANNEL) {
        const data = rconStatusMessage.safeParse(parseJson(raw));
        if (!data.success) {
          app.log.warn({ raw: raw.slice(0, 200) }, 'live-bus: dropped malformed rcon status');
          return;
        }
        localEmit({ type: 'rcon.status', ts: new Date().toISOString(), data: data.data });
      }
    });
    try {
      await subscriber.subscribe(LIVE_BUS_CHANNEL, RCON_STATUS_CHANNEL);
    } catch (err) {
      app.log.warn(
        { err: (err as Error).message },
        'live-bus: redis subscribe failed; cross-process fan-out disabled',
      );
    }
  } else {
    app.log.warn('live-bus: redis client lacks duplicate(); running in single-process mode');
  }

  const liveBus: LiveBus = {
    publish(event) {
      localEmit(event);
      if (typeof app.redis?.publish === 'function') {
        const wire = { ...event, _origin: instanceId };
        app.redis.publish(LIVE_BUS_CHANNEL, JSON.stringify(wire)).catch((err: Error) => {
          app.log.warn({ err: err.message }, 'live-bus: redis publish failed');
        });
      }
    },
    subscribe(cb) {
      // EventEmitter delivers synchronously and stops at the first throw, so an
      // unguarded subscriber would starve the ones after it and, on a local
      // publish, fail the route that already committed its change.
      const handler = (event: LiveEvent) => {
        try {
          cb(event);
        } catch (err) {
          app.log.error(
            { err: (err as Error).message, type: event.type },
            'live-bus: subscriber threw',
          );
        }
      };
      emitter.on('event', handler);
      return () => emitter.off('event', handler);
    },
  };

  app.decorate('liveBus', liveBus);

  app.addHook('onClose', async () => {
    if (subscriber) {
      try {
        await subscriber.unsubscribe(LIVE_BUS_CHANNEL, RCON_STATUS_CHANNEL);
      } catch {
        /* noop */
      }
      try {
        await subscriber.quit();
      } catch {
        /* noop */
      }
    }
    emitter.removeAllListeners();
  });
});
