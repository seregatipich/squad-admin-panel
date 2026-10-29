import { type DatabaseClient, serverLogSources } from '@squad/db';
import type { Diag } from '@squad/diag';
import { and, eq, isNull } from 'drizzle-orm';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { startLogSourceStatus } from './log-source-status.js';
import type { SshTailSource } from './manager.js';
import { tailSshLog } from './ssh-tail.js';

/** What {@link tailSshSource} needs from the worker. */
export interface SshSourceDeps {
  db: DatabaseClient;
  redis: Redis;
  log: Logger;
  diag: Diag;
}

/**
 * Follows the `SquadGame.log` of one external server over SSH and wires the tail into the worker:
 * every line goes to `onLine` and counts toward the source status key, every state change is
 * reported to the status key and emitted as `tail.started` / `tail.stopped`, the host key
 * presented on first use is pinned in `server_log_sources`, and lines lost across a reconnect are
 * emitted as one `log_ingest.gap` diag event per reconnect.
 *
 * @returns a stop function; it also stops the status writer.
 */
export function tailSshSource(
  deps: SshSourceDeps,
  params: { serverId: string; source: SshTailSource; onLine: (line: string) => void },
): () => void {
  const { db, redis, log, diag } = deps;
  const { serverId, source: src, onLine } = params;
  const status = startLogSourceStatus(redis, serverId, src.hostKeyFingerprint, log);
  const abort = tailSshLog({
    serverId,
    host: src.host,
    port: src.port,
    username: src.username,
    privateKey: src.privateKey,
    logPath: src.logPath,
    expectedHostKeyFingerprint: src.hostKeyFingerprint,
    log,
    onLine: (line) => {
      onLine(line);
      status.recordLine();
    },
    onStatus: (tailStatus) => {
      status.report(tailStatus);
      void diag.emit({
        component: 'worker-log-ingest',
        kind: tailStatus.state === 'connected' ? 'tail.started' : 'tail.stopped',
        severity: tailStatus.state === 'error' ? 'warn' : 'info',
        serverId,
        message: `ssh tail ${tailStatus.state} for ${src.username}@${src.host}:${src.port}${tailStatus.error ? ` (${tailStatus.error})` : ''}`,
        payload: {
          source: 'ssh',
          host: src.host,
          port: src.port,
          ...(tailStatus.error ? { error: tailStatus.error } : {}),
        },
      });
    },
    onHostKey: (fingerprint) => {
      // Trust on first use: pin the fingerprint so a later host-key change is refused.
      // Only an empty pin for the host this tail actually connected to is written, so a
      // tail still running against a replaced ssh_host cannot pin the old host's key.
      db.update(serverLogSources)
        .set({ hostKeyFingerprint: fingerprint, updatedAt: new Date() })
        .where(
          and(
            eq(serverLogSources.serverId, serverId),
            isNull(serverLogSources.hostKeyFingerprint),
            eq(serverLogSources.sshHost, src.host),
            eq(serverLogSources.sshPort, src.port),
          ),
        )
        .catch((err) => log.warn({ err: (err as Error).message, serverId }, 'host key pin failed'));
    },
    onGap: (gap) => {
      void diag.emit({
        component: 'worker-log-ingest',
        kind: 'log_ingest.gap',
        severity: 'warn',
        serverId,
        message: `ssh tail reconnected after a gap: no lines between ${gap.lastLineAt} and ${gap.firstLineAt}`,
        payload: {
          source: 'ssh',
          host: src.host,
          port: src.port,
          last_line_at: gap.lastLineAt,
          first_line_at: gap.firstLineAt,
        },
      });
    },
  });
  return () => {
    abort();
    status.stop();
  };
}
