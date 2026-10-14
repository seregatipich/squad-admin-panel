import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { matches } from './matches.js';
import { servers } from './servers.js';

/**
 * Granularity of a stored snapshot. Canonical list (with the evaluation engine that consumes it)
 * lives in `@squad/shared-types`' `balancer.ts`; `@squad/db` does not depend on that package, so
 * the union is restated here exactly as `automation-rules.ts` restates its own condition/action
 * unions.
 */
export type BalancerProposalModeValue = 'squad' | 'player';
/** Deterministic diff state of one subject; drives the review UI's row colour. */
export type BalancerProposalStateValue = 'on_target' | 'no_change' | 'should_move';
/** What a single diff row addresses. */
export type BalancerSubjectTypeValue = 'squad' | 'group' | 'player';
/** Review lifecycle of a stored snapshot. */
export type BalancerProposalStatusValue = 'open' | 'reviewed' | 'dismissed' | 'superseded';

/** One diff row inside the `proposal` jsonb array. */
export interface BalancerProposalEntry {
  subject_type: BalancerSubjectTypeValue;
  subject_id: string;
  label: string;
  current_team: number | null;
  target_team: number | null;
  state: BalancerProposalStateValue;
}

/**
 * balancer_proposals: review cache of the dry-run balance snapshots produced by the upstream
 * SquadJS exporter and delivered to the panel over the HMAC-signed webhook `POST
 * /api/v1/integrations/balancer/proposals`.
 */
export const balancerProposals = pgTable(
  'balancer_proposals',
  {
    id: uuid('id').primaryKey().notNull().default(sql`gen_random_uuid()`),
    sourceSnapshotId: text('source_snapshot_id').notNull(),
    serverId: uuid('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    matchId: uuid('match_id').references(() => matches.id, { onDelete: 'set null' }),
    layer: text('layer'),
    gamemode: text('gamemode'),
    mode: text('mode').$type<BalancerProposalModeValue>().notNull(),
    schemaVersion: integer('schema_version').notNull().default(1),
    generatedAt: timestamp('generated_at', { withTimezone: true, mode: 'date' }).notNull(),
    signals: jsonb('signals').notNull().default({}),
    proposal: jsonb('proposal').$type<BalancerProposalEntry[]>().notNull().default([]),
    status: text('status').$type<BalancerProposalStatusValue>().notNull().default('open'),
    receivedAt: timestamp('received_at', { withTimezone: true, mode: 'date' })
      .defaultNow()
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    check('balancer_proposals_mode_check', sql`${table.mode} IN ('squad','player')`),
    check(
      'balancer_proposals_status_check',
      sql`${table.status} IN ('open','reviewed','dismissed','superseded')`,
    ),
    check('balancer_proposals_schema_version_check', sql`${table.schemaVersion} >= 1`),
    uniqueIndex('balancer_proposals_source_snapshot_key').on(table.sourceSnapshotId),
    uniqueIndex('balancer_proposals_open_key')
      .on(table.serverId, table.mode)
      .where(sql`${table.status} = 'open'`),
    index('balancer_proposals_server_generated_idx').on(table.serverId, table.generatedAt.desc()),
    index('balancer_proposals_status_idx').on(table.status, table.generatedAt.desc()),
    index('balancer_proposals_generated_idx').on(table.generatedAt.desc(), table.id.desc()),
  ],
);

export type BalancerProposalRow = typeof balancerProposals.$inferSelect;
export type NewBalancerProposal = typeof balancerProposals.$inferInsert;
