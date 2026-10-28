/** Versioned config writes (`config_versions` + bridge disk write) and the live reload push. */

import type { BridgeClient } from '@squad/bridge-client';
import {
  adminsCfgLockName,
  appendConfigVersion,
  configFileLockName,
  configVersionTip,
  type DatabaseClient,
  insertConfigVersion,
  withConfigWriteLock,
} from '@squad/db';
import { configVersions, serverCredentials, servers } from '@squad/db/schema';
import {
  type AllowedConfigFile,
  configFileClass,
  findManagedSegment,
  resolveRconHost,
  spliceManagedSegment,
} from '@squad/shared-config';
import { classifyRconReply } from '@squad/shared-types';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { isFileNotFoundError } from '../bridge-file-errors.js';
import {
  assertRconCredentialsUnchanged,
  maskConfigSecrets,
  unmaskRconPassword,
} from '../config-secrets.js';
import { decryptString, deserialize } from '../crypto.js';
import { directRconJournal } from '../rcon-journal.js';
import { rconSendOnce } from '../rcon-send.js';
import { sendRconCommandViaWorker } from '../rcon-worker-command.js';
import { configPath, hex, sha256 } from './common.js';

/**
 * Mode `Rcon.cfg` is written with: it holds the RCON password in plaintext, and
 * the ServerConfig directory is visible to the host and to other containers, so
 * "other" gets no access. `infrastructure/docker/squad-server-entrypoint.sh` re-owns the group
 * to Squad's gid and keeps 0640 on every container start, which is when Squad
 * reads this file. Every other config keeps the bridge default (0644).
 */
const RCON_CFG_FILE_MODE = 0o640;

/**
 * Builds the `file_atomic_write` params for one config file of a server: the path under the
 * panel's config root and the content, plus the owner/group-only mode for `Rcon.cfg` (see
 * {@link RCON_CFG_FILE_MODE}). Every panel write of a config file, the install seed included,
 * goes through it so the mode rule lives in one place.
 */
export function diskWrite(
  serverId: string,
  name: AllowedConfigFile,
  content: string,
): { path: string; content: string; mode?: number } {
  const path = configPath(serverId, name);
  return name === 'Rcon.cfg' ? { path, content, mode: RCON_CFG_FILE_MODE } : { path, content };
}

/**
 * Thrown by {@link writeVersion} when the server does not exist or is
 * soft-deleted: the bridge would recreate its config directory and the history row would land
 * on an archived server.
 */
export class ConfigServerNotFoundError extends Error {
  readonly statusCode = 404;

  constructor() {
    super('not_found');
    this.name = 'ConfigServerNotFoundError';
  }
}

/**
 * Thrown by {@link writeVersion} when `opts.baseSha256` no longer matches the
 * file on disk: someone else changed it after the caller read it.
 * Carries the digest now on disk so the caller can report it.
 */
export class ConfigStaleBaseError extends Error {
  readonly statusCode = 409;

  constructor(readonly currentSha256: string | null) {
    super('stale_base');
    this.name = 'ConfigStaleBaseError';
  }
}

/**
 * Thrown by {@link snapshotUnrecordedDisk} (so by {@link writeVersion} and the restore overlay)
 * when the on-disk file could not be read for a reason other than "file not found" (bridge
 * timeout, socket error, I/O error). Without the read the panel cannot tell whether the file
 * holds bytes no version records, so the write is refused instead of risking their loss. The
 * global error handler answers it `503`.
 */
export class ConfigDiskUnreadableError extends Error {
  readonly statusCode = 503;

  constructor(cause: unknown) {
    super('config_disk_unreadable', { cause });
    this.name = 'ConfigDiskUnreadableError';
  }
}

/** Options of {@link writeVersion}. */
export interface ConfigWriteOptions {
  /** Re-apply the content to the disk even when it equals the tip. */
  force?: boolean;
  /** Digest of the on-disk bytes the caller's content derives from (`null`: no file); see {@link writeVersion}. */
  baseSha256?: string | null;
  /**
   * The content comes from history: keep the panel-managed `//SQUAD-PANEL` segment that is on disk
   * (see {@link keepDiskManagedSegment}) instead of the stale one inside `content`.
   */
  preserveManagedSegment?: boolean;
}

