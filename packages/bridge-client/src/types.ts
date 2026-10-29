import type { BridgeMethod } from '@squad/shared-config';

export type BridgeErrorCode =
  | 'forbidden'
  | 'invalid_args'
  | 'not_found'
  | 'runtime_error'
  | 'timeout'
  | 'internal'
  | 'transport';

export interface BridgeRequest<Params = unknown> {
  id: string;
  method: BridgeMethod;
  params?: Params;
}

/**
 * Asks the bridge to cancel the request `cancel` still running on the same
 * connection; sent when the client's own timeout for it fires. The bridge
 * sends no response (Go `rpc.Request.Cancel` in
 * `apps/bridge/internal/rpc/types.go`); a bridge that predates it answers an
 * inert `invalid_args` error for id "".
 */
export interface BridgeCancelFrame {
  cancel: string;
}

export interface BridgeResponse<Result = unknown> {
  id: string;
  ok: boolean;
  result?: Result;
  error?: { code: BridgeErrorCode; message: string; detail?: unknown } | undefined;
}

export interface BridgeStreamFrame<Data = unknown> {
  id: string;
  stream: 'stdout' | 'stderr' | 'event';
  data: Data;
}

export interface PingResult {
  pong: true;
  version: string;
  hostname: string;
}

export interface HostInfo {
  hostname: string;
  os_name: string;
  os_version: string;
  kernel: string;
  arch: string;
  cpu_model: string;
  cpu_cores: number;
  ram_total_bytes: number;
  uptime_seconds: number;
  docker_version: string;
  ip_addresses: string[];
}

export interface HostMetrics {
  cpu_percent: number;
  ram_used_bytes: number;
  ram_total_bytes: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  net_rx_bytes_per_sec: number;
  net_tx_bytes_per_sec: number;
  load_avg_1m: number;
  load_avg_5m: number;
  load_avg_15m: number;
  sampled_at: string;
}

export interface FileReadParams {
  path: string;
}

export interface FileReadStreamParams {
  path: string;
  /** Read/emit chunk size in bytes. Bridge default 1 MiB, capped at 8 MiB. */
  chunk_size?: number;
}

export interface FileReadStreamResult {
  bytes_sent: number;
}

export interface SquadLogListParams {
  /** Absolute Logs directory: <saved>/<uuid>/Logs (saved/<uuid> is the game container's SquadGame/Saved). */
  path: string;
}

export interface SquadLogFileEntry {
  name: string;
  size: number;
  /** RFC3339 UTC modification time. */
  mtime: string;
  /** True for the active SquadGame.log; false for rotated siblings. */
  is_live: boolean;
}

export interface SquadLogListResult {
  files: SquadLogFileEntry[];
}

/**
 * Params of `file_atomic_write`. `mode` is optional: omitted (or 0) writes
 * 0o644; otherwise the bridge accepts only 0o644, 0o640 or 0o600 and rejects
 * anything else with a `forbidden` error.
 */
export interface FileWriteParams {
  path: string;
  content: string;
  mode?: number;
}

export interface DirectoryDeleteParams {
  path: string;
}

export interface DirectoryDeleteResult {
  removed: boolean;
}

export interface UfwRuleParams {
  action: 'add' | 'remove';
  port: number;
  proto: 'tcp' | 'udp';
  comment?: string;
  /**
   * Restricts the rule to one IP address or CIDR block (`ufw allow from <from> to any port ...`).
   * Absent means every source; `any`, an empty string, `0.0.0.0/0` and `::/0` are `forbidden`.
   * Removing a restricted rule needs the same `from` it was added with.
   */
  from?: string;
}

export interface ContainerRunParams {
  server_id: string;
  image: string;
  game_port: number;
  query_port: number;
  beacon_port: number;
  rcon_port: number;
  max_players?: number;
  tickrate?: number;
  multihome?: string | null;
  configs_host: string;
  saved_host: string;
  depot_volume: string;
  ulimit_nofile?: number;
  /** Hard memory limit in MiB (`docker run --memory`, swap disabled); 256..1048576. Omitted or null = unlimited. */
  memory_mb?: number | null;
  /** Soft memory limit in MiB (`--memory-reservation`), at most `memory_mb` when both are set; 256..1048576. Omitted or null = none. */
  memory_reservation_mb?: number | null;
  /** Cap on the container's processes and threads (`--pids-limit`); 64..32768. Omitted or null = unlimited. */
  pids_limit?: number | null;
}

export interface ContainerRunResult {
  container_id: string;
  status: 'started';
}

export interface ContainerRunRnsquadjsParams {
  server_id: string;
  env: Record<string, string>;
}

export interface ContainerRunRnsquadjsResult {
  container_id: string;
  status: 'started';
}

/**
 * Parameters shared by `container_start`, `container_stop`, `container_rm`,
 * `container_inspect` and `container_stats`. Mirrors the Go `containerParams`
 * struct in `apps/bridge/internal/handlers/handlers.go`; `container_rm` always
 * force-removes (`docker rm -f`), so there is no `force` switch.
 */
