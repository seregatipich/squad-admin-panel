import { alertEvents, alertRules, ROLE_EXPIRY_ALERT_RULE_ID } from '@squad/db/schema';
import { and, desc, eq, isNull, ne, or } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';

// `role_expiring` (VIPSUB-4, #170) is deliberately NOT creatable here: the one
// system rule is seeded by migration 0092 and its events are produced by
// worker-role-expirer's reminder tick.
const ALERT_RULE_TYPES = [
  'server_crashed',
  'unusual_activity',
  'admin_login_new_ip',
  'custom',
] as const;
const ALERT_CHANNELS = ['email', 'webpush'] as const;
// Mirrors the alert_events_severity_chk DB constraint (packages/db/src/schema/alert-rules.ts).
const ALERT_EVENT_SEVERITIES = ['info', 'warning', 'critical'] as const;

/**
 * Upper bound of an `unusual_activity` counting window: one day. The worker
 * (`apps/workers/log-ingest/src/alerts/store.ts`) only requires a positive
 * number; the cap keeps its per-server Redis window bounded.
 */
const MAX_UNUSUAL_WINDOW_MINUTES = 1440;

const configSchema = z.record(z.string(), z.unknown());

interface ConfigIssue {
  path: string[];
  message: string;
}

/**
 * Per-type config requirements the alert engine relies on. A rule whose config
 * fails them never fires (the engine silently returns null), so both create
 * and update (#81) must reject such a config instead of storing it.
 *
 * @param type - the rule's type (for an update: the stored, immutable type).
 * @param config - the candidate config object.
 * @returns the violations; empty when the config is acceptable.
 */
function configIssues(type: string, config: Record<string, unknown>): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  if (type === 'custom') {
    const kind = config.eventKind;
    if (typeof kind !== 'string' || kind.trim().length === 0) {
      issues.push({
        path: ['config', 'eventKind'],
        message: 'custom rules require a non-empty eventKind',
      });
    }
    const threshold = config.threshold;
    if (threshold !== undefined && (typeof threshold !== 'number' || threshold < 0)) {
      issues.push({
        path: ['config', 'threshold'],
        message: 'config.threshold must be a non-negative number',
      });
    }
    const severity = config.severity;
    if (severity !== undefined && !ALERT_EVENT_SEVERITIES.includes(severity as never)) {
      issues.push({
        path: ['config', 'severity'],
        message: `config.severity must be one of ${ALERT_EVENT_SEVERITIES.join(', ')}`,
      });
    }
  }
  if (type === 'unusual_activity') {
    const threshold = config.connectThreshold;
    if (typeof threshold !== 'number' || threshold <= 0) {
      issues.push({
        path: ['config', 'connectThreshold'],
        message: 'unusual_activity rules require a positive connectThreshold',
      });
    }
    // Optional: the worker falls back to its default window when it is absent.
    const windowMinutes = config.windowMinutes;
    if (
      windowMinutes !== undefined &&
      (typeof windowMinutes !== 'number' ||
        windowMinutes <= 0 ||
        windowMinutes > MAX_UNUSUAL_WINDOW_MINUTES)
    ) {
      issues.push({
        path: ['config', 'windowMinutes'],
        message: `config.windowMinutes must be a number in (0, ${MAX_UNUSUAL_WINDOW_MINUTES}]`,
      });
    }
  }
  return issues;
}

const createBody = z
  .object({
    name: z.string().trim().min(1).max(128),
    type: z.enum(ALERT_RULE_TYPES),
    config: configSchema.default({}),
    channels: z.array(z.enum(ALERT_CHANNELS)).max(2).default([]),
    enabled: z.boolean().default(true),
  })
  .superRefine((value, ctx) => {
    for (const issue of configIssues(value.type, value.config)) {
      ctx.addIssue({ code: 'custom', ...issue });
    }
  });

const updateBody = z
  .object({
    name: z.string().trim().min(1).max(128).optional(),
    config: configSchema.optional(),
    channels: z.array(z.enum(ALERT_CHANNELS)).max(2).optional(),
    enabled: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    const severity = value.config?.severity;
    if (severity !== undefined && !ALERT_EVENT_SEVERITIES.includes(severity as never)) {
      ctx.addIssue({
        code: 'custom',
        path: ['config', 'severity'],
        message: `config.severity must be one of ${ALERT_EVENT_SEVERITIES.join(', ')}`,
      });
    }
  });

const idParam = z.object({ id: z.guid() });
const historyQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  rule_id: z.guid().optional(),
});

