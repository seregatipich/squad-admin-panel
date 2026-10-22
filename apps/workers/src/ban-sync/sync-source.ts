import type { DatabaseClient } from '@squad/db';
import { externalBanSources, externalBans } from '@squad/db/schema';
import type { Diag } from '@squad/diag';
import { decryptString, deserializeBlob, loadEncryptionKey } from '@squad/shared-config';
import { EXTERNAL_BAN_CACHE_VERSION_KEY, errorMessage } from '@squad/shared-types';
import { eq } from 'drizzle-orm';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import { parseBanList } from './adapters/index.js';
import { raiseBanSyncFailureAlert } from './alerts.js';
import { buildBansyncEnvelope, persistAndPublish } from './events.js';
import { type FetchBanListResult, fetchBanList } from './fetch-source.js';
import { applyMergePlan, type ExistingBanRow, type MergePlan, planMerge } from './merge.js';

/** How many rejected records one sync names in its warn log; the rest are only counted. */
const MAX_LOGGED_REJECTIONS = 5;

/** The failure-streak threshold at which one AUTO-3 alert is raised (see raiseBanSyncFailureAlert). */
export const ALERT_CONSECUTIVE_FAILURE_THRESHOLD = 3;

/**
 * A sync may revoke at most this share of a source's active bans in one pass
 * once it would revoke at least {@link MASS_REVOKE_MIN_ROWS} of them.
 */
const MASS_REVOKE_MAX_RATIO = 0.5;

/** Below this many revocations a sync is never treated as a mass revoke. */
export const MASS_REVOKE_MIN_ROWS = 50;

/**
 * Refuses a merge plan that looks like a broken source rather than real
 * unbans: an empty list while the source still has active bans, or one sync
 * revoking more than {@link MASS_REVOKE_MAX_RATIO} of them (and at least
 * {@link MASS_REVOKE_MIN_ROWS}). A wrong `list_path`, an emptied export or a
 * changed timestamp format all look like that, and applying them would lift
 * every ban the source holds while recording the sync as `ok`.
 *
 * An operator who knows the list really shrank opts the source out with
 * `parser_config.allow_mass_revoke = true` (see {@link isMassRevokeAllowed});
 * the guard then lets every plan through.
 *
 * @throws Error describing the refused plan; the caller records it as a sync
 *   failure, so the source's failure streak and the AUTO-3 alert pick it up.
 */
function assertNoMassRevoke(
  existing: readonly ExistingBanRow[],
  incomingCount: number,
  plan: MergePlan,
  allowMassRevoke: boolean,
): void {
  if (allowMassRevoke) return;
  const activeCount = existing.filter((row) => row.revokedAt === null).length;
  const revokeCount = plan.toRevokeIds.length;
  if (incomingCount === 0 && activeCount > 0) {
    throw new Error(
      `refusing to apply: the source returned no bans while ${activeCount} are active`,
    );
  }
  if (revokeCount >= MASS_REVOKE_MIN_ROWS && revokeCount > activeCount * MASS_REVOKE_MAX_RATIO) {
    throw new Error(
      `refusing to apply: the sync would revoke ${revokeCount} of ${activeCount} active bans`,
    );
  }
}

/**
 * Whether the source's `parser_config` carries the operator's explicit
 * `allow_mass_revoke: true` opt-out of the mass-revoke guard. Anything but the
 * boolean `true` keeps the guard on.
 */
function isMassRevokeAllowed(parserConfig: Record<string, unknown>): boolean {
  return parserConfig.allow_mass_revoke === true;
}

export interface SyncSourceInput {
  id: string;
  name: string;
  url: string;
  format: string;
  authHeaderEncrypted: Buffer | null;
  parserConfig: Record<string, unknown>;
  consecutiveFailures: number;
}

export interface SyncReport {
  ok: boolean;
  added: number;
  updated: number;
  revoked: number;
  skipped: number;
  durationMs: number;
  bytes: number;
  error?: string;
}

export interface SyncSourceDeps {
  now?: () => Date;
  decryptAuthHeader: (blob: Buffer) => string;
  fetchBanList: (url: string, authHeader: string | null) => Promise<FetchBanListResult>;
  loadExistingBans: (sourceId: string) => Promise<ExistingBanRow[]>;
  applyMergePlan: (
    sourceId: string,
    plan: ReturnType<typeof planMerge>,
  ) => Promise<{ added: number; updated: number; revoked: number }>;
  updateSourceOk: (
    sourceId: string,
    patch: { lastSyncAt: Date; importedCount: number },
  ) => Promise<void>;
  updateSourceError: (
    sourceId: string,
    patch: { lastSyncAt: Date; lastSyncError: string; consecutiveFailures: number },
  ) => Promise<void>;
  persistAndPublish: (envelope: ReturnType<typeof buildBansyncEnvelope>) => Promise<void>;
  raiseFailureAlert: (
    source: { id: string; name: string },
    errorText: string,
    consecutiveFailures: number,
  ) => Promise<number>;
  /** Best-effort invalidation signal for log-ingest's in-memory CBAN-4 cache. */
  onSyncComplete?: (() => Promise<void>) | undefined;
  diag: Pick<Diag, 'emit'>;
  /** Where a failed best-effort step (event, diag, alert, status write) is reported. */
  log?: Pick<Logger, 'warn'> | undefined;
}

