import {
  type AuditEntry,
  type AuditEntryActor,
  appendAuditEntry,
  type DatabaseClient,
} from '@squad/db';

export type AuditActor = AuditEntryActor;

export interface AuditEntryInput extends AuditEntry {
  actorIp: string | null;
  targetType: string | null;
  targetId: string | null;
  context: Record<string, unknown>;
}

/** A transaction handle from `DatabaseClient.transaction`. */
export type AuditTransaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0];

/**
 * Append one row to the `audit_log` hash chain.
 *
 * Pass the mutating transaction (`tx`) rather than `app.db` whenever the audit
 * row must be atomic with the change it records: a failed audit insert then
 * rolls the change back instead of leaving it committed but unaudited.
 *
 * @param db - The database client or an open transaction.
 * @param entry - Actor, action, target and snapshots to record.
 * @throws Whatever the insert throws (e.g. a hash-chain trigger failure).
 */
export async function writeAuditEntry(
  db: DatabaseClient | AuditTransaction,
  entry: AuditEntryInput,
): Promise<void> {
  await appendAuditEntry(db, entry);
}
