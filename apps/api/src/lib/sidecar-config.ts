import type { BridgeClient } from '@squad/bridge-client';
import { PANEL_CONFIGS_ROOT, readSecretEnv } from '@squad/shared-config';

export type RconCfgReader = Pick<BridgeClient, 'fileRead'>;

const PASSWORD_RE = /^\s*Password\s*=\s*(.*)$/m;

/**
 * Reads a server's RCON password out of its on-host `Rcon.cfg`.
 *
 * `Rcon.cfg` on disk is the only plaintext copy of the password (the database holds it encrypted in
 * `server_credentials` and masked in `config_versions`), so the sidecar renders its config from it.
 *
 * @param bridge - Bridge client used to read the host file.
 * @param serverId - Panel server UUID.
 * @param engineLabel - Prefix for thrown errors, naming the caller.
 * @returns The password with surrounding whitespace stripped.
 * @throws If `Rcon.cfg` has no parseable `Password=` line.
 */
export async function readRconPassword(
  bridge: RconCfgReader,
  serverId: string,
  engineLabel: string,
): Promise<string> {
  const { content } = await bridge.fileRead({
    path: `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Rcon.cfg`,
  });
  const match = PASSWORD_RE.exec(content);
  if (!match) {
    throw new Error(`${engineLabel}: cannot parse Password from Rcon.cfg for server ${serverId}`);
  }
  return match[1]?.trim() ?? '';
}

/**
 * Resolves the Redis URL the sidecar plugin should connect to.
 *
 * @param env - Process environment to read (`SIDECAR_REDIS_URL`, or the file `SIDECAR_REDIS_URL_FILE` names).
 * @returns The configured URL, or the loopback default.
 * @throws Error when `SIDECAR_REDIS_URL_FILE` is unreadable or `SIDECAR_REDIS_URL` is also set.
 */
export function resolveSidecarRedisUrl(env: NodeJS.ProcessEnv = process.env): string {
  return readSecretEnv('SIDECAR_REDIS_URL', env) ?? 'redis://127.0.0.1:6379';
}
