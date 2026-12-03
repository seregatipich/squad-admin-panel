/**
 * External bans: `GET /external-bans` and the source list `GET /ban-sources`. DTOs are hand-written
 * from `crates/panel/src/features/moderation/types.rs` (garnison-backend). Both reads need `bans:read`.
 */
import type { PlayerId } from '@/lib/ids';
import type { BanView } from './bans';
import type { Page } from './dto';
import { type CallOptions, getJson, sendEmpty, sendJson } from './transport';

/** Largest `limit` of `GET /external-bans` (`moderation/service/external_bans.rs:50`). */
export const EXTERNAL_BANS_MAX_LIMIT = 200;

/** `ExternalBanView` — `moderation/types.rs:652`. */
export interface ExternalBanView {
  id: number;
  source_id: number;
  /** Identifier at the source. */
  external_id: string;
  steam_id: string | null;
  eos_id: string | null;
  /** The known player; `null` when the panel has not seen this identity. */
  player_id: PlayerId | null;
  reason: string | null;
  /** `null` for a permanent ban. */
  expires_at: string | null;
  source_created_at: string | null;
  /** When the ban left the source. */
  revoked_at: string | null;
  /** Not revoked and not expired. */
  active: boolean;
  created_at: string;
  updated_at: string;
}

/** `SourceFormat` — `moderation/types.rs:485`. */
export const SOURCE_FORMATS = [
  'squad_bans_cfg',
  'battlemetrics_json',
  'json_generic',
  'csv',
] as const;
export type SourceFormat = (typeof SOURCE_FORMATS)[number];

/** `Trust` — `moderation/types.rs:525`. */
export const SOURCE_TRUSTS = ['trusted', 'normal', 'low'] as const;
export type SourceTrust = (typeof SOURCE_TRUSTS)[number];

/** `Reaction` — `moderation/types.rs:549`; `kick` needs a `trusted` source. */
export const SOURCE_REACTIONS = ['none', 'alert', 'kick'] as const;
export type SourceReaction = (typeof SOURCE_REACTIONS)[number];

/** Bounds of `sync_interval_minutes` (`moderation/types.rs:581`). */
export const SYNC_INTERVAL_MIN = 15;
export const SYNC_INTERVAL_MAX = 10_080;

/** `SourceView` — `moderation/types.rs:572`; the URL and auth header are never returned. */
export interface BanSourceView {
  id: number;
  name: string;
  format: SourceFormat;
  /** `{ standard column: column in the list }` for `json_generic` and `csv`. */
  field_map: Record<string, string> | null;
  trust: SourceTrust;
  reaction: SourceReaction;
  sync_interval_minutes: number;
  enabled: boolean;
  has_auth_header: boolean;
  last_sync_at: string | null;
  last_status: string | null;
  next_sync_at: string;
  failures: number;
  /** Active bans of the source. */
  active_bans: number;
  created_at: string;
  updated_at: string;
}

/** Query of `GET /external-bans` (`moderation/types.rs:686`, `deny_unknown_fields`); newest first. */
export interface ExternalBansQuery {
  /** A source `id`. */
  readonly sourceId?: number;
  /** `players.id` only. */
  readonly playerId?: PlayerId;
  /** `true`: only active bans; `false`: only inactive ones. */
  readonly active?: boolean;
  readonly cursor?: string | null;
  readonly limit?: number;
}

export function listExternalBans(
  query: ExternalBansQuery = {},
  options?: CallOptions,
): Promise<Page<ExternalBanView>> {
  return getJson<Page<ExternalBanView>>(
    '/external-bans',
    {
      source_id: query.sourceId,
      player_id: query.playerId,
      active: query.active,
      cursor: query.cursor,
      limit: query.limit,
    },
    options,
  );
}

