import { chown, mkdir, rename, writeFile } from 'node:fs/promises';
import type { BridgeClient } from '@squad/bridge-client';
import type { DatabaseClient } from '@squad/db';
import { serverCredentials } from '@squad/db/schema';
import { RNSQUADJS_CUTOVER_SET } from '@squad/shared-config';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type Redis from 'ioredis';
import { readRconPassword, resolveSidecarRedisUrl } from './sidecar-config.js';

const RNSQUADJS_ROOT = '/run/squad-panel/rnsquadjs';
/** Primary gid of the sidecar (`docker --user 1001:1001`); it reads config.json through the group bits. */
const SIDECAR_GID = 1001;
/** Leaves the owner unchanged in chown(2). */
const KEEP_OWNER = -1;
/** Group-writable so an api in the panel group, root or not, can replace config.json. */
const SIDECAR_DIR_MODE = 0o770;
/** Owner read-write, sidecar group read-only, nothing for others: the file holds the RCON password. */
const SIDECAR_CONFIG_MODE = 0o640;

export function sidecarConfigDir(serverId: string): string {
  return `${RNSQUADJS_ROOT}/${serverId}`;
}

export function sidecarConfigPath(serverId: string): string {
  return `${sidecarConfigDir(serverId)}/config.json`;
}

export function sidecarContainerName(serverId: string): string {
  return `rnsquadjs-${serverId}`;
}

export type BridgeMode = 'shadow' | 'production';

export interface SidecarEnv {
  SERVER_ID: string;
  LOG_FILE: string;
  PANEL_BRIDGE_MODE: string;
  REDIS_URL: string;
}

export function buildSidecarEnv(
  serverId: string,
  mode: BridgeMode,
  redisUrl: string | undefined,
): SidecarEnv {
  return {
    SERVER_ID: serverId,
    LOG_FILE: '/squad/Logs/SquadGame.log',
    PANEL_BRIDGE_MODE: mode,
    REDIS_URL: redisUrl ?? 'redis://127.0.0.1:6379',
  };
}

export interface RnsquadjsContext {
  db: DatabaseClient;
  bridge: Pick<BridgeClient, 'fileRead'>;
  log: Pick<FastifyBaseLogger, 'warn'>;
}

interface RnsquadjsPlugin {
  name: string;
  enabled: boolean;
  options: Record<string, unknown>;
}

/**
 * Upstream parses the keys of config.json with parseInt and rejects a non-numeric one, so the
 * sidecar's single server is always keyed "1"; the panel's server id travels in SERVER_ID.
 */
export const RNSQUADJS_CONFIG_KEY = '1';

interface RnsquadjsServerConfig {
  host: string;
  port: number;
  password: string;
  logFilePath: string;
  adminsFilePath: string;
  mapsName: string;
  mapsRegExp: string;
  plugins: RnsquadjsPlugin[];
}

export type RnsquadjsConfig = Record<string, RnsquadjsServerConfig>;

export async function renderRnsquadjsConfig(
  app: RnsquadjsContext,
  serverId: string,
): Promise<RnsquadjsConfig> {
  const creds = await app.db.query.serverCredentials.findFirst({
    where: eq(serverCredentials.serverId, serverId),
  });
  if (!creds) {
    throw new Error(`rnsquadjs: no credentials found for server ${serverId}`);
  }

  const password = await readRconPassword(app.bridge, serverId, 'rnsquadjs');

  return {
    [RNSQUADJS_CONFIG_KEY]: {
      host: '127.0.0.1',
      port: creds.rconPort,
      password,
      logFilePath: '/squad/Logs/SquadGame.log',
      adminsFilePath: '/squad/SquadGame/ServerConfig/Admins.cfg',
      mapsName: 'vanilla.json',
      mapsRegExp: '',
      plugins: [{ name: 'panelBridge', enabled: true, options: {} }],
    },
  };
}

export interface FsOps {
  mkdir(path: string, opts: { recursive: true; mode: number }): Promise<string | undefined>;
  writeFile(path: string, data: string, opts: { mode: number }): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  chown(path: string, uid: number, gid: number): Promise<void>;
}

const realFsOps: FsOps = {
  mkdir: (path, opts) => mkdir(path, opts),
  writeFile: (path, data, opts) => writeFile(path, data, opts),
  rename,
  chown,
};

