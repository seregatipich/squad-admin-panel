import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { balancerProposals } from './balancer-proposals.js';
import { players } from './players.js';

/** Operator verdicts recorded against a snapshot (see `@squad/shared-types`). */
export type BalancerDecisionValue = 'acknowledge' | 'veto' | 'dismiss';
/** Structured reason categories accompanying a `veto`. */
export type BalancerVetoReasonKindValue = 'seeding' | 'event' | 'clan_match' | 'other';

/**
 * balancer_decisions: append-only audit trail of what an operator decided about a
 * {@link balancerProposals} snapshot.
 */
export const balancerDecisions = pgTable(
  'balancer_decisions',
  {
    id: uuid('id').primaryKey().notNull().default(sql`gen_random_uuid()`),
    proposalId: uuid('proposal_id')
      .notNull()
      .references(() => balancerProposals.id, { onDelete: 'cascade' }),
    decision: text('decision').$type<BalancerDecisionValue>().notNull(),
    vetoReasonKind: text('veto_reason_kind').$type<BalancerVetoReasonKindValue>(),
    vetoReason: text('veto_reason'),
    decidedByPlayerId: uuid('decided_by_player_id').references(() => players.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    check(
      'balancer_decisions_decision_check',
      sql`${table.decision} IN ('acknowledge','veto','dismiss')`,
    ),
    check(
      'balancer_decisions_veto_reason_kind_check',
      sql`${table.vetoReasonKind} IS NULL OR ${table.vetoReasonKind} IN ('seeding','event','clan_match','other')`,
    ),
    check(
      'balancer_decisions_veto_reason_required',
      sql`${table.decision} <> 'veto' OR ${table.vetoReason} IS NOT NULL`,
    ),
    index('balancer_decisions_proposal_idx').on(table.proposalId, table.createdAt.desc()),
  ],
);

export type BalancerDecisionRow = typeof balancerDecisions.$inferSelect;
export type NewBalancerDecision = typeof balancerDecisions.$inferInsert;
