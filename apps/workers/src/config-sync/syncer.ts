import type { BridgeClient } from '@squad/bridge-client';
import {
  type AdminsCfgSyncTransaction,
  auditLog,
  type DatabaseClient,
  shouldSkipAdminsCfgWrite,
  withAdminsCfgServerLock,
} from '@squad/db';
import { isAdminsCfgSafeRoleName } from '@squad/shared-config/admins-config';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { type AuditEntry, appendWorkerAuditInSavepoint } from './audit.js';
import { snapshotRolesAndAdmins } from './db-snapshot.js';
import { type AdminsCfgReloadOutcome, requestAdminsCfgReload } from './rcon-reload.js';
import {
  buildManagedSegment,
  findManagedSegment,
  hashSegment,
  spliceManagedSegment,
} from './segment.js';

export const ADMINS_CFG_STATUS_KEY_PREFIX = 'admins-cfg:status:';
const ADMINS_CFG_STATUS_TTL_SECONDS = 86_400;

interface SyncStatus {
  state: 'unknown' | 'in_sync' | 'drift' | 'unreachable' | 'syncing';
  last_synced_at: string | null;
  last_segment_hash: string | null;
  last_db_hash: string | null;
  groups_count?: number;
  admins_count?: number;
  error?: string | null;
  attempts?: number;
  /** ISO timestamp when this server first transitioned to `unreachable`
   *  in the current outage window. Cleared on the next successful sync.
   *  Spec §2.7.7 — UI shows a "X hours unreachable" alert when this is
   *  more than 1 hour ago. */
  unreachable_since?: string | null;
}

export interface SyncResult {
  serverId: string;
  /**
   * `skipped`: the server pulls the panel's admin list (`servers.admins_via_remote_list` and a
   * recent fetch of a token bound to it) and its managed segment is already empty, so nothing was
   * written. The first sync that finds a non-empty segment empties it and reports `wrote`.
   */
  state: 'wrote' | 'in_sync' | 'unreachable' | 'drift' | 'skipped';
  expectedHash: string;
  actualHash: string | null;
  groupsCount: number;
  adminsCount: number;
  error?: string;
  /** Legacy best-effort RCON outcome. Correlated outbox delivery confirms RCON
   *  in `delivery.ts`, so this is absent there even after a successful write. */
  reload?: AdminsCfgReloadOutcome | undefined;
}

/**
 * The managed segment with no groups and no admins: what a server that pulls the panel's admin
 * list keeps in `Admins.cfg`, so nothing the list revokes is still granted by the local file.
 */
const EMPTY_MANAGED_SEGMENT = buildManagedSegment({ roles: [], admins: [] });

/**
 * Whether the newest write of the server's managed segment was the cleanup of a server that pulls
 * the admin list (`context.cleanup = 'remote_list'` on its `admins_cfg.synced` audit row). While
 * that holds, the segment in the file is empty because the panel emptied it, not because someone
 * edited it, so it is the panel's to refill once the server stops pulling. Any later write
 * (a normal sync, a forced one, the refill itself) ends it.
 */
async function lastWriteWasRemoteListCleanup(
  db: AdminsCfgSyncTransaction,
  serverId: string,
): Promise<boolean> {
  const [latest] = await db
    .select({ context: auditLog.context })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.targetType, 'server'),
        eq(auditLog.targetId, serverId),
        inArray(auditLog.actionType, ['admins_cfg.synced', 'admins_cfg.force_synced']),
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(1);
  return (latest?.context as { cleanup?: unknown } | undefined)?.cleanup === 'remote_list';
}

export function adminsCfgPath(serverId: string): string {
  return `/var/lib/squad-panel/configs/${serverId}/ServerConfig/Admins.cfg`;
}

async function readPreviousStatus(redis: Redis, serverId: string): Promise<SyncStatus | null> {
  const raw = await redis.get(`${ADMINS_CFG_STATUS_KEY_PREFIX}${serverId}`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SyncStatus;
  } catch {
    return null;
  }
}

