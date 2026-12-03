/**
 * Server settings and lifecycle. DTOs are hand-written from `crates/panel/src/features/servers`
 * (garnison-backend): `repo/servers.rs:14` (`Server`), `service/lifecycle.rs:1549` (`with_maintenance`
 * adds `ports` and `maintenance`), `types.rs:74-200` (request bodies, `deny_unknown_fields`).
 * Reads need `servers:read`, start/stop/restart/force-stop/maintenance cancel `servers:control`,
 * changes, reinstall, delete, license and key rotation `servers:manage` (`routes.rs:46-49`).
 */
import { type CallOptions, getJson, sendEmpty, sendJson } from './transport';

/** `observed_state` values (`repo/servers.rs:25`). */
export type ObservedState =
  | 'creating'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'crashed'
  | 'failed'
  | 'removing'
  | 'removed';

/** Active maintenance plan — `repo/maintenance.rs:10`. */
export interface MaintenancePlan {
  id: number;
  server_id: string;
  plan_id: string;
  /** `manual | build | mods | daily | scheduled`. */
  reasons: string[];
  /** `now | round_end`. */
  mode: string;
  force_at: string;
  broadcast_message: string | null;
  /** `pending | sent | ready | applied | cancelled`. */
  state: string;
  applied_at: string | null;
  created_at: string;
}

/** `GET /servers/{id}` — the `Server` row plus `ports` and `maintenance`. */
export interface ServerView {
  id: string;
  name: string;
  slot: number | null;
  custom_ports: Record<string, number> | null;
  /** `running | stopped`. */
  desired_state: string;
  observed_state: ObservedState;
  build_id: string | null;
  allowed_cpus: string | null;
  /** MiB, 256 to 1048576. */
  memory_max_mb: number;
  seed_live_at: number;
  seed_hysteresis: number;
  rns_id: number;
  /** The licence content is never returned. */
  has_license: boolean;
  created_by_player_id: number | null;
  removed_at: string | null;
  removed_by_player_id: number | null;
  created_at: string;
  updated_at: string;
  ports: Record<string, number> | null;
  maintenance: MaintenancePlan | null;
}

/** Bounds of `check_limits` and friends (`service/lifecycle.rs:116-170`). */
export const SERVER_NAME_MAX = 64;
export const MEMORY_MIN_MB = 256;
export const MEMORY_MAX_MB = 1_048_576;
export const LICENSE_MAX_BYTES = 64 * 1024;

/** `PatchServerBody` — `types.rs:120`: absent keeps a field, `allowed_cpus: null` clears it. */
export interface PatchServerBody {
  name?: string;
  build_id?: string;
  allowed_cpus?: string | null;
  memory_max_mb?: number;
  seed_live_at?: number;
  seed_hysteresis?: number;
}

/** `StopBody` — `types.rs:148`. */
export interface StopBody {
  mode: 'now' | 'round_end';
  message?: string;
  /** Minutes, 1 to 1440; `round_end` only (default 120). */
  force_after_minutes?: number;
}

/** A background job — `core/jobs.rs:97` (the fields the settings page shows). */
export interface JobView {
  id: string;
  kind: string;
  /** `queued | running | succeeded | failed | cancelled`. */
  state: string;
}

/** `202` of start, reinstall and an immediate stop/restart (`JobStarted`, `StopAccepted`). */
export interface JobAccepted {
  job?: JobView | null;
  maintenance?: MaintenancePlan | null;
}

export function getServer(serverId: string, options?: CallOptions): Promise<ServerView> {
  return getJson<ServerView>(`/servers/${encodeURIComponent(serverId)}`, undefined, options);
}

const path = (serverId: string, tail = '') =>
  `/servers/${encodeURIComponent(serverId)}${tail}` as const;

/** `PATCH /servers/{id}` (`servers:manage`, `409 name_taken`, `400 invalid_*`). */
export function patchServer(serverId: string, body: PatchServerBody): Promise<ServerView> {
  return sendJson<ServerView>('PATCH', path(serverId), body);
}

/** `POST /servers/{id}/start` (`servers:control`, `202`). */
export function startServer(serverId: string): Promise<JobAccepted> {
  return sendJson<JobAccepted>('POST', path(serverId, '/start'));
}

/** `POST /servers/{id}/stop` or `/restart` (`servers:control`, `202`; `round_end` plans a maintenance). */
export function stopServer(
  serverId: string,
  action: 'stop' | 'restart',
  body: StopBody,
): Promise<JobAccepted> {
  return sendJson<JobAccepted>('POST', path(serverId, `/${action}`), body);
}

/** `POST /servers/{id}/force-stop` (`servers:control`, `200` with the server). */
export function forceStopServer(serverId: string): Promise<ServerView> {
  return sendJson<ServerView>('POST', path(serverId, '/force-stop'));
}

/** `POST /servers/{id}/reinstall` (`servers:manage`, `202`; `409 server_running`). */
export function reinstallServer(serverId: string, buildId?: string): Promise<JobAccepted> {
  return sendJson<JobAccepted>(
    'POST',
    path(serverId, '/reinstall'),
    buildId ? { build_id: buildId } : {},
  );
}

/** `DELETE /servers/{id}` with `{ confirm }` — the server name (`servers:manage`). */
export function deleteServer(serverId: string, confirm: string): Promise<void> {
  return sendEmpty('DELETE', path(serverId), { confirm });
}

/** `PUT /servers/{id}/license` — `License.cfg`, write-only, non-empty, at most 64 KiB (`servers:manage`). */
export function putLicense(serverId: string, content: string): Promise<void> {
  return sendEmpty('PUT', path(serverId, '/license'), { content });
}

/** `POST /servers/{id}/bridge-token` (`servers:manage`, audited, `204`). */
export function rotateBridgeToken(serverId: string): Promise<void> {
  return sendEmpty('POST', path(serverId, '/bridge-token'));
}

/** `POST /servers/{id}/list-key` (`servers:manage`, audited, `204`). */
export function rotateServerListKey(serverId: string): Promise<void> {
  return sendEmpty('POST', path(serverId, '/list-key'));
}

/** `DELETE /servers/{id}/maintenance` (`servers:control`; `404 no_maintenance` when none). */
export function cancelMaintenance(serverId: string): Promise<void> {
  return sendEmpty('DELETE', path(serverId, '/maintenance'));
}
