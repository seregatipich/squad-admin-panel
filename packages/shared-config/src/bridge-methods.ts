export const BRIDGE_METHODS = [
  'ping',
  'host_info',
  'host_metrics',
  'file_read',
  'file_atomic_write',
  'directory_delete',
  'list_panel_dirs',
  'list_squad_containers',
  'ufw_rule',
  'container_run',
  'container_run_rnsquadjs',
  'container_start',
  'container_stop',
  'container_rm',
  'container_inspect',
  'container_inspect_batch',
  'container_stats',
  'container_stats_batch',
  'container_logs_follow',
  'depot_update',
  'docker_prune',
  'backup_snapshots',
  'backup_run',
  'backup_restore',
  'panel_disk_usage',
  'squad_log_retention_sweep',
  'squad_log_list',
  'file_read_stream',
  'host_agent_restart',
] as const;

export type BridgeMethod = (typeof BRIDGE_METHODS)[number];

/** How the client treats one RPC; see {@link BRIDGE_METHOD_POLICY}. */
export interface BridgeMethodPolicy {
  /** Call timeout in ms; `Infinity` for none. Omitted: the client's default timeout. */
  timeoutMs?: number;
  /** Safe to repeat: retried once on a transport failure (never for a streaming call). */
  retry: boolean;
  /**
   * The call has side effects on the host, so a timeout is ambiguous: it may still have taken
   * effect. Its timeout error says "outcome unknown".
   */
  outcomeUnknown: boolean;
  /**
   * Interleaves stdout/stderr/event frames with the final response; the multiplexer must serialize
   * it.
   */
  streaming: boolean;
}

const REPEATABLE = { retry: true, outcomeUnknown: false, streaming: false } as const;
const SIDE_EFFECT = { retry: false, outcomeUnknown: true, streaming: false } as const;
const STREAM = { retry: false, outcomeUnknown: false, streaming: true } as const;

/**
 * Per-method client policy in one place. The record is keyed by {@link BridgeMethod}, so adding a
 * method to {@link BRIDGE_METHODS} without a policy fails the type check.
 */
export const BRIDGE_METHOD_POLICY: Record<BridgeMethod, BridgeMethodPolicy> = {
  ping: { ...REPEATABLE },
  host_info: { ...REPEATABLE },
  host_metrics: { ...REPEATABLE },
  file_read: { ...REPEATABLE },
  file_atomic_write: { ...REPEATABLE },
  directory_delete: { ...REPEATABLE, timeoutMs: 60_000 },
  list_panel_dirs: { ...REPEATABLE },
  list_squad_containers: { ...REPEATABLE },
  ufw_rule: { ...REPEATABLE },
  container_run: { ...SIDE_EFFECT, timeoutMs: 60_000 },
  container_run_rnsquadjs: { ...SIDE_EFFECT, timeoutMs: 60_000 },
  container_start: { ...SIDE_EFFECT, timeoutMs: 30_000 },
  container_stop: { ...SIDE_EFFECT, timeoutMs: 120_000 },
  container_rm: { ...SIDE_EFFECT, timeoutMs: 30_000 },
  container_inspect: { ...REPEATABLE, timeoutMs: 10_000 },
  container_inspect_batch: { ...REPEATABLE, timeoutMs: 15_000 },
  container_stats: { ...REPEATABLE, timeoutMs: 10_000 },
  container_stats_batch: { ...REPEATABLE, timeoutMs: 30_000 },
  container_logs_follow: { ...STREAM, timeoutMs: Number.POSITIVE_INFINITY },
  depot_update: { ...STREAM, outcomeUnknown: true, timeoutMs: 3_600_000 },
  docker_prune: { ...STREAM, outcomeUnknown: true, timeoutMs: 600_000 },
  backup_snapshots: { ...REPEATABLE, timeoutMs: 60_000 },
  backup_run: { ...STREAM, outcomeUnknown: true, timeoutMs: 3_600_000 },
  backup_restore: { ...STREAM, outcomeUnknown: true, timeoutMs: 3_600_000 },
  panel_disk_usage: { retry: false, outcomeUnknown: false, streaming: false, timeoutMs: 30_000 },
  squad_log_retention_sweep: { ...SIDE_EFFECT, timeoutMs: 60_000 },
  squad_log_list: { ...REPEATABLE },
  file_read_stream: { ...STREAM, timeoutMs: 600_000 },
  host_agent_restart: { ...SIDE_EFFECT, timeoutMs: 5_000 },
};

export const BRIDGE_STREAMING_METHODS: readonly BridgeMethod[] = BRIDGE_METHODS.filter(
  (method) => BRIDGE_METHOD_POLICY[method].streaming,
);

/** The host bridge's real socket; see {@link resolveBridgeSocket} for when a process gets it. */
export const BRIDGE_SOCKET_DEFAULT = '/run/panel-host-bridge/bridge.sock';