async function publishStatus(redis: Redis, serverId: string, status: SyncStatus): Promise<void> {
  // §2.7.7 — keep `unreachable_since` for the whole outage so the UI can
  // compute its duration. Every attempt first publishes `syncing`, so that
  // intermediate state carries the outage start forward instead of ending it
  // (#871); only a completed check (`in_sync`, `drift`, `unknown`) clears it.
  const next: SyncStatus = { ...status };
  if (status.state === 'unreachable' || status.state === 'syncing') {
    if (!next.unreachable_since) {
      const prev = await readPreviousStatus(redis, serverId);
      next.unreachable_since =
        prev?.unreachable_since ??
        (status.state === 'unreachable' ? new Date().toISOString() : null);
    }
  } else {
    next.unreachable_since = null;
  }
  await redis.set(
    `${ADMINS_CFG_STATUS_KEY_PREFIX}${serverId}`,
    JSON.stringify(next),
    'EX',
    ADMINS_CFG_STATUS_TTL_SECONDS,
  );
}

export interface SyncContext {
  db: DatabaseClient;
  redis: Redis;
  bridge: BridgeClient;
  log: Logger;
}

type LockedSyncContext = Omit<SyncContext, 'db'> & {
  db: AdminsCfgSyncTransaction;
  /** Audit rows of this lease, appended by {@link withAdminsCfgSyncLease} just before COMMIT. */
  pendingAudit: AuditEntry[];
};

export interface AdminsCfgServerLease {
  db: AdminsCfgSyncTransaction;
  /** Reconciles the file; its audit rows are written only when the lease work returns. */
  sync(opts: SyncOptions): Promise<SyncResult>;
}

export interface SyncOptions {
  reason: string;
  actorPlayerId: string | null;
  forceWrite?: boolean;
  /** Explicit delivery intent; omitted keeps compatibility with old drift events. */
  mode?: 'active' | 'passive';
  /** Correlated delivery waits for an exact RCON result outside the file syncer. */
  requestReload?: boolean;
}

/**
 * Reconcile a single server's Admins.cfg against the DB-derived managed
 * segment. Idempotent. A server that pulls the panel's admin list instead
 * (see {@link shouldSkipAdminsCfgWrite}) no longer gets the segment written, but Squad merges
 * the local file with the remote list, so a segment left over from before the switch would keep
 * granting rights the list has revoked: the first sync that finds a non-empty segment writes it
 * empty (one cleanup write, result `wrote`), every later one finds it empty and reports
 * `skipped` without writing. The status key reads `unknown` in both cases, so no stale drift
 * banner outlives the switch. When the server stops pulling (the pull evidence lapses), the
 * segment cleared by that cleanup would leave the game with neither the list nor the local
 * entries, so the next passive sweep writes it back (see `refillsCleanedSegment`; audit
 * `context.restored = 'remote_list_lapsed'`). A role with Squad permissions that
 * `isAdminsCfgSafeRoleName` rejects (reserved `ClanPriority`, or a name that would alter the
 * file's syntax) is left out of the segment; every sync logs a warning naming such roles. Reads via
 * bridge.fileRead, splices the segment,
 * writes atomically via bridge.fileAtomicWrite only if the hash differs
 * (or forceWrite=true). Publishes status to Redis. On success, queues the
 * audit_log row `admins_cfg.synced` (or `admins_cfg.force_synced`), and on a
 * failed read or write `admins_cfg.sync_failed`, in `ctx.pendingAudit`; the
 * lease appends them as the last statements of its transaction.
 */
