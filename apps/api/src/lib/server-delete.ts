import { createHash } from 'node:crypto';
import { type BridgeClient, BridgeError } from '@squad/bridge-client';
import type { DatabaseClient } from '@squad/db';
import { adminsCfgSyncOutbox, configVersions, serverSettings, servers } from '@squad/db/schema';
import { ALLOWED_CONFIG_FILES, PANEL_CONFIGS_ROOT, PANEL_SAVED_ROOT } from '@squad/shared-config';
import { and, desc, eq, isNull, like, lt, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type Redis from 'ioredis';
import { ADMINS_CFG_SYNC_GROUP, ADMINS_CFG_SYNC_STREAM_PREFIX } from './admins-cfg-sync.js';
import { maskConfigSecrets } from './config-secrets.js';
import { rconRuleSources } from './rcon-firewall.js';
import { purgeSidecarDir, removeSidecar } from './sidecar-lifecycle.js';

// Per-server Admins.cfg sync-status key published by the config-sync worker (mirrors
// `routes/admins-cfg.ts`); dropped on delete so a stale `unreachable` alert cannot outlive the server.
const ADMINS_CFG_STATUS_KEY_PREFIX = 'admins-cfg:status:';

/**
 * Prefix of the `config_versions.message` that marks a deletion backup row.
 * Archive restore (`server-restore.ts`, `server-archive.ts`) picks backups by
 * `LIKE 'deletion-backup-marker%'`, so the config editor refuses user messages
 * that start with it.
 */
export const DELETION_BACKUP_MARKER = 'deletion-backup-marker';

export interface DeleteResult {
  backup_marker_id: string | null;
  files_backed_up: number;
  files_attempted: number;
  container_removed: boolean;
  configs_dir_removed: boolean;
  saved_dir_removed: boolean;
  sidecar_dirs_removed: boolean;
  ufw_rules_removed: number;
  sync_queue_removed: boolean;
  sync_outbox_cancelled: number;
  errors: Array<{ phase: string; error: string }>;
}

export interface DeleteContext {
  db: DatabaseClient;
  bridge: Pick<
    BridgeClient,
    'fileRead' | 'containerStop' | 'containerRm' | 'directoryDelete' | 'ufwRule'
  >;
  log: Pick<FastifyBaseLogger, 'warn' | 'info' | 'error' | 'debug'>;
  actorPlayerId: string | null;
  actorIp: string | null;
  actorLabel: string;
  /**
   * Optional Redis handle for tearing down the per-server Admins.cfg sync queue; when omitted the
   * cleanup is skipped and {@link DeleteResult.sync_queue_removed} stays `false`.
   */
  redis?: Pick<Redis, 'xgroup' | 'unlink' | 'del'>;
  /**
   * The configured `PANEL_RCON_SOURCE_CIDR`. The server's RCON rule is removed under this source and
   * also unrestricted, the form installs created before the setting existed.
   */
  rconSource?: string;
}

const NOT_FOUND_RE = /not_found|no such container/i;

/**
 * Whether a bridge `file_read` failure means the file does not exist: the structured `not_found`
 * code, or the OS "no such file or directory" text from older bridges (so an API rolled out ahead
 * of the bridge keeps deleting never-installed servers).
 */
function isFileNotFound(err: unknown): boolean {
  if (!(err instanceof BridgeError)) return false;
  if (err.code === 'not_found') return true;
  return err.code === 'runtime_error' && /no such file or directory/i.test(err.message);
}

/**
 * How long a delete claim stays valid before another call may take it over (a crashed run). Ten
 * minutes sit well above a normal teardown (a minute or two) and below the sum of the per-call
 * bridge budgets only in the pathological case. A takeover is safe because the teardown steps are
 * idempotent and every write that ends a run checks that the run still owns the claim.
 */
const DELETE_CLAIM_LEASE_MINUTES = 10;

/**
 * Thrown by {@link softDeleteServer} when another delete of the same server is running or has
 * already finished, so the caller must not start a second teardown.
 */
export class ServerDeleteConflictError extends Error {
  readonly statusCode = 409;

  constructor(serverId: string) {
    super(`server ${serverId} is already being deleted or has been deleted`);
    this.name = 'ServerDeleteConflictError';
  }
}

/**
 * Backs a server's configs up and tears it down, then soft-deletes the row.
 *
 * One delete per server at a time: the call first claims the row by setting `servers.deleting_at`
 * with a conditional UPDATE, then runs the teardown with no transaction open. A concurrent call (or
 * a call for a server that is already deleted) fails with {@link ServerDeleteConflictError} before
 * it touches anything. A failed teardown releases the claim; a claim older than
 * {@link DELETE_CLAIM_LEASE_MINUTES} belongs to a crashed run and is taken over. A retry after a run
 * that died midway reuses that run's deletion backup when the configs are already gone, so the
 * archive keeps pointing at the only copy.
 *
 * @throws {ServerDeleteConflictError} when another delete holds the server or it is already deleted.
 */
export async function softDeleteServer(
  ctx: DeleteContext,
  serverId: string,
): Promise<DeleteResult> {
  // The claim timestamp is read back as text: a JS Date would drop the microseconds and the
  // ownership checks below compare it for equality.
  const claimed = await ctx.db
    .update(servers)
    .set({ deletingAt: sql`now()` })
    .where(
      and(
        eq(servers.id, serverId),
        isNull(servers.deletedAt),
        or(
          isNull(servers.deletingAt),
          lt(servers.deletingAt, sql`now() - make_interval(mins => ${DELETE_CLAIM_LEASE_MINUTES})`),
        ),
      ),
    )
    .returning({ claimedAt: sql<string>`${servers.deletingAt}::text` });
  const claimedAt = claimed[0]?.claimedAt;
  if (!claimedAt) throw new ServerDeleteConflictError(serverId);
  const ownsClaim = sql`${servers.deletingAt} = ${claimedAt}::timestamptz`;

  try {
    return await teardownAndSoftDelete(ctx, serverId, ownsClaim);
  } catch (err) {
    try {
      await ctx.db
        .update(servers)
        .set({ deletingAt: null })
        .where(and(eq(servers.id, serverId), isNull(servers.deletedAt), ownsClaim));
    } catch (releaseErr) {
      ctx.log.warn({ serverId, err: releaseErr }, 'server-delete: could not release the claim');
    }
    throw err;
  }
}

async function teardownAndSoftDelete(
  ctx: DeleteContext,
  serverId: string,
  ownsClaim: SQL,
): Promise<DeleteResult> {
  const result: DeleteResult = {
    backup_marker_id: null,
    files_backed_up: 0,
    files_attempted: ALLOWED_CONFIG_FILES.length,
    container_removed: false,
    configs_dir_removed: false,
    saved_dir_removed: false,
    sidecar_dirs_removed: false,
    ufw_rules_removed: 0,
    sync_queue_removed: false,
    sync_outbox_cancelled: 0,
    errors: [],
  };

  // An external server (runtime='external') has nothing on this host: no
  // config tree to back up, no container, no data dirs, no UFW rules. Only
  // the row, its outbox and its Redis sync queue are torn down.
  const target = await ctx.db.query.servers.findFirst({
    where: eq(servers.id, serverId),
    columns: { runtime: true, deletedAt: true },
  });
  if (target?.deletedAt) throw new ServerDeleteConflictError(serverId);
  const external = target?.runtime === 'external';
  if (external) result.files_attempted = 0;

  let backupMarkerId: string | null = null;
  if (!external) {
    const configsDir = `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig`;
    type Backed = { filename: string; content: string; sha256: Buffer };
    const backed: Backed[] = [];
    const unreadable: Array<{ filename: string; error: string }> = [];
    for (const file of ALLOWED_CONFIG_FILES) {
      try {
        const { content } = await ctx.bridge.fileRead({ path: `${configsDir}/${file}` });
        const sha256 = createHash('sha256').update(content, 'utf8').digest();
        backed.push({ filename: file, content, sha256 });
      } catch (err) {
        if (isFileNotFound(err)) continue;
        unreadable.push({ filename: file, error: (err as Error).message });
      }
    }
    // Every existing file must reach config_versions before the configs dir is deleted: one unreadable
    // file (timeout, transport, the 10 MB fsx.MaxReadBytes cap) aborts the delete, since tearing down
    // would destroy its only copy. A not_found file has nothing to lose, so an all-missing set is the
    // never-installed case.
    if (unreadable.length > 0) {
      ctx.log.warn({ serverId, unreadable }, 'server-delete: config backup failed; aborting');
      const names = unreadable.map((u) => u.filename).join(', ');
      throw new Error(
        `cannot delete server ${serverId}: could not back up ${names} (read ${backed.length}/${ALLOWED_CONFIG_FILES.length}); fix the bridge error and retry — nothing was removed`,
      );
    }
    if (backed.length === 0) {
      // A run that died after its backup committed and before the row was soft-deleted leaves the
      // configs removed; its backup is then the only copy, so the retry keeps pointing at it.
      const [earlierBackup] = await ctx.db
        .select({ id: configVersions.id })
        .from(configVersions)
        .where(
          and(
            eq(configVersions.serverId, serverId),
            like(configVersions.message, `${DELETION_BACKUP_MARKER}%`),
          ),
        )
        .orderBy(desc(configVersions.createdAt))
        .limit(1);
      backupMarkerId = earlierBackup?.id ?? null;
      ctx.log.info(
        { serverId, earlierBackupId: backupMarkerId },
        'server-delete: configs dir missing — skipping backup',
      );
    }

    if (backed.length > 0) {
      await ctx.db.transaction(async (tx) => {
        const message = `${DELETION_BACKUP_MARKER} ${new Date().toISOString()}`;
        const inserts = await tx
          .insert(configVersions)
          .values(
            backed.map((b) => ({
              serverId,
              filename: b.filename,
              // The RCON password and the license key stay on disk only; `config_versions` is append-only and
              // readable with config:view.
              content: maskConfigSecrets(b.filename, b.content),
              sha256: b.sha256,
              authorPlayerId: ctx.actorPlayerId,
              authorLabel: ctx.actorLabel,
              authorIp: ctx.actorIp,
              message,
            })),
          )
          .returning({ id: configVersions.id });
        if (inserts.length > 0) backupMarkerId = inserts[0]?.id ?? null;
      });
    }
    result.backup_marker_id = backupMarkerId;
    result.files_backed_up = backed.length;

    const containerN = `squad-${serverId}`;
    try {
      await ctx.bridge.containerStop({ name: containerN, timeout_sec: 30 });
    } catch (err) {
      const msg = (err as Error).message;
      if (!NOT_FOUND_RE.test(msg)) {
        result.errors.push({ phase: 'container_stop', error: msg });
      }
    }
    try {
      await ctx.bridge.containerRm({ name: containerN });
      result.container_removed = true;
    } catch (err) {
      const msg = (err as Error).message;
      if (NOT_FOUND_RE.test(msg)) {
        result.container_removed = true;
      } else {
        result.errors.push({ phase: 'container_rm', error: msg });
      }
    }

    // Tear down the sidecar. It is best-effort: a missing or never-launched
    // sidecar must not block the server deletion, but any other failure is
    // recorded so the operator learns what was left behind.
    await removeSidecar(ctx.bridge, serverId, (err) => {
      result.errors.push({ phase: 'sidecar_rm', error: (err as Error).message });
    });
    // Its config dir holds the rendered config with the server's plaintext RCON
    // password, so it must not outlive the server.
    result.sidecar_dirs_removed = await purgeSidecarDir(ctx.bridge, serverId, (err) => {
      result.errors.push({ phase: 'sidecar_dir_delete', error: (err as Error).message });
    });

    try {
      const r = await ctx.bridge.directoryDelete({ path: `${PANEL_CONFIGS_ROOT}/${serverId}` });
      result.configs_dir_removed = r.removed;
    } catch (err) {
      result.errors.push({ phase: 'configs_dir_delete', error: (err as Error).message });
    }
    try {
      const r = await ctx.bridge.directoryDelete({ path: `${PANEL_SAVED_ROOT}/${serverId}` });
      result.saved_dir_removed = r.removed;
    } catch (err) {
      result.errors.push({ phase: 'saved_dir_delete', error: (err as Error).message });
    }

    const settings = await ctx.db.query.serverSettings.findFirst({
      where: eq(serverSettings.serverId, serverId),
    });
    if (settings) {
      const shortId = serverId.slice(0, 8);
      const rules: Array<{ port: number; proto: 'udp' | 'tcp'; comment: string }> = [
        { port: settings.gamePort, proto: 'udp', comment: `squad-game-${shortId}` },
        { port: settings.queryPort, proto: 'udp', comment: `squad-query-${shortId}` },
        { port: settings.beaconPort, proto: 'udp', comment: `squad-beacon-${shortId}` },
        { port: settings.rconPort, proto: 'tcp', comment: `squad-rcon-${shortId}` },
      ];
      for (const r of rules) {
        let removed = true;
        for (const from of r.proto === 'tcp'
          ? rconRuleSources(ctx.rconSource, settings.rconFirewallSource)
          : [undefined]) {
          try {
            await ctx.bridge.ufwRule({
              action: 'remove',
              port: r.port,
              proto: r.proto,
              comment: r.comment,
              ...(from && { from }),
            });
          } catch (err) {
            removed = false;
            result.errors.push({
              phase: `ufw_${r.proto}_${r.port}`,
              error: (err as Error).message,
            });
          }
        }
        if (removed) result.ufw_rules_removed++;
      }
    }
  }

  const removedAt = new Date();
  await ctx.db.transaction(async (tx) => {
    const finished = await tx
      .update(servers)
      .set({
        deletedAt: removedAt,
        deletingAt: null,
        // The container is already stopped and removed above; a deleted row must
        // not keep a live status or any consumer that forgets the `deleted_at`
        // filter would keep polling a server that no longer exists.
        status: 'stopped',
        deletedByPlayerId: ctx.actorPlayerId,
        deletionBackupMarkerId: backupMarkerId,
        updatedAt: removedAt,
      })
      .where(and(eq(servers.id, serverId), isNull(servers.deletedAt), ownsClaim))
      .returning({ id: servers.id });
    // Another run took the claim over after the lease ran out; leave the row to it.
    if (finished.length === 0) throw new ServerDeleteConflictError(serverId);

    const completed = await tx
      .update(adminsCfgSyncOutbox)
      .set({
        appliedAt: removedAt,
        reloadOutcome: 'server_removed',
        lastError: null,
      })
      .where(and(eq(adminsCfgSyncOutbox.serverId, serverId), isNull(adminsCfgSyncOutbox.appliedAt)))
      .returning({ id: adminsCfgSyncOutbox.id });
    await tx
      .update(adminsCfgSyncOutbox)
      .set({ relayedAt: removedAt })
      .where(
        and(eq(adminsCfgSyncOutbox.serverId, serverId), isNull(adminsCfgSyncOutbox.relayedAt)),
      );
    result.sync_outbox_cancelled = completed.length;
  });

  // Per-server Admins.cfg sync-queue cleanup, AFTER the soft-delete UPDATE so the outbox relay's
  // `deleted_at IS NULL` guard is already in effect. Best-effort: a Redis fault goes to
  // `result.errors` under `sync_queue_cleanup` and never aborts the delete.
  if (ctx.redis) {
    result.sync_queue_removed = true;
    const streamKey = `${ADMINS_CFG_SYNC_STREAM_PREFIX}${serverId}`;

    // (a) Destroy the consumer group. The idempotent no-op cases are swallowed:
    // a missing stream key (`requires the key to exist` / `no such key`) or a
    // missing group (`NOGROUP`) — both mean "never installed / already cleaned".
    try {
      await ctx.redis.xgroup('DESTROY', streamKey, ADMINS_CFG_SYNC_GROUP);
    } catch (err) {
      const msg = (err as Error).message;
      if (!/NOGROUP|no such key|requires the key to exist/i.test(msg)) {
        result.errors.push({ phase: 'sync_queue_cleanup', error: msg });
      }
    }

    try {
      await ctx.redis.unlink(streamKey);
    } catch (err) {
      result.errors.push({ phase: 'sync_queue_cleanup', error: (err as Error).message });
    }

    try {
      await ctx.redis.del(`${ADMINS_CFG_STATUS_KEY_PREFIX}${serverId}`);
    } catch (err) {
      result.errors.push({ phase: 'sync_queue_cleanup', error: (err as Error).message });
    }
  }

  return result;
}