/**
 * Renders the server's sidecar config and atomically replaces
 * `/run/squad-panel/rnsquadjs/<serverId>/config.json` (tmp file + rename).
 *
 * The bridge owns the tree's permissions (`container_run_rnsquadjs` re-owns it at launch, see
 * docs/components/bridge/api.md), so this works for a uid-0 api and for an unprivileged one in the
 * panel group. The file is written `0640` and group-owned by the sidecar gid where permitted; an
 * unprivileged api gets EPERM on the group change and the bridge sets it at launch.
 *
 * @param app - database, bridge (reads Rcon.cfg) and logger.
 * @param serverId - the server whose sidecar config is rendered.
 * @param deps - filesystem operations; tests inject fakes.
 * @throws when the server has no credentials row, Rcon.cfg cannot be read, or a filesystem
 *   operation fails with anything other than EPERM on the group change.
 */
export async function writeSidecarConfig(
  app: RnsquadjsContext,
  serverId: string,
  deps: FsOps = realFsOps,
): Promise<void> {
  const config = await renderRnsquadjsConfig(app, serverId);
  const json = JSON.stringify(config, null, 2);

  const dir = sidecarConfigDir(serverId);
  const finalPath = sidecarConfigPath(serverId);
  const tmpPath = `${finalPath}.tmp`;

  await deps.mkdir(dir, { recursive: true, mode: SIDECAR_DIR_MODE });
  await deps.writeFile(tmpPath, json, { mode: SIDECAR_CONFIG_MODE });

  // Group before rename, so the sidecar can read the file on arrival even
  // under a bridge that does not re-own it at launch.
  try {
    await deps.chown(tmpPath, KEEP_OWNER, SIDECAR_GID);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EPERM') {
      app.log.warn(
        { serverId, err },
        'rnsquadjs: cannot set the config.json group; the bridge sets it at sidecar launch',
      );
    } else {
      throw err;
    }
  }

  // Atomic rename: the bridge requires a regular file at sidecar launch;
  // a half-written tmp file must never be visible at the final path.
  await deps.rename(tmpPath, finalPath);
}

export interface SidecarLaunchContext extends RnsquadjsContext {
  redis: Pick<Redis, 'sismember'>;
  bridge: RnsquadjsContext['bridge'] & Pick<BridgeClient, 'containerRm' | 'containerRunRnsquadjs'>;
}

export async function relaunchSidecar(
  app: SidecarLaunchContext,
  serverId: string,
  fsDeps?: FsOps,
): Promise<{ containerId: string; mode: BridgeMode }> {
  await writeSidecarConfig(app, serverId, fsDeps);
  const mode: BridgeMode =
    (await app.redis.sismember(RNSQUADJS_CUTOVER_SET, serverId)) === 1 ? 'production' : 'shadow';
  await app.bridge.containerRm({ name: sidecarContainerName(serverId) }).catch(() => undefined);
  const run = await app.bridge.containerRunRnsquadjs({
    server_id: serverId,
    env: { ...buildSidecarEnv(serverId, mode, resolveSidecarRedisUrl()) },
  });
  return { containerId: run.container_id, mode };
}

// One worker-log-ingest reconcile interval (15s) plus a 1s margin. After SADD,
// the worker drops this server's legacy log tailer on its next tick; we wait a
// full tick before launching the production sidecar so the legacy tailer and
// the sidecar never publish to the real stream at the same time (duplicates).
export const CUTOVER_TICK_MS = 16_000;

/**
 * Redis hash of in-flight production cutovers (field = server id, value = the
 * ISO start time). HSETNX on it serialises cutovers per server, and the API
 * resumes every field on startup, so a cutover interrupted by an API restart
 * after its SADD still ends with a production sidecar.
 */
export const RNSQUADJS_CUTOVER_PENDING_KEY = 'rnsquadjs:cutover:pending';

/**
 * Redis key the sidecar's own `RedisPublisher` writes its RCON heartbeat to
 * (`infrastructure/docker/rnsquadjs/plugins/panelBridge/src/redisPublisher.ts`). Shadow-mode
 * sidecars publish under a `:shadow` suffix so they never clobber a
 * production-mode sidecar's key; both must be read to tell a healthy shadow
 * sidecar apart from no sidecar at all.
 *
 * @param serverId - Server the sidecar belongs to.
 * @param mode - Sidecar launch mode whose key is wanted.
 * @returns The full Redis key (written with `SET ... EX 300` and rewritten
 *   every 10 s while the sidecar runs, whether or not RCON changed state).
 */
export function sidecarStatusKey(serverId: string, mode: 'production' | 'shadow'): string {
  return `rnsquadjs:status:${serverId}${mode === 'shadow' ? ':shadow' : ''}`;
}