async function syncServerAdminsCfgLocked(
  ctx: LockedSyncContext,
  serverId: string,
  opts: SyncOptions,
): Promise<SyncResult> {
  const { db, redis, bridge, log, pendingAudit } = ctx;
  const path = adminsCfgPath(serverId);
  await publishStatus(redis, serverId, {
    state: 'syncing',
    last_synced_at: null,
    last_segment_hash: null,
    last_db_hash: null,
  });

  const snapshot = await snapshotRolesAndAdmins(db);
  const generated = buildManagedSegment(snapshot);
  const unwrittenRoles = snapshot.roles
    .filter((role) => role.squadPermissions.length > 0 && !isAdminsCfgSafeRoleName(role.name))
    .map((role) => role.name);
  if (unwrittenRoles.length > 0) {
    log.warn(
      { serverId, roles: unwrittenRoles },
      'roles with Squad permissions are left out of Admins.cfg (reserved or unsafe name): their holders lose in-game access until the roles are renamed',
    );
  }
  const pulledList = await shouldSkipAdminsCfgWrite(db, serverId, new Date());
  const target = pulledList ? EMPTY_MANAGED_SEGMENT : generated;
  const result = (
    state: SyncResult['state'],
    actualHash: string | null,
    extra: Pick<SyncResult, 'error' | 'reload'> = {},
  ): SyncResult => ({
    serverId,
    state,
    expectedHash: generated.hash,
    actualHash,
    groupsCount: generated.groupsCount,
    adminsCount: generated.adminsCount,
    ...extra,
  });

  let original: string;
  try {
    const file = await bridge.fileRead({ path });
    original = file.content ?? '';
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (
      e.code === 'not_found' ||
      e.code === 'no_such_file' ||
      e.message?.toLowerCase().includes('no such file') ||
      e.message?.toLowerCase().includes('not_found')
    ) {
      original = '';
    } else {
      const msg = e.message ?? String(err);
      log.warn({ serverId, err: msg }, 'admins.cfg read failed');
      await publishStatus(redis, serverId, {
        state: 'unreachable',
        last_synced_at: null,
        last_segment_hash: null,
        last_db_hash: generated.hash,
        error: msg,
      });
      // Spec §2.7.7 — "audit пишет failed sync attempts".
      pendingAudit.push({
        actorPlayerId: opts.actorPlayerId,
        actionType: 'admins_cfg.sync_failed',
        targetType: 'server',
        targetId: serverId,
        before: null,
        after: null,
        context: {
          reason: opts.reason,
          phase: 'file_read',
          error: msg,
          groups_count: generated.groupsCount,
          admins_count: generated.adminsCount,
        },
      });
      return result('unreachable', null, { error: msg });
    }
  }

  const located = findManagedSegment(original);
  const currentHash = located ? hashSegment(located.segment) : null;
  const newContent = spliceManagedSegment(original, target.body);

  // A server that pulls the list has no segment to keep in sync, only a leftover to clear.
  const hasDrift = pulledList
    ? located !== null && currentHash !== target.hash
    : currentHash !== target.hash;
  const isPassiveCheck =
    opts.mode === 'passive' || (opts.mode === undefined && opts.reason === 'drift_check');
  // A server that stopped pulling after the cleanup emptied its segment has neither the list nor
  // the local entries; the passive sweep refills the segment instead of waiting for a role event
  // or a forced sync. A segment emptied by hand, or any other drift, is not covered.
  const refillsCleanedSegment =
    !pulledList &&
    isPassiveCheck &&
    located !== null &&
    currentHash === EMPTY_MANAGED_SEGMENT.hash &&
    generated.hash !== EMPTY_MANAGED_SEGMENT.hash &&
    (await lastWriteWasRemoteListCleanup(db, serverId));
  // Passive sweeps detect drift but do NOT auto-correct — the spec
  // (§2.7.6) wants the operator to be alerted with a Force-sync button
  // rather than have the worker silently overwrite manual edits. Active
  // mutations (role.update, player.role.assign, …) and explicit
  // force_sync requests still write. Two exceptions write on a passive sweep too: a server that
  // pulls the list, whose leftover segment is cleared whenever it is found (`pulledList`), and
  // the refill of a segment that the cleanup emptied (`refillsCleanedSegment`).
  const needsWrite = pulledList
    ? hasDrift
    : opts.forceWrite || (!isPassiveCheck && hasDrift) || refillsCleanedSegment;

  if (!needsWrite) {
    if (pulledList) {
      await publishStatus(redis, serverId, {
        state: 'unknown',
        last_synced_at: null,
        last_segment_hash: currentHash,
        last_db_hash: generated.hash,
        groups_count: generated.groupsCount,
        admins_count: generated.adminsCount,
      });
      log.info(
        { serverId, reason: opts.reason },
        'admins.cfg write skipped: server pulls the list',
      );
      return result('skipped', currentHash);
    }
    if (hasDrift) {
      // Drift — file's managed segment diverges from the DB. Surface it
      // in the UI banner; do not write.
      await publishStatus(redis, serverId, {
        state: 'drift',
        last_synced_at: null,
        last_segment_hash: currentHash,
        last_db_hash: generated.hash,
        groups_count: generated.groupsCount,
        admins_count: generated.adminsCount,
      });
      log.warn(
        { serverId, expected: generated.hash, actual: currentHash },
        'admins.cfg drift detected — awaiting force-sync',
      );
      return result('drift', currentHash);
    }
    await publishStatus(redis, serverId, {
      state: 'in_sync',
      last_synced_at: new Date().toISOString(),
      last_segment_hash: generated.hash,
      last_db_hash: generated.hash,
      groups_count: generated.groupsCount,
      admins_count: generated.adminsCount,
    });
    return result('in_sync', currentHash);
  }

  try {
    await bridge.fileAtomicWrite({ path, content: newContent });
  } catch (err) {
    const msg = (err as Error).message;
    log.warn({ serverId, err: msg }, 'admins.cfg atomic write failed');
    await publishStatus(redis, serverId, {
      state: 'unreachable',
      last_synced_at: null,
      last_segment_hash: currentHash,
      last_db_hash: generated.hash,
      error: msg,
    });
    pendingAudit.push({
      actorPlayerId: opts.actorPlayerId,
      actionType: 'admins_cfg.sync_failed',
      targetType: 'server',
      targetId: serverId,
      before: { segment_hash: currentHash },
      after: null,
      context: {
        reason: opts.reason,
        phase: 'file_atomic_write',
        error: msg,
        groups_count: generated.groupsCount,
        admins_count: generated.adminsCount,
      },
    });
    return result('unreachable', currentHash, { error: msg });
  }

  await publishStatus(redis, serverId, {
    state: pulledList ? 'unknown' : 'in_sync',
    last_synced_at: pulledList ? null : new Date().toISOString(),
    last_segment_hash: target.hash,
    last_db_hash: generated.hash,
    groups_count: generated.groupsCount,
    admins_count: generated.adminsCount,
  });
  if (pulledList) {
    log.info(
      { serverId, reason: opts.reason },
      'admins.cfg managed segment emptied: server pulls the list',
    );
  }

  // Legacy events request the original best-effort reload here. New outbox
  // delivery defers it to delivery.ts, which waits for the exact result before
  // persisting applied_at.
  const reload =
    opts.requestReload === false ? undefined : await requestAdminsCfgReload(redis, serverId, log);

  pendingAudit.push({
    actorPlayerId: opts.actorPlayerId,
    actionType: opts.forceWrite ? 'admins_cfg.force_synced' : 'admins_cfg.synced',
    targetType: 'server',
    targetId: serverId,
    before: { segment_hash: currentHash },
    after: { segment_hash: target.hash },
    context: {
      reason: opts.reason,
      groups_count: generated.groupsCount,
      admins_count: generated.adminsCount,
      ...(pulledList ? { cleanup: 'remote_list' } : {}),
      ...(refillsCleanedSegment ? { restored: 'remote_list_lapsed' } : {}),
      ...(reload ? { reload } : {}),
    },
  });

  return result('wrote', currentHash, { reload });
}

