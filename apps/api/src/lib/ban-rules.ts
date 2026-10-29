import type { DatabaseClient } from '@squad/db';
import { bannedIpRules, bannedNameRules } from '@squad/db/schema';
import type { PermissionKey } from '@squad/shared-config';
import { and, eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { requestUser } from './request-user.js';

type NameRuleValues = Omit<typeof bannedNameRules.$inferInsert, 'id'>;
type IpRuleValues = Omit<typeof bannedIpRules.$inferInsert, 'id'>;

/** The rule to insert: a nick rule (`banned_name_rules`) or an IP rule (`banned_ip_rules`). */
export type BanRuleInput =
  | { kind: 'name'; values: NameRuleValues }
  | { kind: 'ip'; values: IpRuleValues };

type UpsertDb = Pick<DatabaseClient, 'insert' | 'select'>;

/** The stored rule and whether this call created it. */
export type BanRuleResult =
  | { kind: 'name'; row: typeof bannedNameRules.$inferSelect; created: boolean }
  | { kind: 'ip'; row: typeof bannedIpRules.$inferSelect; created: boolean };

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
export function requireBanRuleKey(
  req: FastifyRequest,
  reply: FastifyReply,
  key: Extract<PermissionKey, 'mod:ban_perm' | 'mod:unban'>,
): { error: 'forbidden'; required: typeof key } | null {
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
