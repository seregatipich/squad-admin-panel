import { createHash } from 'node:crypto';
import type { BridgeClient } from '@squad/bridge-client';
import {
  type AdminsCfgSyncTransaction,
  appendConfigVersion,
  type DatabaseClient,
  withAdminsCfgServerLock,
  withConfigFileLock,
} from '@squad/db';
import { configVersions, servers } from '@squad/db/schema';
import { ALLOWED_CONFIG_FILES, PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, asc, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { ConfigServerNotFoundError, snapshotUnrecordedDisk } from './server-configs/write.js';

/**
 * Files never overlaid from an archive: `Rcon.cfg` is rebuilt from the new server's own credentials
 * at install, and `License.cfg` is rendered only by `syncLicenseCfg`; restoring it would bypass that
 * store, and legacy backup rows hold the old server's license key in plaintext.
 */
const SKIPPED_FILES = new Set<string>(['License.cfg', 'Rcon.cfg']);

export interface RestoreConfigsResult {
  archive_server_id: string;
  files_restored: number;
  files_skipped: string[];
  files_missing: string[];
  config_version_ids: string[];
  errors: Array<{ file: string; error: string }>;
}

export interface RestoreContext {
  db: DatabaseClient;
  bridge: Pick<BridgeClient, 'fileAtomicWrite' | 'fileRead'>;
  log: Pick<FastifyBaseLogger, 'warn' | 'info' | 'error' | 'debug'>;
  actorPlayerId: string | null;
  actorIp: string | null;
  actorLabel: string;
}

/**
 * Selects exactly the `config_versions` rows `softDeleteServer` wrote as the
 * server's deletion backup: the batch that shares the message and `created_at`
 * of `servers.deletion_backup_marker_id` (one multi-row INSERT, so one
 * transaction timestamp). Matching on the `deletion-backup-marker` message
 * prefix alone is not enough — any config:edit user can choose that message
 * for an ordinary version. A server without a marker has no backup.
 *
 * Use in a query `FROM config_versions` (the outer columns are referenced by
 * table name, so the subquery cannot rebind them).
 *
 * @param serverId - The archived server.
 * @param markerId - Its `servers.deletion_backup_marker_id`.
 */
export function deletionBackupRows(serverId: string, markerId: string | null): SQL {
  if (!markerId) return sql`false`;
  return and(
    eq(configVersions.serverId, serverId),
    sql`(config_versions.message, config_versions.created_at) = (
      SELECT marker.message, marker.created_at
      FROM config_versions marker
      WHERE marker.id = ${markerId} AND marker.server_id = ${serverId}
    )`,
  ) as SQL;
}

/**
 * Overlays an archived server's deletion backup onto `newServerId`'s
 * ServerConfig directory (except {@link SKIPPED_FILES}), recording a
 * `config_versions` row per restored file.
 *
 * Each file is replaced under the same per-file lock as every other panel config write, and
 * `snapshotUnrecordedDisk` first keeps any on-disk bytes no version holds (for example `Bans.cfg`
 * lines the game appended to a server that already runs) as a `system` version, so the overlay
 * never destroys unrecorded content. The restore itself is not refused: loading an archived ban
 * list into a new server is its purpose.
 */
export async function restoreConfigsFromArchive(
  ctx: RestoreContext,
  newServerId: string,
  archiveServerId: string,
): Promise<RestoreConfigsResult> {
  const archive = await ctx.db.query.servers.findFirst({
    columns: { deletionBackupMarkerId: true },
    where: eq(servers.id, archiveServerId),
  });
  const allBackup = await ctx.db
    .select()
    .from(configVersions)
    .where(deletionBackupRows(archiveServerId, archive?.deletionBackupMarkerId ?? null))
    .orderBy(asc(configVersions.createdAt));

  const byFile = new Map<string, (typeof allBackup)[number]>();
  for (const row of allBackup) byFile.set(row.filename, row);

  const result: RestoreConfigsResult = {
    archive_server_id: archiveServerId,
    files_restored: 0,
    files_skipped: [],
    files_missing: [],
    config_version_ids: [],
    errors: [],
  };

  const destDir = `${PANEL_CONFIGS_ROOT}/${newServerId}/ServerConfig`;
  const ts = new Date().toISOString();
  const message = `restored from server ${archiveServerId} backup ${ts}`;

  for (const filename of ALLOWED_CONFIG_FILES) {
    if (SKIPPED_FILES.has(filename)) {
      result.files_skipped.push(filename);
      continue;
    }
    const backup = byFile.get(filename);
    if (!backup) {
      result.files_missing.push(filename);
      continue;
    }
    const path = `${destDir}/${filename}`;
    try {
      const restoreFile = async (tx: AdminsCfgSyncTransaction) => {
        const live = await tx
          .select({ id: servers.id })
          .from(servers)
          .where(and(eq(servers.id, newServerId), isNull(servers.deletedAt)))
          .limit(1);
        if (live.length === 0) throw new ConfigServerNotFoundError();
        const sha256 = createHash('sha256').update(backup.content, 'utf8').digest();
        await snapshotUnrecordedDisk(ctx.bridge, tx, {
          serverId: newServerId,
          name: filename,
          incomingSha: sha256,
          authorPlayerId: ctx.actorPlayerId,
          authorIp: ctx.actorIp,
        });
        const appended = await appendConfigVersion(tx, {
          serverId: newServerId,
          name: filename,
          content: backup.content,
          sha256,
          authorPlayerId: ctx.actorPlayerId,
          authorLabel: ctx.actorLabel,
          authorIp: ctx.actorIp,
          message,
        });
        await ctx.bridge.fileAtomicWrite({ path, content: backup.content });
        return appended;
      };
      const inserted =
        filename === 'Admins.cfg'
          ? await withAdminsCfgServerLock(ctx.db, newServerId, restoreFile)
          : await withConfigFileLock(ctx.db, newServerId, filename, restoreFile);
      if (!inserted.unchanged) result.config_version_ids.push(inserted.versionId);
      result.files_restored++;
    } catch (err) {
      result.errors.push({ file: filename, error: (err as Error).message });
    }
  }
  return result;
}
