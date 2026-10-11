import { z } from 'zod';
import { httpUrlSchema } from './url.js';

/** Squad join links use `steam://connect/...`, so http(s)-only is too strict. */
const joinLinkSchema = httpUrlSchema(512, ['http:', 'https:', 'steam:']);

export const EVENT_TYPES = [
  'server.ready',
  'server.starting',
  'server.running',
  'server.stopping',
  'server.stopped',
  'server.crashed',
  'server.restarted',
  'server.updated',
  'server.installed',
  'server.install.started',
  'server.install.progress',
  'server.install.failed',
  'server.install.completed',

  'player.connected',
  'player.disconnected',
  'player.name_changed',
  'player_report',

  'moderation.ban',
  'moderation.kick',
  'moderation.warn',
  'moderation.unban',

  'match.started',
  'match.ended',

  'rcon.connected',
  'rcon.admin_command',
  'rcon.disconnected',
  'rcon.players_polled',

  'bridge.connected',
  'bridge.disconnected',

  'performance.degraded',

  'banname.matched',
  'banip.matched',
  'externalban.matched',
  'alt.ban_evasion_suspected',
  'seed.call_sent',
  'bansync.completed',
  'bansync.failed',
  'server.seeding_started',
  'server.seeding_ended',

  'squad.created',
  'squad.leader_changed',
  'squad.disbanded',
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

/**
 * Who caused an event. `player` marks events about an in-game player that no
 * panel user triggered (squad history); `id` is then the player's EOS id.
 */
const actorKind = z.enum(['user', 'system', 'external', 'player']);

export const eventEnvelope = z.strictObject({
  event_id: z.guid(),
  version: z.number().int().positive(),
  type: z.enum(EVENT_TYPES),
  server_id: z.guid().nullable(),
  ts: z.iso.datetime(),
  actor: z
    .object({
      kind: actorKind,
      id: z.string().nullable(),
    })
    .nullable(),
  correlation_id: z.guid().nullable(),
  payload: z.unknown().optional(),
});

export type EventEnvelope = z.infer<typeof eventEnvelope>;

export const playerConnectedPayload = z.strictObject({
  steam_id64: z.string().regex(/^\d{17}$/),
  eos_id: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .nullable(),
  name: z.string().min(1).max(128),
  ip: z.string().nullable(),
});
export type PlayerConnectedPayload = z.infer<typeof playerConnectedPayload>;

export const playerDisconnectedPayload = z.strictObject({
  steam_id64: z.string().regex(/^\d{17}$/),
  eos_id: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .nullable(),
  reason: z.string().nullable(),
});
export type PlayerDisconnectedPayload = z.infer<typeof playerDisconnectedPayload>;

/** Payload emitted when an in-game or panel report is recorded. */
export const playerReportPayload = z.strictObject({
  report_id: z.guid(),
  reporter_player_id: z.guid().nullable(),
  reporter_name: z.string().min(1),
  target_player_id: z.guid().nullable(),
  target_raw: z.string().min(1),
  body: z.string().min(1),
  channel: z.string().min(1),
  source: z.enum(['ingame', 'ui']),
});
export type PlayerReportPayload = z.infer<typeof playerReportPayload>;

/** Payload shared by moderation ban/kick/warn/unban event envelopes. */
export const moderationActionPayload = z.strictObject({
  moderation_action_id: z.guid(),
  action_type: z.enum(['ban', 'kick', 'warn', 'unban']),
  player_id: z.guid(),
  steam_id64: z
    .string()
    .regex(/^\d{17}$/)
    .nullable(),
  eos_id: z.string().min(1).nullable(),
  name: z.string().min(1),
  reason: z.string().nullable(),
  duration: z.string().nullable(),
  actor_name: z.string().min(1),
  report_id: z.guid().nullable(),
});
export type ModerationActionPayload = z.infer<typeof moderationActionPayload>;

export const bannameMatchedPayload = z.strictObject({
  player_id: z.guid().nullable(),
  rule_id: z.guid(),
  nickname: z.string().min(1).max(128),
  action: z.enum(['kick', 'alert']),
  escalated: z.boolean(),
});
export type BannameMatchedPayload = z.infer<typeof bannameMatchedPayload>;

export const banipMatchedPayload = z.strictObject({
  player_id: z.guid().nullable(),
  rule_id: z.guid(),
  ip: z.string().min(1).max(64),
  kick_enqueued: z.boolean(),
});
export type BanipMatchedPayload = z.infer<typeof banipMatchedPayload>;

export const externalBanMatchedPayload = z.strictObject({
  player_id: z.guid().nullable(),
  source_id: z.guid(),
  external_ban_id: z.guid(),
  steam_id64: z.string().regex(/^\d{17}$/),
  eos_id: z
    .string()
    .regex(/^[a-f0-9]{32}$/)
    .nullable(),
  name: z.string().min(1).max(128),
  source_name: z.string().min(1).max(128),
  reason: z.string().max(1024).nullable(),
  action: z.enum(['none', 'alert', 'kick']),
});
export type ExternalBanMatchedPayload = z.infer<typeof externalBanMatchedPayload>;

/** Payload emitted when a confirmed alt of an actively banned player connects. */
export const altBanEvasionSuspectedPayload = z.strictObject({
  target_player_id: z.guid(),
  confirmed_alt_ids: z.array(z.guid()).min(1),
  candidate_ids: z.array(z.guid()),
  trigger: z.literal('player_connected'),
  server_id: z.guid().nullable(),
  connection_event_id: z.guid(),
});
export type AltBanEvasionSuspectedPayload = z.infer<typeof altBanEvasionSuspectedPayload>;

export const seedCallSentPayload = z.strictObject({
  server_name: z.string().min(1).max(128),
  join_link: joinLinkSchema,
  seed_layer: z.string().max(128).nullable(),
  scheduled_for: z.iso.datetime().nullable(),
  source: z.enum(['manual', 'schedule']),
  message: z.string().max(512),
});
export type SeedCallSentPayload = z.infer<typeof seedCallSentPayload>;

/**
 * `rcon.players_polled`: one successful RCON poll of a server. Producers now
 * send only `player_count`: the full roster (~16-20 KB per event at 80
 * players, every 30 s) made the 10000-entry `events:server:<id>` stream hold
 * ~170 MB, and the only consumer that reads the payload (automation) needs
 * the count. `players` is the earlier shape, still present in stream entries
 * written before that change, so it stays accepted; one of the two is required.
 */
export const rconPlayersPolledPayload = z
  .strictObject({
    player_count: z.number().int().nonnegative().optional(),
    players: z
      .array(
        z.strictObject({
          steam_id64: z.string().regex(/^\d{17}$/),
          eos_id: z
            .string()
            .regex(/^[a-f0-9]{32}$/)
            .nullable(),
          name: z.string().min(1).max(128),
          team_id: z.number().int().nullable(),
          squad_id: z.number().int().nullable(),
          is_leader: z.boolean().optional(),
          role: z.string().optional(),
        }),
      )
      .optional(),
    polled_at: z.iso.datetime(),
    latency_ms: z.number().int().nonnegative(),
  })
  .refine((payload) => payload.player_count !== undefined || payload.players !== undefined, {
    message: 'player_count or players is required',
  });
export type RconPlayersPolledPayload = z.infer<typeof rconPlayersPolledPayload>;

export const matchStateChangedPayload = z.strictObject({
  from_state: z.string(),
  to_state: z.string(),
  layer: z.string().nullable(),
  game_mode: z.string().nullable(),
});
export type MatchStateChangedPayload = z.infer<typeof matchStateChangedPayload>;

export const serverLifecyclePayload = z.strictObject({
  pid: z.number().int().positive().nullable(),
  reason: z.string().nullable(),
  exit_code: z.number().int().nullable(),
});
export type ServerLifecyclePayload = z.infer<typeof serverLifecyclePayload>;

/**
 * Payload for `server.seeding_started` / `server.seeding_ended` transitions
 * emitted by worker-rcon's per-server seeding state machine (SEED-1, #140).
 * See `apps/workers/rcon/src/seeding.ts` for the state machine itself.
 */
export const seedingTransitionPayload = z.strictObject({
  player_count: z.number().int().nonnegative(),
  layer: z.string().nullable(),
  live_at: z.number().int().positive(),
  hysteresis: z.number().int().nonnegative(),
  progress_pct: z.number().int().min(0).max(100),
  server_name: z.string().min(1).max(128).optional(),
  join_link: joinLinkSchema.optional(),
});
export type SeedingTransitionPayload = z.infer<typeof seedingTransitionPayload>;

/** A player as squad history names them: EOS id always, SteamID64 when linked. */
export const squadPlayerRef = z.strictObject({
  eos_id: z.string().regex(/^[a-f0-9]{32}$/),
  steam_id64: z
    .string()
    .regex(/^\d{17}$/)
    .nullable(),
  name: z.string(),
});
export type SquadPlayerRef = z.infer<typeof squadPlayerRef>;

/**
 * Why a squad's leader changed, judged by where the previous leader is in the
 * same roster refresh: still in the squad (`passed`), online elsewhere
 * (`left_squad`), or gone from `ListPlayers` (`disconnected`).
 */
export const squadLeaderChangeReason = z.enum(['passed', 'left_squad', 'disconnected']);
export type SquadLeaderChangeReason = z.infer<typeof squadLeaderChangeReason>;

/**
 * Identity shared by every `squad.*` payload. Within a match a squad is
 * `(team_id, squad_id, creator.eos_id)`: Squad reuses squad numbers.
 */
const squadBase = {
  team_id: z.number().int(),
  team_name: z.string(),
  squad_id: z.number().int(),
  squad_name: z.string(),
  creator: squadPlayerRef,
};

/** `squad.created` — emitted by worker-rcon (`apps/workers/rcon/src/squad-tracker.ts`). */
export const squadCreatedPayload = z.strictObject(squadBase);
export type SquadCreatedPayload = z.infer<typeof squadCreatedPayload>;

/** `squad.leader_changed` — leadership moved from `from` to `to`. */
export const squadLeaderChangedPayload = z.strictObject({
  ...squadBase,
  from: squadPlayerRef,
  to: squadPlayerRef,
  reason: squadLeaderChangeReason,
});
export type SquadLeaderChangedPayload = z.infer<typeof squadLeaderChangedPayload>;

/** `squad.disbanded` — the squad is gone; `creator_was_leader` is true when its creator led it last. */
export const squadDisbandedPayload = z.strictObject({
  ...squadBase,
  last_leader: squadPlayerRef.nullable(),
  creator_was_leader: z.boolean(),
});
export type SquadDisbandedPayload = z.infer<typeof squadDisbandedPayload>;

/**
 * Payload schema per event type that has a typed payload. `satisfies` (rather
 * than an annotation) keeps each entry's exact schema type, which is what lets
 * {@link validatePayload} return the matching inferred payload type.
 */
export const PAYLOAD_SCHEMAS = {
  'player.connected': playerConnectedPayload,
  'player.disconnected': playerDisconnectedPayload,
  player_report: playerReportPayload,
  'moderation.ban': moderationActionPayload,
  'moderation.kick': moderationActionPayload,
  'moderation.warn': moderationActionPayload,
  'moderation.unban': moderationActionPayload,
  'rcon.players_polled': rconPlayersPolledPayload,
  'match.started': matchStateChangedPayload,
  'match.ended': matchStateChangedPayload,
  'server.ready': serverLifecyclePayload,
  'server.starting': serverLifecyclePayload,
  'server.running': serverLifecyclePayload,
  'server.stopping': serverLifecyclePayload,
  'server.stopped': serverLifecyclePayload,
  'server.crashed': serverLifecyclePayload,
  'banname.matched': bannameMatchedPayload,
  'banip.matched': banipMatchedPayload,
  'externalban.matched': externalBanMatchedPayload,
  'alt.ban_evasion_suspected': altBanEvasionSuspectedPayload,
  'seed.call_sent': seedCallSentPayload,
  'server.seeding_started': seedingTransitionPayload,
  'server.seeding_ended': seedingTransitionPayload,
  'squad.created': squadCreatedPayload,
  'squad.leader_changed': squadLeaderChangedPayload,
  'squad.disbanded': squadDisbandedPayload,
} satisfies Partial<Record<EventType, z.ZodType>>;

/** Event types that have a registered payload schema. */
export type ValidatedEventType = keyof typeof PAYLOAD_SCHEMAS;

export type PayloadValidation<D> = { ok: true; data: D } | { ok: false; errors: z.ZodIssue[] };

/**
 * Validates `payload` against the schema registered for `type`. For a type with
 * a schema, `data` is the parsed payload typed as that schema's output; types
 * without a schema (forward-compat) pass through as `unknown`.
 *
 * Not yet called by consumers: worker consumers still narrow `event.payload`
 * with assertions (see `docs/components/shared-types/flows.md`).
 */
export function validatePayload<T extends ValidatedEventType>(
  type: T,
  payload: unknown,
): PayloadValidation<z.infer<(typeof PAYLOAD_SCHEMAS)[T]>>;
export function validatePayload(type: EventType, payload: unknown): PayloadValidation<unknown>;
export function validatePayload(type: EventType, payload: unknown): PayloadValidation<unknown> {
  const schemas: Partial<Record<EventType, z.ZodType>> = PAYLOAD_SCHEMAS;
  const schema = schemas[type];
  if (!schema) return { ok: true, data: payload };
  const res = schema.safeParse(payload);
  if (res.success) return { ok: true, data: res.data };
  return { ok: false, errors: res.error.issues };
}

export const STREAM_NAME = {
  eventsServer: (serverId: string) => `events:server:${serverId}`,
  eventsGlobal: () => 'events:global',
  eventsDlq: () => 'events:dlq',
} as const;

export const DEDUP_KEY = (group: string, eventId: string) => `dedup:${group}:${eventId}`;
export const DEDUP_TTL_SECONDS = 86_400;

/**
 * DISCORD-5 (#152): panel-role → Discord-role sync requests. Deliberately a
 * stream of its own rather than an `EventEnvelope` on `events:*`: the payload
 * is a work item ("re-derive this player's Discord roles"), not a domain event,
 * and worker-discord's notify loop must not see it. Delivery is best-effort —
 * the hourly reconcile tick re-derives everything, so a lost XADD self-heals
 * within an hour instead of needing a transactional outbox.
 */
export const DISCORD_ROLE_SYNC_STREAM = 'discord:role-sync';
export const DISCORD_ROLE_SYNC_GROUP = 'discord-role-sync:v1';
/** Cap on retained role-sync requests; `XADD … MAXLEN ~` keeps the stream bounded. */
export const DISCORD_ROLE_SYNC_MAXLEN = 10_000;

/**
 * Redis key holding the worker's last role-sync outcome. Read by
 * `GET /api/v1/integrations/discord/role-mappings` so the settings UI can show
 * a failure (a bot without Manage Roles, most commonly) instead of letting the
 * sync fail silently.
 */
export const DISCORD_ROLE_SYNC_STATUS_KEY = 'discord:role-sync:status';

/**
 * One role-sync request. `player_id === null` means "reconcile every linked
 * player" — used by the hourly tick and by the settings page's manual button.
 */
export const discordRoleSyncRequest = z.object({
  player_id: z.guid().nullable(),
  reason: z.string().min(1).max(64),
});

export type DiscordRoleSyncRequest = z.infer<typeof discordRoleSyncRequest>;

export const discordRoleSyncStatus = z.object({
  state: z.enum(['ok', 'error']),
  reason: z.string().nullable(),
  message: z.string().nullable(),
  checked_at: z.string(),
});

export type DiscordRoleSyncStatus = z.infer<typeof discordRoleSyncStatus>;