/**
 * Takes `restored` (a historical file body) and swaps its panel-managed segment for the one on
 * `disk`, the only copy that is current: config-sync writes the segment straight to disk without a
 * history row. A disk without a segment (or without the file, `disk === null`) strips the restored
 * segment, because the panel never made it live; the next sync adds the current one.
 *
 * @returns the content to write and whether a segment of the disk was kept.
 */
export function keepDiskManagedSegment(
  restored: string,
  disk: string | null,
): { content: string; preserved: boolean } {
  const diskSegment = disk === null ? null : findManagedSegment(disk);
  if (diskSegment) {
    return { content: spliceManagedSegment(restored, diskSegment.segment), preserved: true };
  }
  const stale = findManagedSegment(restored);
  if (!stale) return { content: restored, preserved: false };
  const after = restored.slice(stale.end).replace(/^\r?\n/, '');
  return { content: restored.slice(0, stale.start) + after, preserved: false };
}

/**
 * Writes a new config version: dedups against the current tip by sha256, otherwise inserts a
 * `config_versions` row and persists the bytes via `bridge.fileAtomicWrite`, then best-effort
 * pushes the change live via `AdminReloadServerConfig`.
 *
 * Existence check, tip read, disk write and history insert run under a session-level advisory lock
 * on a reserved connection ({@link withConfigWriteLock}), per (server, file); `Admins.cfg` uses the
 * server-wide fence it shares with config-sync delivery. The lock excludes the transaction-level
 * holders of the same key, and no transaction is open while the bridge is called, so a slow bridge
 * cannot trip `idle_in_transaction_session_timeout`. The disk write precedes the history insert, so
 * a failed write leaves no row; a failed insert after a successful write leaves unrecorded disk
 * bytes, which the next write records through {@link snapshotUnrecordedDisk}. The reload runs
 * after the lock is released.
 *
 * When the content matches the DB tip no history row is inserted, but a drifted file (or
 * `opts.force`) is re-applied and the server reloaded, so a revert-to-tip repairs drift. Such a
 * response carries `unchanged: true` alongside `disk_repaired` and, when a write happened, the
 * `reload` outcome.
 *
 * `opts.preserveManagedSegment` (history restore of `Admins.cfg`) reads the disk inside the lock and
 * keeps its managed segment, see {@link keepDiskManagedSegment}; the response then carries
 * `managed_segment_preserved`. An unreadable disk refuses the write like the other pre-write reads.
 *
 * `opts.baseSha256` is the lost-update guard: the digest of the on-disk bytes the caller's content
 * was derived from, or `null` when the caller saw no file; it is compared inside the lock and the
 * loser gets {@link ConfigStaleBaseError} with nothing written. `undefined` skips the check. The
 * guard's own read distinguishes "file not found" (the file counts as absent, matching a `null`
 * base) from every other failure, which refuses the write as {@link ConfigDiskUnreadableError}
 * instead of guessing that the file is absent.
 *
 * `Rcon.cfg`: a masked `Password=` line is replaced with the panel's password before the disk
 * write, the history row keeps the masked rendering, and its `sha256` is the digest of the bytes
 * on disk. The resulting `Password=`/`Port=` must match `server_credentials`.
 *
 * Also used by the unban flow (`Bans.cfg`).
 *
 * @throws {ConfigServerNotFoundError} 404 when the server is unknown or deleted.
 * @throws {ConfigStaleBaseError} 409 when `opts.baseSha256` is not `undefined` and the file
 *   on disk no longer has that digest (or, for `null`, exists).
 * @throws {ConfigDiskUnreadableError} 503 when the pre-write read of the file fails for any reason
 *   other than "file not found"; nothing is written.
 * @throws {RconPasswordUnavailableError} 422 when a masked `Rcon.cfg` has no
 *   real password to fill in.
 * @throws {RconCredentialsManagedError} 422 when an `Rcon.cfg` write would move
 *   `Password=` or `Port=` away from `server_credentials`.
 */
