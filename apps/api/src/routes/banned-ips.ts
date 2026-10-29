import { bannedIpRules, players } from '@squad/db/schema';
import { isUniqueViolation } from '@squad/shared-config';
import { BANNED_IP_PATTERN_MAX, parseIpPattern } from '@squad/shared-config/banned-ips';
import { and, desc, eq, ilike, type SQL, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { banRuleCapabilities, requireBanRuleKey, upsertBanRule } from '../lib/ban-rules.js';
import { canViewIps } from '../lib/ip-visibility.js';
import { requestUser } from '../lib/request-user.js';
import { containsPattern } from '../lib/sql-like.js';

const idParam = z.object({ id: z.uuid() });

const listQuery = z.object({
  search: z.string().trim().max(256).optional(),
  is_active: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(50),
});

const createBody = z.object({
  pattern: z.string().trim().min(1).max(BANNED_IP_PATTERN_MAX),
  reason: z.string().trim().max(512).nullish(),
  is_active: z.boolean().default(true),
});

const updateBody = z.object({
  pattern: z.string().trim().min(1).max(BANNED_IP_PATTERN_MAX).optional(),
  reason: z.string().trim().max(512).nullish(),
  is_active: z.boolean().optional(),
});

interface RuleRow {
  id: string;
  pattern: string;
  reason: string | null;
  is_active: boolean;
  created_by: string | null;
  author_name: string | null;
  created_at: Date;
  hit_count: number;
  last_hit_at: Date | null;
}

/**
 * A rule pattern is a player IP or range, so it is `null` unless the caller
 * holds `player:view_ips` (`showPattern`).
 */
function serializeRule(row: RuleRow, showPattern: boolean) {
  return {
    id: row.id,
    pattern: showPattern ? row.pattern : null,
    reason: row.reason,
    is_active: row.is_active,
    created_by: row.created_by,
    author_name: row.author_name,
    created_at: row.created_at.toISOString(),
    hit_count: row.hit_count,
    last_hit_at: row.last_hit_at?.toISOString() ?? null,
  };
}

function snapshot(row: typeof bannedIpRules.$inferSelect) {
  return {
    id: row.id,
    pattern: row.pattern,
    reason: row.reason,
    is_active: row.isActive,
    created_by: row.createdBy,
    hit_count: row.hitCount,
  };
}

function toRuleRow(row: typeof bannedIpRules.$inferSelect, authorName: string | null): RuleRow {
  return {
    id: row.id,
    pattern: row.pattern,
    reason: row.reason,
    is_active: row.isActive,
    created_by: row.createdBy,
    author_name: authorName,
    created_at: row.createdAt,
    hit_count: row.hitCount,
    last_hit_at: row.lastHitAt,
  };
}

const RULE_COLUMNS = {
  id: bannedIpRules.id,
  pattern: bannedIpRules.pattern,
  reason: bannedIpRules.reason,
  is_active: bannedIpRules.isActive,
  created_by: bannedIpRules.createdBy,
  author_name: players.canonicalName,
  created_at: bannedIpRules.createdAt,
  hit_count: bannedIpRules.hitCount,
  last_hit_at: bannedIpRules.lastHitAt,
} as const;

/**
 * CRUD for `banned_ip_rules`, mirroring `banned-names.ts`. Squad's
 * AdminBan cannot take an IP, so these rules are enforced by
 * worker-log-ingest kicking matching `player.connected` payloads; this API
 * only maintains the rule set. Mutations need the squad `ban` permission plus
 * `mod:ban_perm` (create, update: a rule never expires) or `mod:unban` (delete) — the same gates
 * `banned-names` uses. Patterns are player IPs, so every response
 * carries `pattern: null` unless the caller holds `player:view_ips`.
 */
const bannedIpsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/banned-ips',
    { schema: { querystring: listQuery }, config: { audit: false } },
    async (req) => {
      const { search, is_active, page, page_size } = req.query;
      const showPattern = canViewIps(req);
      const conditions: SQL[] = [];
      // Searching the pattern would let a caller without view_ips probe for an IP.
      if (search && showPattern)
        conditions.push(ilike(bannedIpRules.pattern, containsPattern(search)));
      if (is_active !== undefined)
        conditions.push(eq(bannedIpRules.isActive, is_active === 'true'));
      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const rows = await app.db
        .select(RULE_COLUMNS)
        .from(bannedIpRules)
        .leftJoin(players, eq(players.id, bannedIpRules.createdBy))
        .where(whereClause)
        .orderBy(desc(bannedIpRules.createdAt))
        .limit(page_size)
        .offset((page - 1) * page_size);

      const totalRows = await app.db
        .select({ c: sql<number>`count(*)::int` })
        .from(bannedIpRules)
        .where(whereClause);

      return {
        items: rows.map((row) => serializeRule(row, showPattern)),
        total: totalRows[0]?.c ?? 0,
        page,
        page_size,
        ...banRuleCapabilities(req),
      };
    },
  );

  fast.post(
    '/api/v1/banned-ips',
    {
      schema: { body: createBody },
      config: {
        squadPermissions: ['ban'],
        audit: { action: 'banned_ip.create', resource: 'banned_ip' },
      },
    },
    async (req, reply) => {
      const refusal = requireBanRuleKey(req, reply, 'mod:ban_perm');
      if (refusal) return refusal;
      const user = requestUser(req);
      const pattern = req.body.pattern;
      if (!parseIpPattern(pattern)) {
        return reply
          .code(422)
          .send({ error: 'invalid_pattern', detail: 'нужен IPv4/IPv6 адрес или CIDR' });
      }
      const rule = await upsertBanRule(app.db, {
        kind: 'ip',
        values: {
          pattern,
          reason: req.body.reason ? req.body.reason : null,
          isActive: req.body.is_active,
          createdBy: user.playerId,
        },
      });
      if (!rule) return reply.code(500).send({ error: 'insert_failed' });
      if (!rule.created) return reply.code(409).send({ error: 'rule_already_exists' });
      const inserted = rule.row;
      reply.code(201);
      req.auditSnapshots = { targetId: inserted.id, before: null, after: snapshot(inserted) };
      return serializeRule(toRuleRow(inserted, user.canonicalName), canViewIps(req));
    },
  );

  fast.patch(
    '/api/v1/banned-ips/:id',
    {
      schema: { params: idParam, body: updateBody },
      config: {
        squadPermissions: ['ban'],
        audit: { action: 'banned_ip.update', resource: 'banned_ip' },
      },
    },
    async (req, reply) => {
      const refusal = requireBanRuleKey(req, reply, 'mod:ban_perm');
      if (refusal) return refusal;
      const [existing] = await app.db
        .select()
        .from(bannedIpRules)
        .where(eq(bannedIpRules.id, req.params.id))
        .limit(1);
      if (!existing) return reply.code(404).send({ error: 'rule_not_found' });
      const updates: Partial<typeof bannedIpRules.$inferInsert> = {};
      if (req.body.pattern !== undefined) {
        if (!parseIpPattern(req.body.pattern)) {
          return reply
            .code(422)
            .send({ error: 'invalid_pattern', detail: 'нужен IPv4/IPv6 адрес или CIDR' });
        }
        updates.pattern = req.body.pattern;
      }
      if (req.body.reason !== undefined) updates.reason = req.body.reason ? req.body.reason : null;
      if (req.body.is_active !== undefined) updates.isActive = req.body.is_active;

      // An edit that stops the rule from catching what it caught lifts a ban like DELETE does.
      const liftsBan =
        (updates.pattern !== undefined && updates.pattern !== existing.pattern) ||
        (updates.isActive === false && existing.isActive);
      if (liftsBan) {
        const unbanRefusal = requireBanRuleKey(req, reply, 'mod:unban');
        if (unbanRefusal) return unbanRefusal;
      }

      let updated: typeof bannedIpRules.$inferSelect | undefined = existing;
      if (Object.keys(updates).length > 0) {
        try {
          const result = await app.db
            .update(bannedIpRules)
            .set(updates)
            .where(
              and(
                eq(bannedIpRules.id, req.params.id),
                eq(bannedIpRules.isActive, existing.isActive),
                eq(bannedIpRules.pattern, existing.pattern),
              ),
            )
            .returning();
          updated = result[0];
          // The lift check above judged `existing`; a row edited since then must be judged again.
          if (!updated) {
            const [current] = await app.db
              .select({ id: bannedIpRules.id })
              .from(bannedIpRules)
              .where(eq(bannedIpRules.id, req.params.id))
              .limit(1);
            if (current) return reply.code(409).send({ error: 'rule_changed' });
          }
        } catch (err) {
          if (isUniqueViolation(err)) return reply.code(409).send({ error: 'rule_already_exists' });
          throw err;
        }
      }
      if (!updated) return reply.code(404).send({ error: 'rule_not_found' });
      req.auditSnapshots = { before: snapshot(existing), after: snapshot(updated) };
      const authorRows = updated.createdBy
        ? await app.db
            .select({ name: players.canonicalName })
            .from(players)
            .where(eq(players.id, updated.createdBy))
            .limit(1)
        : [];
      return serializeRule(toRuleRow(updated, authorRows[0]?.name ?? null), canViewIps(req));
    },
  );

  fast.delete(
    '/api/v1/banned-ips/:id',
    {
      schema: { params: idParam },
      config: {
        squadPermissions: ['ban'],
        audit: { action: 'banned_ip.delete', resource: 'banned_ip' },
      },
    },
    async (req, reply) => {
      const refusal = requireBanRuleKey(req, reply, 'mod:unban');
      if (refusal) return refusal;
      const [existing] = await app.db
        .select()
        .from(bannedIpRules)
        .where(eq(bannedIpRules.id, req.params.id))
        .limit(1);
      if (!existing) return reply.code(404).send({ error: 'rule_not_found' });
      req.auditSnapshots = { before: snapshot(existing), after: null };
      await app.db.delete(bannedIpRules).where(eq(bannedIpRules.id, req.params.id));
      return { ok: true };
    },
  );
};

export default bannedIpsRoutes;
