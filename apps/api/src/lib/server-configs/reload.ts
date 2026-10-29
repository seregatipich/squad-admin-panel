/** Live reload of a written config file (`AdminReloadServerConfig`), used by `writeVersion`. */

import { serverCredentials, servers } from '@squad/db/schema';
import { resolveRconHost } from '@squad/shared-config';
import { classifyRconReply } from '@squad/shared-types';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { decryptString, deserialize } from '../crypto.js';
import { directRconJournal } from '../rcon-journal.js';
import { rconSendOnce } from '../rcon-send.js';
import { sendRconCommandViaWorker } from '../rcon-worker-command.js';

/** What `reloadServerConfig` did: the RCON reply, or why no reload happened. */
export type ReloadOutcome =
  | {
      applied: true;
      via: 'rcon' | 'worker-rcon';
      command: string;
      response: string;
      request_id?: string;
    }
  | {
      applied: false;
      reason: 'not_running' | 'no_credentials' | 'rcon_failed' | 'not_hot_reload';
      detail?: string;
    };

/**
 * Pushes a written hot-reload config live with `AdminReloadServerConfig`, through `worker-rcon`
 * or, when the worker is not reachable, a direct RCON connection. Never throws: a failing reload
 * is not a failed write, so the outcome is returned.
 */
export async function reloadServerConfig(
  app: FastifyInstance,
  serverId: string,
): Promise<ReloadOutcome> {
  const row = await app.db.query.servers.findFirst({
    where: and(eq(servers.id, serverId), isNull(servers.deletedAt)),
  });
  if (!row || (row.status !== 'running' && row.status !== 'starting')) {
    return { applied: false, reason: 'not_running', detail: row?.status ?? 'unknown' };
  }
  const command = 'AdminReloadServerConfig';
  const viaWorker = await sendRconCommandViaWorker(app.redis, {
    source: 'api:config-reload',
    serverId,
    command,
    timeoutMs: 4000,
  });
  if (viaWorker.attempted) {
    if (viaWorker.ok) {
      return {
        applied: true,
        via: 'worker-rcon',
        command,
        response: viaWorker.response,
        request_id: viaWorker.requestId,
      };
    }
    return {
      applied: false,
      reason: 'rcon_failed',
      detail: viaWorker.detail ?? viaWorker.reason,
    };
  }
  if (viaWorker.reason === 'rcon_paused') {
    // No direct connection either: it would displace the tool the operator paused the panel for.
    return { applied: false, reason: 'rcon_failed', detail: viaWorker.reason };
  }
  const creds = await app.db.query.serverCredentials.findFirst({
    where: eq(serverCredentials.serverId, serverId),
  });
  if (!creds?.rconPasswordEncrypted) return { applied: false, reason: 'no_credentials' };
  try {
    const password = decryptString(
      app.encryptionKey,
      deserialize(Buffer.from(creds.rconPasswordEncrypted)),
    );
    const response = await rconSendOnce({
      host: resolveRconHost(creds.rconHost),
      port: creds.rconPort,
      password,
      command,
      connectTimeoutMs: 2_000,
      commandTimeoutMs: 4_000,
      journal: directRconJournal(app.db, serverId, password),
      source: 'api:direct:config-reload',
    });
    const verdict = classifyRconReply(response);
    if (verdict.verdict === 'rejected') {
      return { applied: false, reason: 'rcon_failed', detail: response };
    }
    return { applied: true, via: 'rcon', command, response };
  } catch (err) {
    return {
      applied: false,
      reason: 'rcon_failed',
      detail: (err as Error).message,
    };
  }
}