/** `GET /ban-sources` — every source, unpaged (`{ items }`, `moderation/routes.rs:1153`). */
export async function listBanSources(options?: CallOptions): Promise<BanSourceView[]> {
  const body = await getJson<{ items: BanSourceView[] }>('/ban-sources', undefined, options);
  return body.items;
}

/** Why a ban counts or not, from its own fields. */
export type ExternalBanStatus = 'active' | 'revoked' | 'expired';

export function externalBanStatus(
  ban: Pick<ExternalBanView, 'active' | 'revoked_at'>,
): ExternalBanStatus {
  if (ban.active) return 'active';
  return ban.revoked_at ? 'revoked' : 'expired';
}

/**
 * Body of `POST /ban-sources` and `PUT /ban-sources/{id}` — `SourceRequest`, `moderation/types.rs:611`
 * (`deny_unknown_fields`). `PUT` replaces the source: an absent `url` or `auth_header` keeps the stored
 * one, `auth_header: ""` removes it. `url` is required on create.
 */
export interface BanSourceRequest {
  name: string;
  url?: string;
  auth_header?: string;
  format: SourceFormat;
  field_map?: Record<string, string> | null;
  trust: SourceTrust;
  reaction: SourceReaction;
  sync_interval_minutes: number;
  /** Defaults to `true`. */
  enabled?: boolean;
}

/** `SyncReport` — `moderation/types.rs:639`: the result of `POST /ban-sources/{id}/sync`. */
export interface SyncReport {
  /** `ok`, `refused_mass_revoke` or a failure code. */
  status: string;
  fetched: number;
  added: number;
  updated: number;
  revoked: number;
}

/** `POST /ban-sources` (`bans:rules_manage`, audited `ban_sources.create`; `201`). */
export function createBanSource(body: BanSourceRequest): Promise<BanSourceView> {
  return sendJson<BanSourceView>('POST', '/ban-sources', body);
}

/** `PUT /ban-sources/{id}` (`bans:rules_manage`, audited `ban_sources.update`). */
export function updateBanSource(id: number, body: BanSourceRequest): Promise<BanSourceView> {
  return sendJson<BanSourceView>('PUT', `/ban-sources/${id}`, body);
}

/** `DELETE /ban-sources/{id}` — also deletes the source's bans (`bans:rules_manage`, `ban_sources.delete`). */
export function deleteBanSource(id: number): Promise<void> {
  return sendEmpty('DELETE', `/ban-sources/${id}`);
}

/** `POST /ban-sources/{id}/sync` — one synchronous sync (`bans:rules_manage`, `ban_sources.sync`). */
export function syncBanSource(id: number): Promise<SyncReport> {
  return sendJson<SyncReport>('POST', `/ban-sources/${id}/sync`);
}

/** Body of the local ban — `LocalBanRequest`, `moderation/types.rs:704` (`deny_unknown_fields`). */
export interface LocalBanRequest {
  /** Server of a server ban; absent for a global ban. */
  server_id?: string;
  /** Length in minutes; absent for a permanent ban. */
  duration_minutes?: number;
  /** Absent: the external reason (or the source name). */
  reason?: string;
  /** `punishment_rules.code`. */
  reason_code?: string;
}

/**
 * `POST /players/{id}/external-bans/{extId}/local-ban` (`moderation/routes.rs:348`, `bans:write` in the
 * ban's scope, audited `external_bans.local_ban`) — issues a local ban from an external one, once per
 * external ban. Answers `201`-style with the new `BanView`. Errors (`external_bans.rs:808`): `400`
 * (`unknown_server`, `unknown_rule`, `invalid_args`), `403` (scope, rank, `duration_too_long`),
 * `404` (player, or an external ban of another player), `409 already_converted`.
 */
export function localBan(
  playerId: PlayerId,
  externalBanId: number,
  body: LocalBanRequest,
): Promise<BanView> {
  return sendJson<BanView>(
    'POST',
    `/players/${encodeURIComponent(String(playerId))}/external-bans/${externalBanId}/local-ban`,
    body,
  );
}
