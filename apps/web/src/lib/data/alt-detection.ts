/**
 * Alt detection settings: `GET/PUT /settings/alt-detection` and the ignored networks
 * `GET/POST/DELETE /settings/alt-detection/ignored-ips`. DTOs are hand-written from
 * `crates/panel/src/core/settings.rs:35` and `moderation/types.rs:863` (garnison-backend); routes at
 * `moderation/routes.rs:401`. Reads need `alts:read`, changes `alts:manage`.
 */
import { type CallOptions, getJson, sendEmpty, sendJson } from './transport';

/** Bounds of `validate_settings` (`moderation/service/alts.rs:27-29`). */
export const ALT_SCORE_LIMIT = 1000;
export const ALT_MAX_CANDIDATES = 1000;

/** `AltDetection` — `core/settings.rs:35`: the alt scoring. `PUT` replaces all of it. */
export interface AltDetection {
  /** Score for a shared IP. */
  shared_ip: number;
  /** Score for a shared name. */
  shared_name: number;
  /** Score for an account created after the other's last ban. */
  created_after_last_ban: number;
  /** Score for `SteamID64` values closer than `close_steam_id_range`. */
  close_steam_id: number;
  /** Distance under which `SteamID64` values count as close (not negative). */
  close_steam_id_range: number;
  /** Score (negative) for playing together `coplay_min_hours`. */
  coplay: number;
  /** Hours of co-play that trigger `coplay` (not negative). */
  coplay_min_hours: number;
  /** Most candidates returned per player, 1 to {@link ALT_MAX_CANDIDATES}. */
  max_candidates: number;
}

/** `IgnoredIpView` — `moderation/types.rs:863`. */
export interface IgnoredIpView {
  /** Network, normalised by the backend. */
  cidr: string;
  comment: string | null;
  created_at: string;
}

/** `GET /settings/alt-detection` (`alts:read`). */
export function getAltDetection(options?: CallOptions): Promise<AltDetection> {
  return getJson<AltDetection>('/settings/alt-detection', undefined, options);
}

/** `PUT /settings/alt-detection` (`alts:manage`, audited `alt_detection.update`); `400 invalid_args`. */
export function putAltDetection(body: AltDetection): Promise<AltDetection> {
  return sendJson<AltDetection>('PUT', '/settings/alt-detection', body);
}

/** `GET /settings/alt-detection/ignored-ips` — every ignored network, unpaged (`{ items }`). */
export async function listIgnoredIps(options?: CallOptions): Promise<IgnoredIpView[]> {
  return (
    await getJson<{ items: IgnoredIpView[] }>(
      '/settings/alt-detection/ignored-ips',
      undefined,
      options,
    )
  ).items;
}

/** `POST /settings/alt-detection/ignored-ips` (`alts:manage`; `201`; an existing network is updated). */
export function addIgnoredIp(body: {
  cidr: string;
  comment?: string | null;
}): Promise<IgnoredIpView> {
  return sendJson<IgnoredIpView>('POST', '/settings/alt-detection/ignored-ips', body);
}

/** `DELETE /settings/alt-detection/ignored-ips` with `{ cidr }` in the body (`alts:manage`; `404` when unknown). */
export function deleteIgnoredIp(cidr: string): Promise<void> {
  return sendEmpty('DELETE', '/settings/alt-detection/ignored-ips', { cidr });
}
