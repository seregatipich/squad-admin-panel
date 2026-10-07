import { bannedIpRules, players } from '@squad/db/schema';
import {
  BANNED_IP_PATTERN_MAX,
  ipMatchesPattern,
  parseIpPattern,
} from '@squad/shared-config/banned-ips';
import { and, desc, eq, ilike, type SQL, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { panelGuard } from '../lib/panel-guard.js';
import { requestUser } from '../lib/request-user.js';
import { escapeLike } from '../lib/sql-like.js';

const idParam = z.object({ id: z.string().uuid() });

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

const checkQuery = z.object({
  ip: z.string().trim().min(1).max(BANNED_IP_PATTERN_MAX),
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

function serializeRule(row: RuleRow) {
  return {
    id: row.id,
    pattern: row.pattern,
    reason: row.reason,
    is_active: row.is_active,
    created_by: row.created_by,
    author_name: row.author_name,
    created_at: row.created_at.toISOString(),
    hit_count: row.hit_count,
    last_hit_at: row.last_hit_at ? row.last_hit_at.toISOString() : null,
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

function hasBanPermission(req: FastifyRequest): boolean {
  return req.user?.permissions.squadPermissions.has('ban') ?? false;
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
 * BANIP-1: CRUD for `banned_ip_rules`, mirroring `banned-names.ts`. Squad's
 * AdminBan cannot take an IP, so these rules are enforced by
 * worker-log-ingest kicking matching `player.connected` payloads; this API
 * only maintains the rule set. Mutations need the squad `ban` permission —
 * the same gate `banned-names` uses.
 */
const bannedIpsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/banned-ips',
    { schema: { querystring: listQuery }, config: { audit: false } },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;
      const { search, is_active, page, page_size } = req.query;
      const conditions: SQL[] = [];
      if (search) conditions.push(ilike(bannedIpRules.pattern, `%${escapeLike(search)}%`));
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
        items: rows.map(serializeRule),
        total: totalRows[0]?.c ?? 0,
        page,
        page_size,
        can_mutate: hasBanPermission(req),
      };
    },
  );

  // Whether an address currently matches an active rule — used by surfaces
  // that want a «IP забанен» badge next to the connect IP.
  fast.get(
    '/api/v1/banned-ips/check',
    { schema: { querystring: checkQuery }, config: { audit: false } },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;
      const rows = await app.db
        .select({
          id: bannedIpRules.id,
          pattern: bannedIpRules.pattern,
          reason: bannedIpRules.reason,
          is_active: bannedIpRules.isActive,
        })
        .from(bannedIpRules)
        .where(eq(bannedIpRules.isActive, true));
      const matched = rows.find((row) => {
        const parsed = parseIpPattern(row.pattern);
        return parsed !== null && ipMatchesPattern(req.query.ip, parsed);
      });
      return {
        matched: matched !== undefined,
        rule: matched ?? null,
        can_mutate: hasBanPermission(req),
      };
    },
  );

  fast.post(
    '/api/v1/banned-ips',
    {
      schema: { body: createBody },
      config: { audit: { action: 'banned_ip.create', resource: 'banned_ip' } },
    },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;
      const user = requestUser(req);
      if (!hasBanPermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'ban' };
      }
      const pattern = req.body.pattern;
      if (!parseIpPattern(pattern)) {
        reply.code(422);
        return { error: 'invalid_pattern', detail: 'нужен IPv4/IPv6 адрес или CIDR' };
      }
      const id = uuidv7();
      let inserted: typeof bannedIpRules.$inferSelect | undefined;
      try {
        const result = await app.db
          .insert(bannedIpRules)
          .values({
            id,
            pattern,
            reason: req.body.reason ? req.body.reason : null,
            isActive: req.body.is_active,
            createdBy: user.playerId,
          })
          .returning();
        inserted = result[0];
      } catch (err) {
        if (
          (err as { code?: string }).code === '23505' ||
          (err as { cause?: { code?: string } }).cause?.code === '23505'
        ) {
          reply.code(409);
          return { error: 'rule_already_exists' };
        }
        throw err;
      }
      if (!inserted) {
        reply.code(500);
        return { error: 'insert_failed' };
      }
      reply.code(201);
      req.auditSnapshots = { targetId: inserted.id, before: null, after: snapshot(inserted) };
      return serializeRule(toRuleRow(inserted, user.canonicalName));
    },
  );

  fast.patch(
    '/api/v1/banned-ips/:id',
    {
      schema: { params: idParam, body: updateBody },
      config: { audit: { action: 'banned_ip.update', resource: 'banned_ip' } },
    },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;
      if (!hasBanPermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'ban' };
      }
      const [existing] = await app.db
        .select()
        .from(bannedIpRules)
        .where(eq(bannedIpRules.id, req.params.id))
        .limit(1);
      if (!existing) {
        reply.code(404);
        return { error: 'rule_not_found' };
      }
      const updates: Partial<typeof bannedIpRules.$inferInsert> = {};
      if (req.body.pattern !== undefined) {
        if (!parseIpPattern(req.body.pattern)) {
          reply.code(422);
          return { error: 'invalid_pattern', detail: 'нужен IPv4/IPv6 адрес или CIDR' };
        }
        updates.pattern = req.body.pattern;
      }
      if (req.body.reason !== undefined) updates.reason = req.body.reason ? req.body.reason : null;
      if (req.body.is_active !== undefined) updates.isActive = req.body.is_active;

      let updated: typeof bannedIpRules.$inferSelect | undefined = existing;
      if (Object.keys(updates).length > 0) {
        try {
          const result = await app.db
            .update(bannedIpRules)
            .set(updates)
            .where(eq(bannedIpRules.id, req.params.id))
            .returning();
          updated = result[0];
        } catch (err) {
          if (
            (err as { code?: string }).code === '23505' ||
            (err as { cause?: { code?: string } }).cause?.code === '23505'
          ) {
            reply.code(409);
            return { error: 'rule_already_exists' };
          }
          throw err;
        }
      }
      if (!updated) {
        reply.code(404);
        return { error: 'rule_not_found' };
      }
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
    '/api/v1/banned-ips/:id',
    {
      schema: { params: idParam },
      config: { audit: { action: 'banned_ip.delete', resource: 'banned_ip' } },
    },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;
      if (!hasBanPermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'ban' };
      }
      const [existing] = await app.db
        .select()
        .from(bannedIpRules)
        .where(eq(bannedIpRules.id, req.params.id))
        .limit(1);
      if (!existing) {
        reply.code(404);
        return { error: 'rule_not_found' };
      }
      req.auditSnapshots = { before: snapshot(existing), after: null };
      await app.db.delete(bannedIpRules).where(eq(bannedIpRules.id, req.params.id));
      return { ok: true };
    },
  );
};

export default bannedIpsRoutes;