/**
 * Runs a side effect whose failure must not change the sync's outcome; the
 * failure is logged instead of thrown.
 */
async function bestEffort(
  deps: SyncSourceDeps,
  step: string,
  sourceId: string,
  effect: () => Promise<unknown>,
): Promise<void> {
  try {
    await effect();
  } catch (err) {
    deps.log?.warn({ err: errorMessage(err), step, sourceId }, 'ban-sync side effect failed');
  }
}

/**
 * Runs one full sync for a single ban source: decrypt → fetch → parse →
 * mass-revoke guard (`assertNoMassRevoke`) → merge/apply, then mark the
 * source ok and, when the merge changed any ban, invalidate the log-ingest
 * cache and emit `bansync.completed`; or, when any of those stages fails,
 * record the error + emit `bansync.failed` (and, on exactly the 3rd
 * consecutive failure, raise the AUTO-3 alert).
 *
 * Only those stages decide the outcome (#856): once the merge is applied the
 * sync counts as successful even if marking the source ok, publishing the
 * completion event or the diag event fails afterwards. Every step after the
 * outcome is known is best-effort (see `bestEffort`), so this never throws —
 * the caller (tick / manual-queue consumer) always gets a `SyncReport` back.
 */
export async function syncSource(
  deps: SyncSourceDeps,
  source: SyncSourceInput,
): Promise<SyncReport> {
  const now = deps.now ?? (() => new Date());
  const startedAt = now();

  let fetched: FetchBanListResult;
  let applied: { added: number; updated: number; revoked: number };
  let totalSkipped: number;
  try {
    const authHeader = source.authHeaderEncrypted
      ? deps.decryptAuthHeader(source.authHeaderEncrypted)
      : null;

    fetched = await deps.fetchBanList(source.url, authHeader);
    const { records, skipped, rejected } = parseBanList(
      source.format,
      fetched.text,
      source.parserConfig,
    );
    if (rejected.length > 0) {
      deps.log?.warn(
        {
          sourceId: source.id,
          rejected: rejected.length,
          samples: rejected.slice(0, MAX_LOGGED_REJECTIONS),
        },
        'ban-sync records with an unusable expiry were skipped; their stored bans are kept as they are',
      );
    }
    const existing = await deps.loadExistingBans(source.id);
    const plan = planMerge(existing, records, rejected);
    assertNoMassRevoke(existing, records.length, plan, isMassRevokeAllowed(source.parserConfig));
    applied = await deps.applyMergePlan(source.id, plan);
    totalSkipped = skipped + plan.skippedDuplicateKeys;
  } catch (err) {
    return recordFailure(deps, source, startedAt, now(), err);
  }

  // The merge is committed, so a failed status write must not count as a
  // failed sync: it would grow the failure streak towards a false AUTO-3 alert.
  await bestEffort(deps, 'status_ok', source.id, () =>
    deps.updateSourceOk(source.id, {
      lastSyncAt: now(),
      importedCount: applied.added + applied.updated,
    }),
  );

  // A sync that changed nothing leaves the ban data as it was: bumping the cache
  // version would make log-ingest rebuild its whole external-ban cache, and the
  // event would only add a row to the events feed on every tick.
  if (applied.added + applied.updated + applied.revoked > 0) {
    const onSyncComplete = deps.onSyncComplete;
    if (onSyncComplete) await bestEffort(deps, 'cache_invalidation', source.id, onSyncComplete);

    await bestEffort(deps, 'publish_completed', source.id, () =>
      deps.persistAndPublish(
        buildBansyncEnvelope('bansync.completed', {
          source_id: source.id,
          added: applied.added,
          updated: applied.updated,
          revoked: applied.revoked,
          skipped: totalSkipped,
          duration_ms: fetched.durationMs,
          bytes: fetched.bytes,
        }),
      ),
    );
  }

  await bestEffort(deps, 'diag_completed', source.id, () =>
    deps.diag.emit({
      component: 'worker-ban-sync',
      kind: 'ban_sync.completed',
      severity: 'info',
      message: `synced source ${source.name}: +${applied.added} ~${applied.updated} -${applied.revoked}`,
      payload: { sourceId: source.id, ...applied, skipped: totalSkipped },
    }),
  );

  return {
    ok: true,
    added: applied.added,
    updated: applied.updated,
    revoked: applied.revoked,
    skipped: totalSkipped,
    durationMs: fetched.durationMs,
    bytes: fetched.bytes,
  };
}

