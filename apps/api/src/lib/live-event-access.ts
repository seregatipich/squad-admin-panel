import type { PermissionKey } from '@squad/shared-config';
import { LIVE_EVENT_AUDIENCE, type LiveEvent } from '../plugins/live-bus.js';
import { redactPlayerIdFields } from './ip-visibility.js';
import type { PermissionContext } from './rbac.js';

/**
 * The permission a socket needs, on top of the connection's baseline
 * `server:view`, to receive each live event type over `/api/v1/ws/live`.
 *
 * Each entry mirrors the REST route serving the same data, so a live frame never
 * shows a viewer more than a refetch would; `null` means nothing beyond
 * `server:view`. Listing every `LiveEvent` type (enforced by `satisfies`) forces
 * a decision for a new type. Types whose audience is not a permission key are
 * resolved in {@link canReceiveLiveEvent}.
 */
export const LIVE_EVENT_REQUIRED_PERMISSION = {
  // GET /api/v1/alerts
  'alert.triggered': 'trigger:view',
  'bridge.connection': null,
  // GET /api/v1/chat/messages
  'chat.message': 'events:view',
  // Gated by the `combat:view` role flag instead (LIVE_EVENT_AUDIENCE).
  'combat.event': null,
  'combat.vehicle': null,
  // GET /api/v1/external-bans, GET /api/v1/players/:playerId/external-bans
  'externalban.matched': 'ban_source:view',
  // GET /api/v1/players/:playerId/marks, GET /api/v1/marks/active-summary
  'mark.changed': 'player:view',
  // GET /api/v1/mark-types (routes/marks.ts)
  'mark_type.changed': 'player:view',
  // Delivered only to the admin who minted the upload link.
  'media.uploaded': null,
  // GET /api/v1/players/:playerId/notes
  'note.created': 'player:view',
  'note.deleted': 'player:view',
  'note.updated': 'player:view',
  'rcon.roster': null,
  'rcon.status': null,
  // GET /api/v1/reports, GET /api/v1/reports/:id
  'report.created': 'player:view',
  'report.updated': 'player:view',
  'server.deleted': null,
  // Carries only the server id and event kinds, no row data: open lists
  // refetch through their own permission-checked routes.
  'server.events.appended': null,
  'server.map.changed': null,
  'server.restored': null,
  'server.seeding': null,
  'server.status': null,
  // Delivered only to the sockets of the revoked session's player.
  'session.revoked': null,
} as const satisfies Record<LiveEvent['type'], PermissionKey | null>;

/** The connection a live frame is about to be sent to. */
export interface LiveViewer {
  /** The connection's player, or `null` when the upgrade carried no user. */
  playerId: string | null;
  /**
   * The connection's current permissions (narrowed to an API token's scopes),
   * refreshed on every revalidation; `null` grants nothing beyond the
   * ungated types.
   */
  permissions: Pick<PermissionContext, 'permissions' | 'combatView'> | null;
}

function hasPermission(viewer: LiveViewer, key: PermissionKey): boolean {
  return viewer.permissions?.permissions.has(key) ?? false;
}

function isCombatType(type: string): boolean {
  // log-ingest also publishes `combat.*` frames outside the modelled union.
  return (
    (LIVE_EVENT_AUDIENCE as Record<string, string | undefined>)[type] === 'combat' ||
    type.startsWith('combat.')
  );
}

/**
 * Whether a live frame may be sent to a connection, judged from the frame and
 * the connection's current permissions alone. Delivery mode (broadcast vs
 * opt-in subscription) is a separate question the route answers afterwards.
 *
 * - `session.revoked` and `media.uploaded` reach only the player they name;
 * - every `combat.*` frame needs `combat:view`;
 * - every other modelled type needs its {@link LIVE_EVENT_REQUIRED_PERMISSION}
 *   entry, when it has one.
 *
 * A type outside the modelled union (an in-process worker publish) is not gated here.
 *
 * @param event - The frame about to be sent (live or replayed).
 * @param viewer - The receiving connection.
 * @returns `true` when the connection may receive the frame.
 */
export function canReceiveLiveEvent(event: LiveEvent, viewer: LiveViewer): boolean {
  if (event.type === 'session.revoked' || event.type === 'media.uploaded') {
    return event.data.player_id !== null && event.data.player_id === viewer.playerId;
  }
  if (isCombatType(event.type)) return viewer.permissions?.combatView ?? false;
  if (!Object.hasOwn(LIVE_EVENT_REQUIRED_PERMISSION, event.type)) return true;
  const required: PermissionKey | null = LIVE_EVENT_REQUIRED_PERMISSION[event.type];
  return required === null || hasPermission(viewer, required);
}

/**
 * The frame as this connection may see it, applied after
 * {@link canReceiveLiveEvent} to live and replayed frames alike. A `chat.message`
 * carries the speaker's `steam_id64`/`eos_id` (`player:view` data): a socket
 * holding `events:view` without `player:view` gets them nulled, matching
 * `GET /api/v1/chat/messages`. Other types are returned unchanged.
 *
 * @param event - A frame the connection may receive.
 * @param viewer - The receiving connection.
 * @returns `event` itself when nothing is withheld, else a redacted copy; the
 *   buffered original shared with other sockets is never mutated.
 */
export function redactLiveEventForViewer(event: LiveEvent, viewer: LiveViewer): LiveEvent {
  if (event.type !== 'chat.message') return event;
  const data = redactPlayerIdFields(event.data, hasPermission(viewer, 'player:view'));
  return data === event.data ? event : { ...event, data };
}
