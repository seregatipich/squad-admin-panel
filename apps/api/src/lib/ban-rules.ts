import type { DatabaseClient } from '@squad/db';
import { bannedIpRules, bannedNameRules, players } from '@squad/db/schema';
import { isUniqueViolation, type PermissionKey } from '@squad/shared-config';
import { and, eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { requestUser } from './request-user.js';

type NameRuleValues = Omit<typeof bannedNameRules.$inferInsert, 'id'>;
type IpRuleValues = Omit<typeof bannedIpRules.$inferInsert, 'id'>;
type NameRuleRow = typeof bannedNameRules.$inferSelect;
type IpRuleRow = typeof bannedIpRules.$inferSelect;

/** The rule to insert: a nick rule (`banned_name_rules`) or an IP rule (`banned_ip_rules`). */
export type BanRuleInput =
  | { kind: 'name'; values: NameRuleValues }
  | { kind: 'ip'; values: IpRuleValues };

type UpsertDb = Pick<DatabaseClient, 'insert' | 'select'>;

/** The stored rule and whether this call created it. */
export type BanRuleResult =
  | { kind: 'name'; row: NameRuleRow; created: boolean }
  | { kind: 'ip'; row: IpRuleRow; created: boolean };

/**
 * The one place a nick or IP rule is inserted (the two POST routes and the bulk rule ban).
 *
 * Inserts with `ON CONFLICT DO NOTHING` on the table's unique key (`pattern` + `match_type` for a
 * nick rule, `pattern` for an IP rule), so two concurrent callers never see a unique violation.
 * When nothing was written the rule already exists and its row is read back.
 *
 * @param db - A database client or transaction.
 * @param rule - Which table to write and the column values (the id is generated here).
 * @returns The full row, and `created: false` when an equal rule already existed; `null` when the
 *   insert wrote nothing and the existing rule is gone too (deleted in between).
 */
export async function upsertBanRule(
  db: UpsertDb,
  rule: Extract<BanRuleInput, { kind: 'name' }>,
): Promise<Extract<BanRuleResult, { kind: 'name' }> | null>;
export async function upsertBanRule(
  db: UpsertDb,
  rule: Extract<BanRuleInput, { kind: 'ip' }>,
): Promise<Extract<BanRuleResult, { kind: 'ip' }> | null>;
export async function upsertBanRule(
  db: UpsertDb,
  rule: BanRuleInput,
): Promise<BanRuleResult | null>;
export async function upsertBanRule(
  db: UpsertDb,
  rule: BanRuleInput,
): Promise<BanRuleResult | null> {
  if (rule.kind === 'name') {
    const [inserted] = await db
      .insert(bannedNameRules)
      .values({ id: uuidv7(), ...rule.values })
      .onConflictDoNothing({ target: [bannedNameRules.pattern, bannedNameRules.matchType] })
      .returning();
    if (inserted) return { kind: 'name', row: inserted, created: true };
    const [existing] = await db
      .select()
      .from(bannedNameRules)
      .where(
        and(
          eq(bannedNameRules.pattern, rule.values.pattern),
          eq(bannedNameRules.matchType, rule.values.matchType ?? 'exact'),
        ),
      )
      .limit(1);
    if (!existing) return null;
    return { kind: 'name', row: existing, created: false };
  }

  const [inserted] = await db
    .insert(bannedIpRules)
    .values({ id: uuidv7(), ...rule.values })
    .onConflictDoNothing({ target: [bannedIpRules.pattern] })
    .returning();
  if (inserted) return { kind: 'ip', row: inserted, created: true };
  const [existing] = await db
    .select()
    .from(bannedIpRules)
    .where(eq(bannedIpRules.pattern, rule.values.pattern))
    .limit(1);
  if (!existing) return null;
  return { kind: 'ip', row: existing, created: false };
}

/**
 * The columns that decide what a rule catches. `matchType` and `action` exist on nick rules only,
 * so they are absent on both sides of an IP rule edit.
 */
interface RuleCatch {
  pattern: string;
  isActive: boolean;
  matchType?: string;
  action?: string;
}

/**
 * The `mod:unban` gate of a rule PATCH. An edit that stops the rule from catching what it caught
 * lifts a ban like DELETE does, so it needs `mod:unban` on top of the route's `mod:ban_perm`: a
 * new pattern or match type, a deactivation, or a nick rule's action turning to `alert`.
 * Tightening (re-activating, `alert` to `kick`) and a reason edit lift nothing.
 *
 * @param req - The request of an authenticated route.
 * @param reply - The reply; its status is set to 403 on refusal.
 * @param existing - The rule as the handler read it.
 * @param updates - The column changes of the request.
 * @returns The 403 body (status already set), or `null` when the edit lifts nothing or the caller
 *   holds `mod:unban`.
 */
export function requireUnbanToLift(
  req: FastifyRequest,
  reply: FastifyReply,
  existing: RuleCatch,
  updates: Partial<RuleCatch>,
): { error: 'forbidden'; required: 'mod:unban' } | null {
  const changes = (key: 'pattern' | 'matchType') =>
    updates[key] !== undefined && updates[key] !== existing[key];
  const liftsBan =
    changes('pattern') ||
    changes('matchType') ||
    (updates.isActive === false && existing.isActive) ||
    (updates.action === 'alert' && existing.action !== 'alert');
  return liftsBan ? requireBanRuleKey(req, reply, 'mod:unban') : null;
}

/**
 * Why a rule PATCH wrote nothing, as the status and error of its answer: the new pattern hit the
 * unique key, the rule was edited after the handler read it (so the lift check judged a stale
 * row), or a concurrent DELETE won the race.
 */
type RuleUpdateFailure =
  | { status: 409; error: 'rule_already_exists' | 'rule_changed' }
  | { status: 404; error: 'rule_not_found' };

/**
 * The canonical name of a rule's author for a PATCH answer.
 *
 * @param db - A database client or transaction.
 * @param createdBy - The rule's `created_by`.
 * @returns The name, or `null` for a rule without an author or an author deleted since the rule
 *   was read.
 */
export async function ruleAuthorName(
  db: Pick<DatabaseClient, 'select'>,
  createdBy: string | null,
): Promise<string | null> {
  if (!createdBy) return null;
  const [author] = await db
    .select({ name: players.canonicalName })
    .from(players)
    .where(eq(players.id, createdBy))
    .limit(1);
  return author?.name ?? null;
}

type UpdateDb = Pick<DatabaseClient, 'update' | 'select'>;

/**
 * Runs a guarded `UPDATE ... RETURNING` and settles what it came to: the written row, or the
 * {@link RuleUpdateFailure}. A unique violation of the new pattern is 409 `rule_already_exists`;
 * no row means the guard failed, and a read-back by id tells an edited rule (409 `rule_changed`)
 * from a deleted one (404 `rule_not_found`). Other errors propagate.
 */
async function settleRuleUpdate<Row>(
  db: UpdateDb,
  table: typeof bannedIpRules | typeof bannedNameRules,
  id: string,
  query: PromiseLike<Row[]>,
): Promise<Row | RuleUpdateFailure> {
  try {
    const [row] = await query;
    if (row) return row;
  } catch (err) {
    if (isUniqueViolation(err)) return { status: 409, error: 'rule_already_exists' };
    throw err;
  }
  const [current] = await db.select({ id: table.id }).from(table).where(eq(table.id, id)).limit(1);
  return current
    ? { status: 409, error: 'rule_changed' }
    : { status: 404, error: 'rule_not_found' };
}

/**
 * Applies a PATCH to an IP rule only while its `pattern` and `is_active` still equal what the
 * handler read, so a concurrent edit cannot slip past the {@link requireUnbanToLift} check.
 * Without updates it writes nothing and returns `existing`.
 *
 * @param db - A database client or transaction.
 * @param existing - The rule as the handler read it.
 * @param updates - The column changes of the request.
 * @returns The updated row, or the {@link RuleUpdateFailure} to answer with.
 */
export async function updateIpRuleIfUnchanged(
  db: UpdateDb,
  existing: IpRuleRow,
  updates: Partial<typeof bannedIpRules.$inferInsert>,
): Promise<IpRuleRow | RuleUpdateFailure> {
  if (Object.keys(updates).length === 0) return existing;
  const query = db
    .update(bannedIpRules)
    .set(updates)
    .where(
      and(
        eq(bannedIpRules.id, existing.id),
        eq(bannedIpRules.isActive, existing.isActive),
        eq(bannedIpRules.pattern, existing.pattern),
      ),
    )
    .returning();
  return settleRuleUpdate(db, bannedIpRules, existing.id, query);
}

/**
 * {@link updateIpRuleIfUnchanged} for a nick rule, guarded on every column that decides what it
 * catches: `pattern`, `match_type`, `action` and `is_active`.
 *
 * @param db - A database client or transaction.
 * @param existing - The rule as the handler read it.
 * @param updates - The column changes of the request.
 * @returns The updated row, or the {@link RuleUpdateFailure} to answer with.
 */
export async function updateNameRuleIfUnchanged(
  db: UpdateDb,
  existing: NameRuleRow,
  updates: Partial<typeof bannedNameRules.$inferInsert>,
): Promise<NameRuleRow | RuleUpdateFailure> {
  if (Object.keys(updates).length === 0) return existing;
  const query = db
    .update(bannedNameRules)
    .set(updates)
    .where(
      and(
        eq(bannedNameRules.id, existing.id),
        eq(bannedNameRules.isActive, existing.isActive),
        eq(bannedNameRules.pattern, existing.pattern),
        eq(bannedNameRules.matchType, existing.matchType),
        eq(bannedNameRules.action, existing.action),
      ),
    )
    .returning();
  return settleRuleUpdate(db, bannedNameRules, existing.id, query);
}

/**
 * Gate of a rule write on the `mod:*` key of what it does: `mod:ban_perm` to create or edit a rule
 * (a rule never expires) and `mod:unban` to delete one. It runs in the handler, after the route's
 * `squadPermissions` check, so a caller without Squad `ban` still hears `required: 'ban'` first.
 * `config.permissions` is not used because its 403 body carries the whole list as `required`.
 *
 * @param req - The request of an authenticated route.
 * @param reply - The reply; its status is set to 403 on refusal.
 * @param key - The `mod:*` key the route requires.
 * @returns The 403 body (status already set), or `null` when the caller holds the key.
 */
export function requireBanRuleKey<Key extends Extract<PermissionKey, 'mod:ban_perm' | 'mod:unban'>>(
  req: FastifyRequest,
  reply: FastifyReply,
  key: Key,
): { error: 'forbidden'; required: Key } | null {
  if (requestUser(req).permissions.permissions.has(key)) return null;
  reply.code(403);
  return { error: 'forbidden', required: key };
}

/**
 * What the caller may do with the rule routes, for the list responses: `can_mutate` (create and
 * edit) needs Squad `ban` and `mod:ban_perm`, `can_delete` needs Squad `ban` and `mod:unban`. The
 * web shows the matching buttons from these flags, so they mirror what {@link requireBanRuleKey}
 * enforces.
 *
 * @param req - The request of an authenticated route.
 * @returns The `can_mutate` and `can_delete` flags of the response.
 */
export function banRuleCapabilities(req: FastifyRequest): {
  can_mutate: boolean;
  can_delete: boolean;
} {
  const { permissions, squadPermissions } = requestUser(req).permissions;
  const hasBan = squadPermissions.has('ban');
  return {
    can_mutate: hasBan && permissions.has('mod:ban_perm'),
    can_delete: hasBan && permissions.has('mod:unban'),
  };
}
