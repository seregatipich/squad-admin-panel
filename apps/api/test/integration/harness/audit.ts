/** Audit-log assertions of the integration harness. */

import { auditLog } from '@squad/db/schema';
import { and, desc, eq, gt, gte, isNull } from 'drizzle-orm';
import type { IntegrationHarness } from './types.js';

/**
 * What {@link assertAuditRow} looks for. A row is identified by its action and
 * by either its target or the moment it was written, never by the action alone:
 * a row left by an earlier test of the same file would satisfy an action-only
 * match.
 */
export type AuditRowExpectation = {
  action: string;
  /** The row's `target_type`. */
  resource?: string;
  /** The row's HTTP status code. */
  statusCode?: number;
  /** How far back a row may have been written when no `since` mark is given. Defaults to 5 s. */
  withinMs?: number;
} & (
  | {
      /** The row's `target_id`; `null` matches a row that audits no target id. */
      targetId: string | null;
      /** Optionally also require the row to be newer than this {@link auditLogMark}. */
      since?: bigint;
    }
  | {
      targetId?: undefined;
      /** Accept only rows newer than this mark, taken with `auditLogMark(h.db)` before the request. */
      since: bigint;
    }
);

/**
 * Asserts that an audit_log row exists matching the expectation. Polls up to
 * ~1.2s because Fastify's `onResponse` audit hook runs after `inject()` resolves.
 *
 * @param h - the integration harness whose database the audit plugin writes to
 * @param expected - the action plus a target id and/or an `auditLogMark` id
 * @returns the newest matching row
 * @throws If no matching row appears before the polling deadline.
 */
export async function assertAuditRow(
  h: IntegrationHarness,
  expected: AuditRowExpectation,
): Promise<typeof auditLog.$inferSelect> {
  const withinMs = expected.withinMs ?? 5_000;
  const cutoff = new Date(Date.now() - withinMs);
  const deadline = Date.now() + 1_200;
  const filters = () =>
    and(
      eq(auditLog.actionType, expected.action),
      expected.since === undefined
        ? gte(auditLog.createdAt, cutoff)
        : gt(auditLog.id, expected.since),
      ...(expected.resource ? [eq(auditLog.targetType, expected.resource)] : []),
      ...(expected.targetId === null ? [isNull(auditLog.targetId)] : []),
      ...(typeof expected.targetId === 'string' ? [eq(auditLog.targetId, expected.targetId)] : []),
      ...(expected.statusCode != null ? [eq(auditLog.statusCode, expected.statusCode)] : []),
    );
  // Polling loop — onResponse hook completes shortly after inject resolves.
  while (Date.now() < deadline) {
    const rows = await h.db
      .select()
      .from(auditLog)
      .where(filters())
      .orderBy(desc(auditLog.createdAt))
      .limit(1);
    const first = rows[0];
    if (first) return first;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(
    `expected audit row with action=${expected.action} resource=${expected.resource ?? 'any'} targetId=${String(expected.targetId)} since=${String(expected.since)}; none found after polling`,
  );
}
