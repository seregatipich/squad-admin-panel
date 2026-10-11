import { appendAuditEntry, type DatabaseClient } from '@squad/db';

type AuditTransaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];

export interface AuditEntry {
  actorPlayerId: string | null;
  actionType: string;
  targetType: string;
  targetId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  context: Record<string, unknown>;
}

/**
 * Appends an audit_log row inside a SAVEPOINT of the caller's transaction.
 *
 * A failed insert (constraint violation, `lock_timeout` on the audit chain
 * lock, ...) rolls back to the savepoint only, so the enclosing transaction
 * stays usable and can still commit. Without the savepoint Postgres would
 * abort the whole transaction and catching the error would not save it.
 *
 * @param tx - The open transaction the row belongs to.
 * @param entry - The row to append.
 * @throws The insert error, after the savepoint was rolled back.
 */
export async function appendWorkerAuditInSavepoint(
  tx: AuditTransaction,
  entry: AuditEntry,
): Promise<void> {
  await tx.transaction(async (savepoint) => {
    await appendAuditEntry(savepoint, {
      actor: entry.actorPlayerId
        ? { kind: 'steam', playerId: entry.actorPlayerId }
        : { kind: 'system', label: 'worker-config-sync' },
      actionType: entry.actionType,
      targetType: entry.targetType,
      targetId: entry.targetId,
      before: entry.before,
      after: entry.after,
      context: entry.context,
    });
  });
}
