/**
 * Bans domain: `GET /bans` and `DELETE /bans/{id}` (`bans/routes.rs`).
 * A lifted ban keeps its record (`revoked_at`); `active=true` leaves out lifted and expired ones.
 */
import type { PlayerId } from '@/lib/ids';
import type { IsoDateTime, Uuid } from './dto';

/** `BanView` (`bans/types.rs:25`). */
export interface BanView {
  id: number;
  player_id: PlayerId;
  steam_id: string | null;
  eos_id: string | null;
  player_name: string | null;
  /** `null` — the ban holds on every server. */
  server_id: Uuid | null;
  reason_code: string | null;
  reason: string;
  kick_message: string;
  /** `null` — permanent. */
  expires_at: IsoDateTime | null;
  source: string;
  source_ref: string | null;
  created_by_player_id: PlayerId | null;
  created_by_service_account_id: Uuid | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
  revoked_at: IsoDateTime | null;
  revoked_by_player_id: PlayerId | null;
  revoked_by_service_account_id: Uuid | null;
  revoke_reason: string | null;
}

/** Largest page the card asks for: a player rarely has more than a few active bans. */
const ACTIVE_BANS_LIMIT = 20;

/** `GET /bans?player_id=&active=true` — a player's active bans, global ones included. */
export function playerActiveBansPath(player: PlayerId | string): string {
  return `/api/v1/bans?player_id=${encodeURIComponent(String(player))}&active=true&limit=${ACTIVE_BANS_LIMIT}`;
}

/** `DELETE /bans/{id}` with `RevokeBan { reason }` (unknown fields are refused). */
export function revokeBanPath(banId: number): string {
  return `/api/v1/bans/${banId}`;
}
