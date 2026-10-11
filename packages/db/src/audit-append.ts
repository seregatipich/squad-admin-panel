import type { DatabaseClient } from './client.js';
import { auditLog } from './schema/audit-log.js';

/** Who an `audit_log` row is attributed to; mirrors the `audit_log_actor_kind` CHECK constraint. */
export type AuditEntryActor =
  | { kind: 'system'; label: string }
  | { kind: 'steam'; playerId: string; tokenId?: string | null };

/** One `audit_log` row as written by a background worker. */
export interface AuditEntry {
  actor: AuditEntryActor;
  actorIp?: string | null;
  actionType: string;
  targetType?: string | null;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
  context?: Record<string, unknown>;
  statusCode?: number | null;
  durationMs?: number | null;
}

/** The part of a database client or open transaction that {@link appendAuditEntry} uses. */
export type AuditExecutor = Pick<DatabaseClient, 'insert'>;

function toAuditRow(entry: AuditEntry): typeof auditLog.$inferInsert {
  const { actor } = entry;
  return {
    actorKind: actor.kind,
    actorPlayerId: actor.kind === 'steam' ? actor.playerId : null,
    actorTokenId: actor.kind === 'steam' ? (actor.tokenId ?? null) : null,
    actorSystemLabel: actor.kind === 'system' ? actor.label : null,
    actorIp: entry.actorIp ?? null,
    actionType: entry.actionType,
    targetType: entry.targetType ?? null,
    targetId: entry.targetId ?? null,
    beforeSnapshot: entry.before ?? null,
    afterSnapshot: entry.after ?? null,
    context: entry.context ?? {},
    statusCode: entry.statusCode ?? null,
    durationMs: entry.durationMs ?? null,
    rowHash: Buffer.from([]),
  };
}

/**
 * Appends one row to the `audit_log` hash chain.
 *
 * `row_hash` is NOT NULL, so the insert carries an empty placeholder: the
 * `audit_log_append()` BEFORE INSERT trigger (migration 0135) takes the chain
 * lock, assigns the id and overwrites `prev_hash`/`row_hash`.
 *
 * The trigger holds that global advisory lock until the surrounding
 * transaction commits, so inside a transaction call this last, after every
 * other statement.
 *
 * @param db - Database client or an open transaction.
 * @param entry - Actor, action, target and snapshots to record; unset optional fields become NULL.
 * @throws Whatever the insert throws, e.g. a chain-lock `lock_timeout`.
 */
export async function appendAuditEntry(db: AuditExecutor, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values(toAuditRow(entry));
}

/**
 * Appends several rows to the `audit_log` hash chain in one INSERT statement,
 * in array order (see {@link appendAuditEntry}). Use it when a transaction
 * records many rows, so the chain lock is taken once, by the transaction's last
 * statement.
 *
 * @param db - Database client or an open transaction.
 * @param entries - Rows to record; an empty array is a no-op.
 * @throws Whatever the insert throws.
 */
export async function appendAuditEntries(
  db: AuditExecutor,
  entries: readonly AuditEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  await db.insert(auditLog).values(entries.map(toAuditRow));
}