export async function writeVersion(
  app: FastifyInstance,
  serverId: string,
  name: AllowedConfigFile,
  content: string,
  message: string | null,
  authorPlayerId: string | null,
  authorIp: string | null,
  opts?: ConfigWriteOptions,
) {
  // `content` may carry the masked RCON password (editor round-trip or masked history row). The
  // disk gets the real bytes and the sha describes them; the history row keeps the masked
  // rendering. Resolved before the lock: it reads other rows.
  let diskContent = content;
  if (name === 'Rcon.cfg') {
    diskContent = await unmaskRconPassword(app, serverId, content);
    await assertRconCredentialsUnchanged(app, serverId, diskContent);
  }
  const lockName =
    name === 'Admins.cfg' ? adminsCfgLockName(serverId) : configFileLockName(serverId, name);
  const { response, wroteDisk } = await withConfigWriteLock(app.db, lockName, () =>
    persistVersion(
      app,
      app.db,
      serverId,
      name,
      diskContent,
      message,
      authorPlayerId,
      authorIp,
      opts,
    ),
  );
  if (!wroteDisk) return response;

  // Only hot-reload files (Admins/RemoteAdminListHosts) are pushed live; `rotation` files (including
  // Bans/RemoteBanListHosts) apply on the next match and `requires_restart` files need a restart, so the UI surfaces
  // `not_hot_reload` instead. Best-effort: skipped when the server isn't running or has no RCON
  // credentials, and the outcome is returned.
  const reload: ReloadOutcome =
    configFileClass(name) === 'hot_reload'
      ? await reloadServerConfig(app, serverId)
      : { applied: false, reason: 'not_hot_reload' };
  return { ...response, reload };
}

/**
 * Keeps the invariant that a panel write never replaces on-disk bytes whose sha256 is not already
 * in `config_versions` for that file. Files with an external writer (the game appends to
 * `Bans.cfg` on every `AdminBan`) or hand edits leave bytes the panel never recorded; without this
 * snapshot a revert, reset, restore, conscious overwrite or unban would destroy them with no way
 * back. The snapshot is appended as a `system` version before the incoming content, inside the
 * file lock the caller holds.
 *
 * Nothing is recorded when the file is missing (the bridge answers `not_found`), when the incoming
 * content equals the disk, or when some version already holds the disk bytes. A read that fails
 * for any other reason is not "missing": the caller's write must not proceed on bytes that could
 * not be inspected, so it is thrown as {@link ConfigDiskUnreadableError}.
 *
 * Exported for the other panel writers that replace a config file outside {@link writeVersion}
 * (the archive overlay in `restoreConfigsFromArchive`).
 *
 * @throws {ConfigDiskUnreadableError} when the on-disk read fails and the file is not simply absent.
 */
export async function snapshotUnrecordedDisk(
  bridge: Pick<BridgeClient, 'fileRead'>,
  db: Pick<DatabaseClient, 'select' | 'insert'>,
  input: {
    serverId: string;
    name: AllowedConfigFile;
    incomingSha: Buffer;
    authorPlayerId: string | null;
    authorIp: string | null;
  },
): Promise<void> {
  let onDisk: string;
  try {
    onDisk = (await bridge.fileRead({ path: configPath(input.serverId, input.name) })).content;
  } catch (err) {
    if (isFileNotFoundError(err)) return;
    throw new ConfigDiskUnreadableError(err);
  }
  const diskSha = sha256(onDisk);
  if (diskSha.equals(input.incomingSha)) return;

  const [known] = await db
    .select({ id: configVersions.id })
    .from(configVersions)
    .where(
      and(
        eq(configVersions.serverId, input.serverId),
        eq(configVersions.filename, input.name),
        eq(configVersions.sha256, diskSha),
      ),
    )
    .limit(1);
  if (known) return;

  await appendConfigVersion(db, {
    serverId: input.serverId,
    name: input.name,
    content: maskConfigSecrets(input.name, onDisk),
    sha256: diskSha,
    authorPlayerId: input.authorPlayerId,
    authorLabel: 'system',
    authorIp: input.authorIp,
    message: 'snapshot of out-of-band disk content before overwrite',
  });
}

