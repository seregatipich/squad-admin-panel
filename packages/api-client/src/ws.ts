/**
 * Frames of the garnison-backend WebSocket `GET /api/v1/ws`
 * (`crates/panel/src/core/http/ws.rs`, dev @ cd25f66). RECONCILE with the
 * generated OpenAPI/ts-rs types when they are available. Event payload types
 * (`EventData`, `EventCtx`) live in `crates/bridge-proto/generated/protocol.ts`.
 */
import type { IsoDateTime, Uuid } from './dto.js';

/** `ws.rs:64`. */
export type WsChannel =
  | 'chat'
  | 'combat'
  | 'roster'
  | 'events'
  | 'servers'
  | 'alerts'
  | 'jobs'
  | 'player';

/** A subscription target: server channels need `server_id`, `player` needs `player_id`. */
export interface WsSubscription {
  readonly channel: WsChannel;
  readonly server_id?: Uuid | null;
  readonly player_id?: number | null;
}

/** `ws.rs:320`, client → server; unknown fields are rejected (`invalid_message`). */
export type WsClientMessage =
  | ({ type: 'subscribe'; last_event_id?: number | null } & WsSubscription)
  | ({ type: 'unsubscribe' } & WsSubscription);

/** `core/events.rs:157`: a row of `GET /events` and the body of an `event` frame. */
export interface WsEventRecord {
  readonly server_id: Uuid;
  /** Sequence number within the server (i64); sent back as `last_event_id`. */
  readonly id: number;
  readonly event_at: IsoDateTime;
  /** `SCREAMING_SNAKE_CASE`, `EventType` in protocol.ts. */
  readonly event_type: string;
  readonly match_id: Uuid | null;
  readonly payload: { readonly data: unknown; readonly ctx: unknown };
  /** Present only with `history:view_ip`. */
  readonly ip?: string;
}

export type WsErrorCode =
  | 'invalid_message'
  | 'invalid_subscription'
  | 'forbidden'
  | 'not_found'
  | 'too_many_subscriptions'
  | 'internal';

/** `ws.rs:351`, server → client. */
export type WsServerFrame =
  | { type: 'event'; event: WsEventRecord }
  | { type: 'subscribed'; channel: WsChannel; server_id: Uuid | null; player_id: number | null }
  | { type: 'unsubscribed'; channel: WsChannel; server_id: Uuid | null; player_id: number | null }
  | { type: 'resync_required'; server_id: Uuid }
  | { type: 'alert'; alert_event_id: number; alert_type: string; server_id: Uuid | null }
  | { type: 'job'; job_id: Uuid; server_id: Uuid | null }
  | { type: 'error'; code: WsErrorCode; message: string };

/** `ws.rs:53-59` close codes. */
export const WS_CLOSE = { rightsChanged: 4001, revoked: 4003, tooSlow: 4008 } as const;

const FRAME_TYPES: ReadonlySet<string> = new Set([
  'event',
  'subscribed',
  'unsubscribed',
  'resync_required',
  'alert',
  'job',
  'error',
]);

/** Envelope check at the socket boundary: a known `type`; payloads are typed by the backend. */
export function isWsServerFrame(value: unknown): value is WsServerFrame {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    typeof value.type === 'string' &&
    FRAME_TYPES.has(value.type)
  );
}