interface RuleRow {
  id: string;
  name: string;
  type: string;
  config: unknown;
  channels: unknown;
  enabled: boolean;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function serializeRule(row: RuleRow) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    config: (row.config ?? {}) as Record<string, unknown>,
    channels: (row.channels ?? []) as string[],
    enabled: row.enabled,
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

function denyRead(req: FastifyRequest, reply: FastifyReply): boolean {
  if (!req.user) {
    reply.code(401).send({ error: 'unauthenticated' });
    return true;
  }
  if (!req.user.permissions.panelAccess) {
    reply.code(403).send({ error: 'forbidden' });
    return true;
  }
  return false;
}

const alertRulesRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/alert-rules',
    { config: { permissions: ['trigger:view'], audit: false } },
    async (req, reply) => {
      if (denyRead(req, reply)) return;
      const rows = (await app.db
        .select()
        .from(alertRules)
        .orderBy(desc(alertRules.createdAt))) as unknown as RuleRow[];
      return rows.map(serializeRule);
    },
  );

  fast.post(
    '/api/v1/alert-rules',
    {
      schema: { body: createBody },
      config: {
        permissions: ['role:edit'],
        audit: { action: 'alert_rule.create', resource: 'alert_rule' },
      },
    },
    async (req, reply) => {
      const id = uuidv7();
      const inserted = (await app.db
        .insert(alertRules)
        .values({
          id,
          name: req.body.name,
          type: req.body.type,
          config: req.body.config,
          channels: req.body.channels,
          enabled: req.body.enabled,
          createdBy: req.user?.playerId ?? null,
        })
        .returning()) as unknown as RuleRow[];
      const row = inserted[0];
      if (!row) {
        reply.code(500);
        return { error: 'insert_failed' };
      }
      reply.code(201);
      return serializeRule(row);
    },
  );

  fast.put(
    '/api/v1/alert-rules/:id',
    {
      schema: { params: idParam, body: updateBody },
      config: {
        permissions: ['role:edit'],
        audit: { action: 'alert_rule.update', resource: 'alert_rule' },
      },
    },
    async (req, reply) => {
      if (req.params.id === ROLE_EXPIRY_ALERT_RULE_ID) {
        reply.code(409);
        return { error: 'system_rule_immutable' };
      }
      const [current] = await app.db
        .select({ type: alertRules.type })
        .from(alertRules)
        .where(eq(alertRules.id, req.params.id))
        .limit(1);
      if (!current) {
        reply.code(404);
        return { error: 'alert_rule_not_found' };
      }
      if (req.body.config !== undefined) {
        const issues = configIssues(current.type, req.body.config);
        if (issues.length > 0) {
          reply.code(400);
          return { error: 'invalid_config', issues };
        }
      }
      const updates: Record<string, unknown> = { updatedAt: new Date() };
      if (req.body.name !== undefined) updates.name = req.body.name;
      if (req.body.config !== undefined) updates.config = req.body.config;
      if (req.body.channels !== undefined) updates.channels = req.body.channels;
      if (req.body.enabled !== undefined) updates.enabled = req.body.enabled;
      const updated = (await app.db
        .update(alertRules)
        .set(updates)
        .where(eq(alertRules.id, req.params.id))
        .returning()) as unknown as RuleRow[];
      const row = updated[0];
      if (!row) {
        reply.code(404);
        return { error: 'alert_rule_not_found' };
      }
      return serializeRule(row);
    },
  );

  fast.delete(
    '/api/v1/alert-rules/:id',
    {
      schema: { params: idParam },
      config: {
        permissions: ['role:edit'],
        audit: { action: 'alert_rule.delete', resource: 'alert_rule' },
      },
    },
    async (req, reply) => {
      if (req.params.id === ROLE_EXPIRY_ALERT_RULE_ID) {
        reply.code(409);
        return { error: 'system_rule_immutable' };
      }
      const deleted = await app.db
        .delete(alertRules)
        .where(eq(alertRules.id, req.params.id))
        .returning({ id: alertRules.id });
      if (deleted.length === 0) {
        reply.code(404);
        return { error: 'alert_rule_not_found' };
      }
      return { ok: true };
    },
  );

  fast.get(
    '/api/v1/alerts',
    {
      schema: { querystring: historyQuery },
      config: { permissions: ['trigger:view'], audit: false },
    },
    async (req, reply) => {
      if (denyRead(req, reply)) return;
      // `role_expiring` reminders are admin-audience alerts: hidden unless the
      // caller holds can_assign_roles (mirrors the live-bus frame gating).
      const canAssignRoles = req.user?.permissions.canAssignRoles ?? false;
      // `admin_login_new_ip` alerts (#19) record the admin's address; it is
      // an IP like any other and stays behind player:view_ips.
      const canViewIps = req.user?.permissions.permissions.has('player:view_ips') ?? false;
      const ruleFilter = req.query.rule_id ? eq(alertEvents.ruleId, req.query.rule_id) : undefined;
      const visibilityFilter = canAssignRoles
        ? undefined
        : or(isNull(alertRules.type), ne(alertRules.type, 'role_expiring'));
      const conditions =
        ruleFilter && visibilityFilter
          ? and(ruleFilter, visibilityFilter)
          : (ruleFilter ?? visibilityFilter);
      const rows = await app.db
        .select({
          id: alertEvents.id,
          rule_id: alertEvents.ruleId,
          rule_name: alertRules.name,
          rule_type: alertRules.type,
          triggered_at: alertEvents.triggeredAt,
          payload: alertEvents.payload,
          severity: alertEvents.severity,
          delivered: alertEvents.delivered,
        })
        .from(alertEvents)
        .leftJoin(alertRules, eq(alertEvents.ruleId, alertRules.id))
        .where(conditions)
        .orderBy(desc(alertEvents.triggeredAt))
        .limit(req.query.limit);
      return rows.map((row) => {
        const { ip, ...withoutIp } = (row.payload ?? {}) as Record<string, unknown>;
        return {
          id: row.id,
          rule_id: row.rule_id,
          rule_name: row.rule_name,
          rule_type: row.rule_type,
          triggered_at: row.triggered_at.toISOString(),
          payload: canViewIps && ip !== undefined ? { ...withoutIp, ip } : withoutIp,
          severity: row.severity,
          delivered: row.delivered,
        };
      });
    },
  );
};

export default alertRulesRoutes;
