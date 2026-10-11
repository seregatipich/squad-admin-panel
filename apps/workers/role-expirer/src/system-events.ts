import type Redis from 'ioredis';

/** Redis pub/sub channel the API's live-bus subscribes to for real-time fan-out. */
export const LIVE_BUS_CHANNEL = 'live-bus';

/** Fields of an `audit_log` row written by this worker as the `role-expirer` system actor. */
export interface SystemAuditEntry {
  actor: { kind: 'system'; label: 'role-expirer' };
  actorIp: null;
  actionType: string;
  targetType: 'player';
  targetId: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  context: Record<string, unknown>;
  statusCode: 200;
}

/** Publishes an `alert.triggered` live-bus frame carrying `payload`. */
export async function publishAlertFrame(
  redis: Pick<Redis, 'publish'>,
  payload: unknown,
): Promise<void> {
  await redis.publish(
    LIVE_BUS_CHANNEL,
    JSON.stringify({ type: 'alert.triggered', ts: new Date().toISOString(), data: payload }),
  );
}