async function persistVersion(
  app: FastifyInstance,
  db: Pick<DatabaseClient, 'select' | 'insert'>,
  serverId: string,
  name: AllowedConfigFile,
  incomingContent: string,
  message: string | null,
  authorPlayerId: string | null,
  authorIp: string | null,
  opts?: ConfigWriteOptions,
) {
  const live = await db
    .select({ id: servers.id })
    .from(servers)
    .where(and(eq(servers.id, serverId), isNull(servers.deletedAt)))
    .limit(1);
  if (live.length === 0) throw new ConfigServerNotFoundError();
  let diskContent = incomingContent;

  if (opts?.baseSha256 !== undefined) {
    let diskSha256: string | null = null;
    try {
      const onDisk = await app.bridge.fileRead({ path: configPath(serverId, name) });
      diskSha256 = hex(sha256(onDisk.content));
    } catch (err) {
      if (!isFileNotFoundError(err)) throw new ConfigDiskUnreadableError(err);
    }
    if (diskSha256 !== opts.baseSha256) throw new ConfigStaleBaseError(diskSha256);
  }

  let managedSegmentPreserved: boolean | undefined;
  if (opts?.preserveManagedSegment) {
    let onDisk: string | null = null;
    try {
      onDisk = (await app.bridge.fileRead({ path: configPath(serverId, name) })).content;
    } catch (err) {
      if (!isFileNotFoundError(err)) throw new ConfigDiskUnreadableError(err);
    }
    const kept = keepDiskManagedSegment(diskContent, onDisk);
    diskContent = kept.content;
    managedSegmentPreserved = kept.preserved;
  }
  const preservedField =
    managedSegmentPreserved === undefined
      ? {}
      : { managed_segment_preserved: managedSegmentPreserved };

  const newSha = sha256(diskContent);
  await snapshotUnrecordedDisk(app.bridge, db, {
    serverId,
    name,
    incomingSha: newSha,
    authorPlayerId,
    authorIp,
  });
  const tip = await configVersionTip(db, serverId, name);
  if (tip?.sha256.equals(newSha)) {
    // No new history row, but the disk may have drifted out-of-band while the DB tip stayed put; a
    // revert to the tip must converge it. Repair only if the bytes differ (or on force); a failing
    // read counts as 'disk unknown' and is repaired by writing, so it never turns into a 500.
    let diskInSync = false;
    try {
      const onDisk = await app.bridge.fileRead({ path: configPath(serverId, name) });
      diskInSync = sha256(onDisk.content).equals(newSha);
    } catch {
      diskInSync = false;
    }
    const wroteDisk = Boolean(opts?.force) || !diskInSync;
    if (wroteDisk) {
      await app.bridge.fileAtomicWrite(diskWrite(serverId, name, diskContent));
    }
    return {
      wroteDisk,
      response: {
        ok: true,
        unchanged: true,
        disk_repaired: !diskInSync,
        previous_sha256: hex(tip.sha256),
        sha256: hex(newSha),
        behavior: configFileClass(name),
        ...preservedField,
      },
    };
  }
  await app.bridge.fileAtomicWrite(diskWrite(serverId, name, diskContent));
  const inserted = await insertConfigVersion(
    db,
    {
      serverId,
      name,
      content: maskConfigSecrets(name, diskContent),
      sha256: newSha,
      authorPlayerId,
      authorLabel: 'system',
      authorIp,
      message,
    },
    tip?.id ?? null,
  );
  return {
    wroteDisk: true,
    response: {
      ok: true,
      unchanged: false,
      version_id: inserted.versionId,
      previous_sha256: hex(tip?.sha256 ?? null),
      sha256: hex(newSha),
      created_at: inserted.createdAt,
      behavior: configFileClass(name),
      ...preservedField,
    },
  };
}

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
 * Exported so POST /restore can trigger the same push. Never throws — a
 * failing reload is not a failed write.
 */
async function reloadServerConfig(app: FastifyInstance, serverId: string): Promise<ReloadOutcome> {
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
