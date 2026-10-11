import type { BridgeClient, ContainerRunParams } from '@squad/bridge-client';
import type { serverSettings } from '@squad/db/schema';
import {
  DEPOT_VOLUME_NAME,
  PANEL_CONFIGS_ROOT,
  PANEL_SAVED_ROOT,
  SERVER_IMAGE,
} from '@squad/shared-config';

/**
 * The `container_run` resource limits of a server's settings. A limit that is
 * not set (`null`) is left out of the request instead of being sent as null, so
 * a server without limits starts exactly as it did before the limits existed
 * and an older bridge never sees a field it does not know.
 *
 * @param settings - The server's current settings row.
 * @returns `memory_mb` (hard limit), `memory_reservation_mb` (soft limit) and
 *   `pids_limit`, each present only when configured.
 */
export function containerResourceLimits(
  settings: Pick<typeof serverSettings.$inferSelect, 'memoryMaxMb' | 'memoryHighMb' | 'pidsLimit'>,
): Pick<ContainerRunParams, 'memory_mb' | 'memory_reservation_mb' | 'pids_limit'> {
  return {
    ...(settings.memoryMaxMb !== null && { memory_mb: settings.memoryMaxMb }),
    ...(settings.memoryHighMb !== null && { memory_reservation_mb: settings.memoryHighMb }),
    ...(settings.pidsLimit !== null && { pids_limit: settings.pidsLimit }),
  };
}

/**
 * Replaces a server's squad container with a fresh `docker run` built from
 * its current `server_settings` (#30, finding #320). Ports, max players,
 * tickrate and MULTIHOME are baked into the container's arguments when it is
 * created, so restarting an existing container with `containerStart` would
 * silently ignore every PUT /settings change since — and leave it listening on
 * ports whose UFW rules that PUT already closed. Only stopped containers reach
 * this: callers short-circuit (start) or stop first (restart).
 *
 * @param bridge - Bridge client.
 * @param serverId - Panel server UUID.
 * @param settings - The server's current settings row.
 * @param exists - Whether a container is present to remove first.
 * @returns The new container's id.
 * @throws when the bridge refuses the remove or the run.
 */
export async function runFreshServerContainer(
  bridge: Pick<BridgeClient, 'containerRm' | 'containerRun'>,
  serverId: string,
  settings: typeof serverSettings.$inferSelect,
  exists: boolean,
): Promise<string> {
  if (exists) await bridge.containerRm({ name: `squad-${serverId}` });
  const run = await bridge.containerRun({
    server_id: serverId,
    image: SERVER_IMAGE,
    game_port: settings.gamePort,
    query_port: settings.queryPort,
    beacon_port: settings.beaconPort,
    rcon_port: settings.rconPort,
    max_players: settings.maxPlayers,
    tickrate: settings.tickrate,
    multihome: settings.multihome,
    configs_host: `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig`,
    saved_host: `${PANEL_SAVED_ROOT}/${serverId}`,
    depot_volume: DEPOT_VOLUME_NAME,
    ...containerResourceLimits(settings),
  });
  return run.container_id;
}
