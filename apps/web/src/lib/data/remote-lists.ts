/**
 * The game's remote lists. DTO hand-written from `crates/panel/src/features/admins/types.rs:11`
 * (`AdminsCfgView`, `GET /servers/{id}/admins-cfg`, `servers:read`, `admins/routes.rs:50`).
 * `POST /servers/{id}/list-key` (`servers:manage`, audited `servers.list_key`, `servers/routes.rs:104`,
 * `204`) rotates the key: the old key stops working at once, the new one goes straight to the game
 * server and its config is reloaded (`service/lifecycle.rs:1438`). The panel only stores the key's SHA-256
 * and never returns it, so no endpoint yields a ready-made public URL.
 */
import { type CallOptions, getJson, sendEmpty } from './transport';

/** `AdminsCfgView`. */
export interface AdminsCfgView {
  server_id: string;
  /** The block the panel expects in `Admins.cfg`; also the body of the remote `admins.cfg`. */
  block: string;
  /** Lowercase hex SHA-256 of `block`. */
  sha256: string;
  synced_sha256: string | null;
  synced_at: string | null;
  /** The file holds the expected block (as far as the panel wrote it). */
  in_sync: boolean;
  last_admins_fetch_at: string | null;
  last_bans_fetch_at: string | null;
  /** `{ game?, disk? }` differences; shape is not fixed by the backend (`Value`). */
  drift: Record<string, unknown> | null;
}

/** Public lists, relative to the API root: `GET /game/{serverKey}/{bans,admins}.cfg` (`core/http/router.rs:1082`). */
export const REMOTE_LIST_FILES = ['bans.cfg', 'admins.cfg'] as const;
export type RemoteListFile = (typeof REMOTE_LIST_FILES)[number];

/** URL template of a public list; `{key}` stands for the server's secret list key. */
export function remoteListUrlTemplate(origin: string, file: RemoteListFile): string {
  return `${origin}/api/v1/game/{key}/${file}`;
}

export function getAdminsCfg(serverId: string, options?: CallOptions): Promise<AdminsCfgView> {
  return getJson<AdminsCfgView>(
    `/servers/${encodeURIComponent(serverId)}/admins-cfg`,
    undefined,
    options,
  );
}

export function rotateListKey(serverId: string): Promise<void> {
  return sendEmpty('POST', `/servers/${encodeURIComponent(serverId)}/list-key`);
}