/**
 * Hold the cross-process, per-server fence for every Admins.cfg observation and
 * side effect. The transaction deliberately remains open across bridge/RCON
 * I/O: releasing it before the atomic write or durable terminal state would
 * let a reclaimed or newer delivery publish an older snapshot last.
 *
 * Audit rows queued by `lease.sync` are appended only after `work` has
 * returned, as the last statements before COMMIT: the audit trigger takes the
 * panel-wide audit chain lock until COMMIT, so appending earlier would make
 * every other audit writer wait out the RCON reload confirmation in
 * `delivery.ts`. They still commit atomically with the outbox state `work`
 * wrote; if `work` throws, nothing is appended and the transaction rolls back.
 *
 * Each row goes through its own SAVEPOINT and a failure is logged, not thrown:
 * the file is already written, and losing the delivery result over an audit
 * row would only make the next attempt find the file in sync and skip the row
 * anyway.
 */
export async function withAdminsCfgSyncLease<T>(
  ctx: SyncContext,
  serverId: string,
  work: (lease: AdminsCfgServerLease) => Promise<T>,
): Promise<T> {
  return withAdminsCfgServerLock(ctx.db, serverId, async (tx) => {
    const lockedCtx: LockedSyncContext = { ...ctx, db: tx, pendingAudit: [] };
    const result = await work({
      db: tx,
      sync: (opts) => syncServerAdminsCfgLocked(lockedCtx, serverId, opts),
    });
    for (const entry of lockedCtx.pendingAudit) {
      try {
        await appendWorkerAuditInSavepoint(tx, entry);
      } catch (err) {
        ctx.log.error({ serverId, err: (err as Error).message }, 'audit append failed (non-fatal)');
      }
    }
    return result;
  });
}

export async function syncServerAdminsCfg(
  ctx: SyncContext,
  serverId: string,
  opts: SyncOptions,
): Promise<SyncResult> {
  return withAdminsCfgSyncLease(ctx, serverId, (lease) => lease.sync(opts));
}