export interface ContainerControlParams {
  name: string;
  timeout_sec?: number;
}

export interface ContainerInspectResult {
  /**
   * Docker's container Id: stable across restarts, new when the container is
   * recreated. Bridge builds before it never sent it, so it may be missing.
   */
  id?: string;
  name: string;
  state: string;
  running: boolean;
  pid: number;
  started_at: string;
  finished_at: string;
  exit_code: number;
  image: string;
  restart_count: number;
  labels: Record<string, string>;
  /** Docker's `State.OOMKilled`: the kernel OOM killer ended the container.
   *  Older bridge builds never sent it; consumers must default to `false`. */
  oom_killed?: boolean;
  /** Docker's `State.Error` string. Usually empty; populated with values like
   *  `"signal: killed"` when the runtime sends the container a signal. Omitted
   *  when empty (and by older bridge builds); consumers must default to `null`. */
  error?: string;
}

/**
 * Parameters of `container_inspect_batch` and `container_stats_batch`: up to
 * 64 `squad-*` / `rnsquadjs-*` container names (duplicates are collapsed).
 */
export interface ContainerBatchParams {
  names: string[];
}

/** Result of `container_inspect_batch`: one entry per distinct requested name, in first-seen order. */
export interface ContainerInspectBatchResult {
  containers: ContainerInspectResult[];
}

/** Result of `container_stats_batch`: one entry per distinct requested name, in first-seen order. */
export interface ContainerStatsBatchResult {
  stats: ContainerStatsResult[];
}

export interface ContainerStatsResult {
  name: string;
  found: boolean;
  cpu_percent: number;
  mem_used_bytes: number;
  mem_limit_bytes: number;
  mem_percent: number;
  pids: number;
  sampled_at: string;
}

export interface ContainerLogsParams {
  name: string;
  tail?: number;
  /**
   * Resume from this RFC 3339 UTC timestamp (Docker's `--timestamps` form, e.g.
   * `2026-10-29T04:01:36.555123456Z`); the bridge rejects other formats,
   * timestamps before 2020 and timestamps more than a minute ahead. Docker
   * replays history only when `tail > 0`, keeps lines stamped at or after
   * `since` (so the line of the cursor itself comes again) and still applies
   * `tail` as a bound on a stale cursor. A bridge build without `since`
   * ignores the key, because params decode leniently, and falls back to `tail`.
   */
  since?: string;
  /**
   * Skip the container's stderr instead of streaming it. Set it when the
   * consumer only reads `stdout` frames. Bridge builds that predate it ignore
   * the key and keep streaming stderr.
   */
  drop_stderr?: boolean;
}

export interface HostAgentRestartResult {
  status: 'restarting';
}

/** One restic snapshot in the panel backup repository. */
export interface BackupSnapshot {
  /** Full 64-char restic snapshot id. */
  id: string;
  /** 8-char short id used for display and restore selection. */
  short_id: string;
  /** RFC3339 snapshot timestamp. */
  time: string;
  hostname: string;
  paths: string[];
  tags: string[];
}

export interface BackupSnapshotsResult {
  snapshots: BackupSnapshot[];
}

export interface BackupRunResult {
  exit_code: number;
}

export interface BackupRestoreParams {
  /** restic snapshot id (short/long hex) or `latest`. */
  snapshot_id: string;
}

export interface BackupRestoreResult {
  exit_code: number;
}

export interface SquadLogRetentionSweepError {
  server_id?: string;
  file?: string;
  error: string;
}

export interface SquadLogRetentionSweepParams {
  /**
   * Server UUIDs whose expiring rotated logs must be copied into the restic
   * backup staging tree before deletion. Servers absent from this
   * set keep the delete-only behavior. The bridge owns every filesystem path;
   * the caller only supplies which servers are archive-enabled.
   */
  archive_server_ids: string[];
}

export interface SquadLogRetentionSweepResult {
  retention_days: number;
  cutoff: string;
  servers_scanned: number;
  log_dirs_scanned: number;
  files_scanned: number;
  deleted_count: number;
  deleted_bytes: number;
  /** Expiring logs copied into the restic staging tree before delete. */
  archived_count: number;
  archived_bytes: number;
  error_count: number;
  errors: SquadLogRetentionSweepError[];
}

export interface PanelDiskUsageDockerVolume {
  name: string;
  bytes: number;
}

export interface PanelDiskUsageDockerImage {
  repository: string;
  tag: string;
  bytes: number;
}

export interface PanelDiskUsageSavedEntry {
  uuid: string;
  bytes: number;
}

export interface PanelDiskUsage {
  configs_bytes: number;
  saved_total_bytes: number;
  saved_per_server: PanelDiskUsageSavedEntry[];
  depot_volume_bytes: number;
  docker_volumes: PanelDiskUsageDockerVolume[];
  docker_images: PanelDiskUsageDockerImage[];
  audit_archive_bytes: number;
  total_panel_bytes: number;
  host_total_bytes: number;
  host_used_bytes: number;
  computed_at: string;
  cache_age_seconds: number;
}
