/**
 * External bans: `GET /external-bans` and the source list `GET /ban-sources`. DTOs are hand-written
 * from `crates/panel/src/features/moderation/types.rs` (garnison-backend). Both reads need `bans:read`.
 */
import type { PlayerId } from '@/lib/ids';
import type { Page } from './dto';
import { type CallOptions, getJson } from './transport';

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

/** `SourceView` — `moderation/types.rs:572`; the URL and auth header are never returned. */
export interface BanSourceView {
  id: number;
  name: string;
  format: string;
  field_map: unknown;
  trust: string;
  reaction: string;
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