/**
 * Socket path a process gets when no bridge socket is configured outside
 * production. Nothing can exist under the `/dev/null` character device, so
 * every connect fails with `ENOTDIR` and no RPC reaches the host (#209).
 */
export const BRIDGE_SOCKET_DISABLED = '/dev/null/panel-host-bridge-disabled.sock';

/**
 * Resolves the bridge socket a process should connect to.
 *
 * An explicit, non-blank `configured` path always wins. Without one, only a
 * `production` process gets the real {@link BRIDGE_SOCKET_DEFAULT}; every other
 * `NODE_ENV` (unset included) gets {@link BRIDGE_SOCKET_DISABLED}, so a panel
 * process started by hand on the bridge host against a test database cannot
 * reach the host by accident. The compose stack sets the socket explicitly for
 * every service that uses it, so it is unaffected.
 *
 * @param configured The `BRIDGE_SOCKET` / `PANEL_BRIDGE_SOCKET` value, if any.
 * @param nodeEnv The process's `NODE_ENV`.
 * @returns The socket path to pass to `BridgeClient`.
 */
export function resolveBridgeSocket(
  configured: string | undefined,
  nodeEnv: string | undefined,
): string {
  const explicit = configured?.trim();
  if (explicit) return explicit;
  return nodeEnv === 'production' ? BRIDGE_SOCKET_DEFAULT : BRIDGE_SOCKET_DISABLED;
}

export const BRIDGE_MAX_FRAME_BYTES = 16 * 1024 * 1024;

export const SQUAD_APP_ID = 403240;

export const PANEL_DATA_ROOT = '/var/lib/squad-panel';
export const PANEL_CONFIGS_ROOT = `${PANEL_DATA_ROOT}/configs`;
export const PANEL_SAVED_ROOT = `${PANEL_DATA_ROOT}/saved`;

export const DEPOT_VOLUME_NAME = 'squad-depot';
export const SERVER_IMAGE = 'squad-server:latest';
export const DEPOT_INIT_IMAGE = 'squad-panel/depot-init:latest';

export const SERVER_CONTAINER_PREFIX = 'squad-';
export const SERVER_CONTAINER_REGEX =
  /^squad-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export const ALLOWED_CONFIG_FILES = [
  'Admins.cfg',
  'Bans.cfg',
  'CustomOptions.cfg',
  'ExcludedFactions.cfg',
  'ExcludedLayers.cfg',
  'ExcludedLevels.cfg',
  'LayerRotation.cfg',
  'LayerVoting.cfg',
  'LayerVotingLowPlayers.cfg',
  'LayerVotingNight.cfg',
  'LevelRotation.cfg',
  'License.cfg',
  'MOTD.cfg',
  'Rcon.cfg',
  'RemoteAdminListHosts.cfg',
  'RemoteBanListHosts.cfg',
  'Server.cfg',
  'ServerMessages.cfg',
  'VoteConfig.cfg',
] as const;

export type AllowedConfigFile = (typeof ALLOWED_CONFIG_FILES)[number];

// Files `AdminReloadServerConfig` makes Squad re-read from disk (verified on game 10.6.2, see
// docs/operations/remote-lists.md). Saving one on a running server sends the command. Files in
// neither this list nor ROTATION_FILES need a container restart.
export const HOT_RELOAD_FILES: readonly AllowedConfigFile[] = [
  'Admins.cfg',
  'RemoteAdminListHosts.cfg',
];

// Files that only take effect at the next match: the rotation and voting files, plus the two ban
// files and ServerMessages.cfg, which the game reads at server start and at every match start but
// never on a reload (docs/operations/remote-lists.md). Saving one sends no RCON command and the
// editor offers no restart.
export const ROTATION_FILES: readonly AllowedConfigFile[] = [
  'Bans.cfg',
  'RemoteBanListHosts.cfg',
  'ServerMessages.cfg',
  'LayerRotation.cfg',
  'LevelRotation.cfg',
  'ExcludedLayers.cfg',
  'ExcludedLevels.cfg',
  'ExcludedFactions.cfg',
  'LayerVoting.cfg',
  'LayerVotingLowPlayers.cfg',
  'LayerVotingNight.cfg',
  'VoteConfig.cfg',
];

/**
 * Files an external process appends to while the server runs (the game writes a line to `Bans.cfg`
 * on every `AdminBan`). The panel's stored version is never the whole truth for them, so the API
 * refuses whole-file overwrites from stored content (drift revert, reset to the depot default,
 * history restore) with `game_written_file`, and the web UI disables the matching controls.
 */
export const GAME_WRITTEN_FILES: readonly AllowedConfigFile[] = ['Bans.cfg'];

export function configFileClass(
  name: AllowedConfigFile,
): 'hot_reload' | 'rotation' | 'requires_restart' {
  if (HOT_RELOAD_FILES.includes(name)) return 'hot_reload';
  if (ROTATION_FILES.includes(name)) return 'rotation';
  return 'requires_restart';
}