/**
 * Records a failed sync: error status, `bansync.failed`, diag event and — on
 * exactly the threshold failure — the AUTO-3 alert. Each step is best-effort,
 * so an unreachable database or Redis cannot turn the failure into a throw.
 */
async function recordFailure(
  deps: SyncSourceDeps,
  source: SyncSourceInput,
  startedAt: Date,
  failedAt: Date,
  err: unknown,
): Promise<SyncReport> {
  const message = errorMessage(err);
  const consecutiveFailures = source.consecutiveFailures + 1;
  const durationMs = failedAt.getTime() - startedAt.getTime();

  await bestEffort(deps, 'status_error', source.id, () =>
    deps.updateSourceError(source.id, {
      lastSyncAt: failedAt,
      lastSyncError: message,
      consecutiveFailures,
    }),
  );

  await bestEffort(deps, 'publish_failed', source.id, () =>
    deps.persistAndPublish(
      buildBansyncEnvelope('bansync.failed', {
        source_id: source.id,
        error: message,
        consecutive_failures: consecutiveFailures,
        duration_ms: durationMs,
      }),
    ),
  );

  await bestEffort(deps, 'diag_failed', source.id, () =>
    deps.diag.emit({
      component: 'worker-ban-sync',
      kind: 'ban_sync.failed',
      severity: 'error',
      message: `sync failed for source ${source.name}: ${message}`,
      payload: { sourceId: source.id, error: message, consecutiveFailures },
    }),
  );

  if (consecutiveFailures === ALERT_CONSECUTIVE_FAILURE_THRESHOLD) {
    await bestEffort(deps, 'failure_alert', source.id, () =>
      deps.raiseFailureAlert({ id: source.id, name: source.name }, message, consecutiveFailures),
    );
  }

  return {
    ok: false,
    added: 0,
    updated: 0,
    revoked: 0,
    skipped: 0,
    durationMs,
    bytes: 0,
    error: message,
  };
}

/** Wires `syncSource`'s injectable deps to real Postgres/Redis/crypto implementations. */
export function createSyncSourceDeps(
  db: DatabaseClient,
  redis: Redis,
  diag: Pick<Diag, 'emit'>,
  encryptionKeyBase64: string,
  log?: Pick<Logger, 'warn'>,
): Omit<SyncSourceDeps, 'now'> {
  const key = loadEncryptionKey(encryptionKeyBase64);
  return {
    decryptAuthHeader: (blob) => decryptString(key, deserializeBlob(blob)),
    fetchBanList: (url, authHeader) => fetchBanList(url, authHeader),
    loadExistingBans: (sourceId): Promise<ExistingBanRow[]> =>
      db
        .select({
          id: externalBans.id,
          steamId64: externalBans.steamId64,
          eosId: externalBans.eosId,
          nickname: externalBans.nickname,
          reason: externalBans.reason,
          adminName: externalBans.adminName,
          issuedAt: externalBans.issuedAt,
          expiresAt: externalBans.expiresAt,
          raw: externalBans.raw,
          revokedAt: externalBans.revokedAt,
        })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId)),
    applyMergePlan: (sourceId, plan) => applyMergePlan(db, sourceId, plan),
    updateSourceOk: async (sourceId, patch) => {
      await db
        .update(externalBanSources)
        .set({
          lastSyncAt: patch.lastSyncAt,
          lastSyncStatus: 'ok',
          lastSyncError: null,
          importedCount: patch.importedCount,
          consecutiveFailures: 0,
        })
        .where(eq(externalBanSources.id, sourceId));
    },
    updateSourceError: async (sourceId, patch) => {
      await db
        .update(externalBanSources)
        .set({
          lastSyncAt: patch.lastSyncAt,
          lastSyncStatus: 'error',
          lastSyncError: patch.lastSyncError,
          consecutiveFailures: patch.consecutiveFailures,
        })
        .where(eq(externalBanSources.id, sourceId));
    },
    persistAndPublish: (envelope) => persistAndPublish(db, redis, envelope),
    onSyncComplete: () => redis.incr(EXTERNAL_BAN_CACHE_VERSION_KEY).then(() => undefined),
    raiseFailureAlert: (source, errorText, consecutiveFailures) =>
      raiseBanSyncFailureAlert(db, source, errorText, consecutiveFailures),
    diag,
    log,
  };
}
