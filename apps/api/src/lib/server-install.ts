import type { DatabaseClient } from '@squad/db';
import { servers } from '@squad/db/schema';
import { DEPOT_VOLUME_NAME } from '@squad/shared-config';
import { and, eq, isNull } from 'drizzle-orm';
import { type AdminsCfgSyncEvent, publishAdminsCfgSyncForServer } from './admins-cfg-sync.js';

/**
 * How often a running install refreshes `servers.updated_at`. The
 * status reconciler fails an `installing` row whose `updated_at` is older than
 * `STALE_INSTALL_AFTER_MS` (30 min), and a first depot download alone can take
 * about 25 min, so a live install must keep proving it is alive.
 */
export const INSTALL_HEARTBEAT_MS = 60_000;

// Bind-mounted squad-depot volumes leave Docker's /var/lib/docker/volumes/${name}/_data stub
// directory empty, so reads through it return ENOENT. PANEL_DEPOT_HOST_PATH overrides the root with
// the actual bind-mount source (e.g. ${DATA_DIR}/depot); the Go bridge respects it too
// (apps/bridge/internal/fsx/fsx.go). Resolved on every call so tests can override it via vi.stubEnv
// without a module reload.
function depotHostRoot(): string {
  const v = process.env.PANEL_DEPOT_HOST_PATH;
  return v && v !== '' ? v : `/var/lib/docker/volumes/${DEPOT_VOLUME_NAME}/_data`;
}

export function depotMarker(): string {
  return `${depotHostRoot()}/SquadGameServer.sh`;
}

/**
 * Directory holding the SteamCMD depot's default `ServerConfig` templates.
 * Exported for the reset-to-depot-default route in
 * `server-configs.ts`, which re-seeds a single file from the same templates
 * (and re-applies the same Rcon/Server rewrites) as the installer.
 */
export function depotConfigDir(): string {
  return `${depotHostRoot()}/SquadGame/ServerConfig`;
}

export async function markServerRunningAndEnqueue(
  db: Pick<DatabaseClient, 'transaction'>,
  serverId: string,
  containerId: string,
  event: AdminsCfgSyncEvent,
): Promise<void> {
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(servers)
      .set({ status: 'running', containerId, updatedAt: new Date() })
      .where(and(eq(servers.id, serverId), isNull(servers.deletedAt)))
      .returning({ id: servers.id });
    if (updated.length === 0) throw new Error('server_not_found');
    await publishAdminsCfgSyncForServer(tx, serverId, event);
  });
}

export function rewriteRconCfg(existing: string, opts: { port: number; password: string }): string {
  const lines = existing.split(/\r?\n/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const line = raw;
    const m = /^\s*(Port|Password|IP)\s*=/i.exec(line);
    if (m?.[1]) {
      const key = m[1].toLowerCase();
      seen.add(key);
      if (key === 'port') result.push(`Port=${opts.port}`);
      else if (key === 'password') result.push(`Password=${opts.password}`);
      else if (key === 'ip') result.push(`IP=0.0.0.0`);
    } else {
      result.push(line);
    }
  }
  if (!seen.has('port')) result.push(`Port=${opts.port}`);
  if (!seen.has('password')) result.push(`Password=${opts.password}`);
  if (!seen.has('ip')) result.push(`IP=0.0.0.0`);
  return result.join('\n').replace(/\n+$/, '\n');
}

export function rewriteServerCfg(existing: string, displayName: string): string {
  // display_name is validated (no quotes/CR/LF) at the zod schema, but
  // this is the last line of defense before it becomes a raw Server.cfg
  // directive — strip anything that could break out of the ServerName value
  // or inject additional lines.
  const safeName = displayName.replace(/[\r\n"]/g, '');
  const lines = existing.split(/\r?\n/);
  const result: string[] = [];
  let seenName = false;
  for (const raw of lines) {
    const m = /^\s*ServerName\s*=/i.exec(raw);
    if (m) {
      seenName = true;
      result.push(`ServerName="${safeName}"`);
    } else {
      result.push(raw);
    }
  }
  if (!seenName) result.push(`ServerName="${safeName}"`);
  return result.join('\n').replace(/\n+$/, '\n');
}
