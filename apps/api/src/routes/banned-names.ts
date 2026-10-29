import { bannedNameRules, players } from '@squad/db/schema';
import {
  BANNED_NAME_ACTIONS,
  BANNED_NAME_MATCH_TYPES,
  BANNED_NAME_NICK_MAX,
  isBannedNameAction,
  isBannedNameMatchType,
  isUniqueViolation,
  validateBannedNamePattern,
} from '@squad/shared-config';
import { findBannedNameRuleMatchBounded } from '@squad/shared-config/bounded-regex';
import { and, asc, desc, eq, ilike, type SQL, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { banRuleCapabilities, requireBanRuleKey, upsertBanRule } from '../lib/ban-rules.js';
import { idParam } from '../lib/id-param.js';
import { requestUser } from '../lib/request-user.js';
import { containsPattern } from '../lib/sql-like.js';

/**
 * Largest raw `pattern` the body schema accepts. Above this the request is a
 * plain 400; between `BANNED_NAME_PATTERN_MAX` and this the domain validator
 * answers with a descriptive 422.
 */
const PATTERN_INPUT_MAX = 1024;

const matchTypeSchema = z.enum(BANNED_NAME_MATCH_TYPES);
const actionSchema = z.enum(BANNED_NAME_ACTIONS);
const listQuery = z.object({
  search: z.string().trim().max(256).optional(),
  match_type: matchTypeSchema.optional(),
  is_active: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(50),
});

const createBody = z.object({
  pattern: z.string().max(PATTERN_INPUT_MAX),
  match_type: matchTypeSchema.default('exact'),
  reason: z.string().trim().max(512).nullish(),
  action: actionSchema.default('kick'),
  is_active: z.boolean().default(true),
});

const checkQuery = z.object({
  nick: z.string().trim().min(1).max(BANNED_NAME_NICK_MAX),
});

const updateBody = z.object({
  pattern: z.string().max(PATTERN_INPUT_MAX).optional(),
  match_type: matchTypeSchema.optional(),
  reason: z.string().trim().max(512).nullish(),
  action: actionSchema.optional(),
  is_active: z.boolean().optional(),
});

interface RuleRow {
  id: string;
  pattern: string;
  match_type: string;
  reason: string | null;
  action: string;
  is_active: boolean;
  created_by: string | null;
  author_name: string | null;
  created_at: Date;
  hit_count: number;
  last_hit_at: Date | null;
}

function serializeRule(row: RuleRow) {
  return {
    id: row.id,
    pattern: row.pattern,
    match_type: row.match_type,
    reason: row.reason,
    action: row.action,
    is_active: row.is_active,
    created_by: row.created_by,
    author_name: row.author_name,
    created_at: row.created_at.toISOString(),
    hit_count: row.hit_count,
    last_hit_at: row.last_hit_at?.toISOString() ?? null,
  };
}

function snapshot(row: typeof bannedNameRules.$inferSelect) {
  return {
    id: row.id,
    pattern: row.pattern,
    match_type: row.matchType,
    reason: row.reason,
    action: row.action,
    is_active: row.isActive,
    created_by: row.createdBy,
    hit_count: row.hitCount,
  };
}

const bannedNamesRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/banned-names',
    { schema: { querystring: listQuery }, config: { permissions: ['player:view'], audit: false } },
    async (req) => {
      const { search, match_type, is_active, page, page_size } = req.query;
      const conditions: SQL[] = [];
      if (search) conditions.push(ilike(bannedNameRules.pattern, containsPattern(search)));
      if (match_type) conditions.push(eq(bannedNameRules.matchType, match_type));
      if (is_active !== undefined)
        conditions.push(eq(bannedNameRules.isActive, is_active === 'true'));
      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const rows = await app.db
        .select({
          id: bannedNameRules.id,
          pattern: bannedNameRules.pattern,
          match_type: bannedNameRules.matchType,
          reason: bannedNameRules.reason,
          action: bannedNameRules.action,
          is_active: bannedNameRules.isActive,
          created_by: bannedNameRules.createdBy,
          author_name: players.canonicalName,
          created_at: bannedNameRules.createdAt,
          hit_count: bannedNameRules.hitCount,
          last_hit_at: bannedNameRules.lastHitAt,
        })
        .from(bannedNameRules)
        .leftJoin(players, eq(players.id, bannedNameRules.createdBy))
        .where(whereClause)
        .orderBy(desc(bannedNameRules.createdAt))
        .limit(page_size)
        .offset((page - 1) * page_size);

      const totalRows = await app.db
        .select({ c: sql<number>`count(*)::int` })
        .from(bannedNameRules)
        .where(whereClause);

      return {
        items: rows.map(serializeRule),
        total: totalRows[0]?.c ?? 0,
        page,
        page_size,
        ...banRuleCapabilities(req),
      };
    },
  );

  // Lets any surface (player card, live roster, chat) check whether a nickname matches an active
  // rule, so a «Ник забанен» badge / «Разбанить ник» action can be offered in place without
  // duplicating the enforcement matcher. Loads active rules in the same `created_at, id` order the
  // log-ingest worker's rule cache uses, so the badge never disagrees with what actually gets kicked.
  fast.get(
    '/api/v1/banned-names/check',
    { schema: { querystring: checkQuery }, config: { permissions: ['player:view'], audit: false } },
    async (req) => {
      const rows = await app.db
        .select({
          id: bannedNameRules.id,
          pattern: bannedNameRules.pattern,
          match_type: bannedNameRules.matchType,
          action: bannedNameRules.action,
          reason: bannedNameRules.reason,
          is_active: bannedNameRules.isActive,
        })
        .from(bannedNameRules)
        .where(eq(bannedNameRules.isActive, true))
        .orderBy(asc(bannedNameRules.createdAt), asc(bannedNameRules.id));
      // The CHECK constraints make an unknown match_type/action unreachable;
      // should one appear, fail loudly rather than silently re-reading a
      // regex rule as `exact`.
      const activeRules = rows.map((row) => {
        const matchType = row.match_type;
        const action = row.action;
        if (!isBannedNameMatchType(matchType) || !isBannedNameAction(action)) {
          throw new Error(
            `banned_name_rules ${row.id} has match_type=${matchType} action=${action}`,
          );
        }
        return {
          id: row.id,
          pattern: row.pattern,
          match_type: matchType,
          action,
          reason: row.reason,
          is_active: row.is_active,
        };
      });
      const matched = findBannedNameRuleMatchBounded(activeRules, req.query.nick, {
        onRegexTimeout: (ruleId) =>
          req.log.warn({ ruleId }, 'banned-name check: regex rule exceeded its time budget'),
      });
      return {
        matched: matched !== null,
        rule: matched
          ? {
              id: matched.id,
              pattern: matched.pattern,
              match_type: matched.match_type,
              action: matched.action,
              reason: matched.reason,
              is_active: matched.is_active,
            }
          : null,
        ...banRuleCapabilities(req),
      };
    },
  );

  fast.post(
    '/api/v1/banned-names',
    {
      schema: { body: createBody },
      config: {
        squadPermissions: ['ban'],
        audit: { action: 'banned_name.create', resource: 'banned_name' },
      },
    },
    async (req, reply) => {
      const refusal = requireBanRuleKey(req, reply, 'mod:ban_perm');
      if (refusal) return refusal;
      const user = requestUser(req);
      const pattern = req.body.pattern.trim();
      const matchType = req.body.match_type;
      const validation = validateBannedNamePattern(pattern, matchType);
      if (!validation.ok) {
        return reply.code(422).send({ error: 'invalid_pattern', detail: validation.error });
      }
      const reason = req.body.reason ? req.body.reason : null;
      const rule = await upsertBanRule(app.db, {
        kind: 'name',
        values: {
          pattern,
          matchType,
          reason,
          action: req.body.action,
          isActive: req.body.is_active,
          createdBy: user.playerId,
        },
      });
      if (!rule) return reply.code(500).send({ error: 'insert_failed' });
      if (!rule.created) return reply.code(409).send({ error: 'rule_already_exists' });
      const inserted = rule.row;
      reply.code(201);
      req.auditSnapshots = { targetId: inserted.id, before: null, after: snapshot(inserted) };
      return serializeRule(toRuleRow(inserted, user.canonicalName));
    },
  );

  fast.patch(
    '/api/v1/banned-names/:id',
    {
      schema: { params: idParam, body: updateBody },
      config: {
        squadPermissions: ['ban'],
        audit: { action: 'banned_name.update', resource: 'banned_name' },
      },
    },
    async (req, reply) => {
      const refusal = requireBanRuleKey(req, reply, 'mod:ban_perm');
      if (refusal) return refusal;
      const existingRows = await app.db
        .select()
        .from(bannedNameRules)
        .where(eq(bannedNameRules.id, req.params.id))
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return reply.code(404).send({ error: 'rule_not_found' });
      const nextPattern =
        req.body.pattern !== undefined ? req.body.pattern.trim() : existing.pattern;
      const nextMatchType = req.body.match_type ?? existing.matchType;
      if (!isBannedNameMatchType(nextMatchType)) {
        throw new Error(`banned_name_rules ${existing.id} has match_type=${nextMatchType}`);
      }
      if (req.body.pattern !== undefined || req.body.match_type !== undefined) {
        const validation = validateBannedNamePattern(nextPattern, nextMatchType);
        if (!validation.ok) {
          return reply.code(422).send({ error: 'invalid_pattern', detail: validation.error });
        }
      }
      const updates: Partial<typeof bannedNameRules.$inferInsert> = {};
      if (req.body.pattern !== undefined) updates.pattern = nextPattern;
      if (req.body.match_type !== undefined) updates.matchType = nextMatchType;
      if (req.body.reason !== undefined) updates.reason = req.body.reason ? req.body.reason : null;
      if (req.body.action !== undefined) updates.action = req.body.action;
      if (req.body.is_active !== undefined) updates.isActive = req.body.is_active;

      // An edit that stops the rule from catching what it caught lifts a ban like DELETE does.
      const liftsBan =
        (updates.pattern !== undefined && updates.pattern !== existing.pattern) ||
        (updates.matchType !== undefined && updates.matchType !== existing.matchType) ||
        (updates.isActive === false && existing.isActive) ||
        (updates.action === 'alert' && existing.action !== 'alert');
      if (liftsBan) {
        const unbanRefusal = requireBanRuleKey(req, reply, 'mod:unban');
        if (unbanRefusal) return unbanRefusal;
      }

      let updated: typeof bannedNameRules.$inferSelect | undefined = existing;
      if (Object.keys(updates).length > 0) {
        try {
          const result = await app.db
            .update(bannedNameRules)
            .set(updates)
            .where(
              and(
                eq(bannedNameRules.id, req.params.id),
                eq(bannedNameRules.isActive, existing.isActive),
                eq(bannedNameRules.pattern, existing.pattern),
                eq(bannedNameRules.matchType, existing.matchType),
                eq(bannedNameRules.action, existing.action),
              ),
            )
            .returning();
          updated = result[0];
          // The lift check above judged `existing`; a row edited since then must be judged again.
          if (!updated) {
            const [current] = await app.db
              .select({ id: bannedNameRules.id })
              .from(bannedNameRules)
              .where(eq(bannedNameRules.id, req.params.id))
              .limit(1);
            if (current) return reply.code(409).send({ error: 'rule_changed' });
          }
        } catch (err) {
          if (isUniqueViolation(err)) return reply.code(409).send({ error: 'rule_already_exists' });
          throw err;
        }
      }
      // An empty RETURNING means a concurrent DELETE won the race.
      if (!updated) return reply.code(404).send({ error: 'rule_not_found' });
      req.auditSnapshots = { before: snapshot(existing), after: snapshot(updated) };
      const authorRows = updated.createdBy
        ? await app.db
            .select({ name: players.canonicalName })
            .from(players)
            .where(eq(players.id, updated.createdBy))
            .limit(1)
        : [];
      return serializeRule(toRuleRow(updated, authorRows[0]?.name ?? null));
    },
  );

  fast.delete(
    '/api/v1/banned-names/:id',
    {
      schema: { params: idParam },
      config: {
        squadPermissions: ['ban'],
        audit: { action: 'banned_name.delete', resource: 'banned_name' },
      },
    },
    async (req, reply) => {
      const refusal = requireBanRuleKey(req, reply, 'mod:unban');
      if (refusal) return refusal;
      const existingRows = await app.db
        .select()
        .from(bannedNameRules)
        .where(eq(bannedNameRules.id, req.params.id))
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return reply.code(404).send({ error: 'rule_not_found' });
      req.auditSnapshots = { before: snapshot(existing), after: null };
      await app.db.delete(bannedNameRules).where(eq(bannedNameRules.id, req.params.id));
      return { ok: true };
    },
  );
};

function toRuleRow(row: typeof bannedNameRules.$inferSelect, authorName: string | null): RuleRow {
  return {
    id: row.id,
    pattern: row.pattern,
    match_type: row.matchType,
    reason: row.reason,
    action: row.action,
    is_active: row.isActive,
    created_by: row.createdBy,
    author_name: authorName,
    created_at: row.createdAt,
    hit_count: row.hitCount,
    last_hit_at: row.lastHitAt,
  };
}

export default bannedNamesRoutes;
