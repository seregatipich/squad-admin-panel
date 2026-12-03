/**
 * The server config files the panel edits (the `.cfg` files of a Squad server) and how a change to
 * each one takes effect. The backend (garnison-backend) enforces the same list; this copy lets the
 * editor show the right affordances without a round trip.
 */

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
