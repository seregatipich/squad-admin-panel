import { setImmediate } from 'node:timers/promises';
import { auditLog, players } from '@squad/db/schema';
import { desc, eq, lt, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  AUDIT_CHAIN_COLUMNS_SQL,
  type AuditChainRow,
  AuditChainVerifier,
} from '../lib/audit-chain.js';
import { canViewIps } from '../lib/ip-visibility.js';

/** Redis key that serialises `GET /api/v1/audit/verify-chain` runs. */
export const AUDIT_VERIFY_LOCK_KEY = 'audit:verify-chain:lock';
/** Upper bound on one verification; the lock expires even if the process dies mid-run. */
const AUDIT_VERIFY_LOCK_TTL_MS = 10 * 60_000;
const AUDIT_VERIFY_BATCH_SIZE = 5_000;
/**
 * Compare-and-delete: a run whose lock expired mid-verification must not delete the lock of the
 * run that took it over.
 */
const AUDIT_VERIFY_UNLOCK_SCRIPT = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/**
 * Up to this many rows `GET /api/v1/audit` counts exactly; past it `total`
 * is the planner's `pg_class.reltuples` estimate (`total_is_estimate: true`).
 * Counting stops at the cap, so the per-poll cost stays bounded however long
 * the append-only log grows.
 */
export const AUDIT_EXACT_COUNT_CAP = 10_000;

/**
 * Deepest row (`(page - 1) * page_size`) the OFFSET pagination reaches; a
 * deeper `page` answers 400. Postgres reads and discards every skipped row
 * (0.9 s at an offset of 900 000), and the keyset `cursor` has no such limit.
 */
export const AUDIT_MAX_OFFSET = 100_000;

/**
 * Redis key holding the last `GET /api/v1/audit` total as `{ total, isEstimate, newestId }`. The list
 * takes no filters, so one total (no user data) is shared by every caller. `newestId` is the
 * `audit_log.id` the total was counted at: the log is append-only, so an entry is valid exactly while
 * that is still the newest row.
 */
export const AUDIT_TOTAL_CACHE_KEY = 'audit:list:total';
/** How long a cached total is kept; a new audit row invalidates it sooner. */
const AUDIT_TOTAL_CACHE_TTL_SECONDS = 30;

interface AuditTotal {
  total: number;
  isEstimate: boolean;
}

interface CachedAuditTotal extends AuditTotal {
  newestId: string;
}

function parseCachedTotal(raw: string | null): CachedAuditTotal | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { total, isEstimate, newestId } = parsed as Partial<CachedAuditTotal>;
    return typeof total === 'number' &&
      typeof isEstimate === 'boolean' &&
      typeof newestId === 'string'
      ? { total, isEstimate, newestId }
      : null;
  } catch {
    return null;
  }
}

/**
 * `page` + `page_size` is the original OFFSET pagination. `cursor` (an `id`
 * from a previous `next_cursor`) switches to keyset pagination: rows with a
 * smaller id, newest first, with no OFFSET scan; `page` is then ignored.
 */
const listQuery = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    page_size: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z
      .string()
      .regex(/^\d{1,19}$/)
      .optional(),
  })
  .refine((query) => (query.page - 1) * query.page_size <= AUDIT_MAX_OFFSET, {
    message: `page is past the ${AUDIT_MAX_OFFSET}-row OFFSET window; use cursor`,
    path: ['page'],
  });

/**
 * Optional external anchor for `verify-chain`: the `head` a previous
 * run returned and the operator recorded outside the database. Both or neither.
 */
const verifyChainQuery = z
  .object({
    anchor_id: z
      .string()
      .regex(/^\d{1,19}$/)
      .optional(),
    anchor_hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .refine((query) => (query.anchor_id === undefined) === (query.anchor_hash === undefined), {
    message: 'anchor_id and anchor_hash must be given together',
  });

const auditRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();
  /**
   * Lists audit rows newest first. Returns `{ items, total, total_is_estimate,
   * page, page_size, next_cursor }`: `next_cursor` is the last item's id when
   * more rows follow (pass it back as `cursor` for an OFFSET-free next page),
   * else `null`; see {@link auditTotal} for `total`. `actor_name` is the player's
   * canonical name when a person did it, otherwise `null`. `actor_ip` is `null`
   * unless the caller also holds `player:view_ips`, like every other IP read.
   */
  fast.get(
    '/api/v1/audit',
    {
      config: { permissions: ['audit:view'], audit: false },
      schema: { querystring: listQuery },
    },
    async (req) => {
      const { page, page_size, cursor } = req.query;
      const rows = await app.db
        .select({
          id: auditLog.id,
          created_at: auditLog.createdAt,
          actor_kind: auditLog.actorKind,
          actor_player_id: auditLog.actorPlayerId,
          actor_token_id: auditLog.actorTokenId,
          actor_system_label: auditLog.actorSystemLabel,
          actor_name: players.canonicalName,
          actor_ip: auditLog.actorIp,
          action_type: auditLog.actionType,
          target_type: auditLog.targetType,
          target_id: auditLog.targetId,
          context: auditLog.context,
          status_code: auditLog.statusCode,
          duration_ms: auditLog.durationMs,
          prev_hash: sql<string | null>`encode(${auditLog.prevHash}, 'hex')`,
          row_hash: sql<string>`encode(${auditLog.rowHash}, 'hex')`,
        })
        .from(auditLog)
        .leftJoin(players, eq(players.id, auditLog.actorPlayerId))
        .where(cursor === undefined ? undefined : lt(auditLog.id, BigInt(cursor)))
        .orderBy(desc(auditLog.id))
        .limit(page_size + 1)
        .offset(cursor === undefined ? (page - 1) * page_size : 0);
      const hasMore = rows.length > page_size;
      const showIps = canViewIps(req);
      const items = rows.slice(0, page_size).map((r) => ({
        ...r,
        id: String(r.id),
        actor_player_id: r.actor_player_id ?? null,
        actor_name: r.actor_name ?? null,
        actor_ip: showIps ? r.actor_ip : null,
      }));
      const { total, isEstimate } = await auditTotal();
      return {
        items,
        total,
        total_is_estimate: isEstimate,
        page,
        page_size,
        next_cursor: hasMore ? (items.at(-1)?.id ?? null) : null,
      };
    },
  );

  /**
   * {@link countAuditLog} behind a Redis cache: the list is polled every few seconds by every open
   * tab. The entry is served only while the newest `audit_log.id` (an index lookup) is the one it was
   * counted at, so `total` is never stale; it also expires after {@link AUDIT_TOTAL_CACHE_TTL_SECONDS}.
   * A Redis failure only costs the cache: the count is computed and served anyway.
   */
  async function auditTotal(): Promise<AuditTotal> {
    const newestId = await newestAuditId();
    const cached = parseCachedTotal(
      await app.redis.get(AUDIT_TOTAL_CACHE_KEY).catch((err: unknown) => {
        app.log.warn({ err }, 'audit total cache read failed');
        return null;
      }),
    );
    if (cached && cached.newestId === newestId) {
      return { total: cached.total, isEstimate: cached.isEstimate };
    }
    const counted = await countAuditLog();
    await app.redis
      .set(
        AUDIT_TOTAL_CACHE_KEY,
        JSON.stringify({ ...counted, newestId }),
        'EX',
        AUDIT_TOTAL_CACHE_TTL_SECONDS,
      )
      .catch((err: unknown) => app.log.warn({ err }, 'audit total cache write failed'));
    return counted;
  }

  /** Newest `audit_log.id` as text (`'0'` for an empty log); a primary-key index lookup. */
  async function newestAuditId(): Promise<string> {
    const [row] = await app.db.execute<{ id: string | null }>(
      sql`SELECT max(id)::text AS id FROM audit_log`,
    );
    return row?.id ?? '0';
  }

  /**
   * `total` for the audit list: the whole log, so a client can page past
   * the first `page_size` rows. The list is polled every few seconds, and an
   * exact `count(*)` over the ever-growing append-only `audit_log` costs a
   * full scan per poll, so rows are counted exactly only up to
   * {@link AUDIT_EXACT_COUNT_CAP}; a larger log reports the `reltuples`
   * estimate kept current by autovacuum/ANALYZE (never below the counted cap).
   */
  async function countAuditLog(): Promise<AuditTotal> {
    const [row] = await app.db.execute<{ capped: number; estimate: number }>(sql`
      SELECT
        (SELECT count(*) FROM (SELECT 1 FROM audit_log LIMIT ${AUDIT_EXACT_COUNT_CAP + 1}) capped)::int
          AS capped,
        (SELECT reltuples FROM pg_class WHERE oid = 'audit_log'::regclass)::float8 AS estimate
    `);
    const capped = Number(row?.capped ?? 0);
    if (capped <= AUDIT_EXACT_COUNT_CAP) return { total: capped, isEstimate: false };
    // reltuples is -1 on a never-analysed table; the counted cap is a floor.
    return { total: Math.max(Math.round(Number(row?.estimate ?? 0)), capped), isEstimate: true };
  }

  /**
   * Verifies the whole audit hash chain. Reads `audit_log` in keyset pages of
   * {@link AUDIT_VERIFY_BATCH_SIZE} inside one read-only REPEATABLE READ
   * transaction (a consistent snapshot, `created_at::text` rendered in UTC as
   * the trigger hashes it), yields the event loop between pages, and runs
   * one verification at a time: a concurrent call answers
   * `409 verify_in_progress`. The response carries the verified `head`
   * (last row id and hash) to record outside the database; passing it back as
   * `anchor_id` + `anchor_hash` later also detects a truncated tail or a
   * rewritten history (`reason: 'anchor'`).
   */
  fast.get(
    '/api/v1/audit/verify-chain',
    {
      config: { permissions: ['audit:view'], audit: false },
      schema: { querystring: verifyChainQuery },
    },
    async (req, reply) => {
      const { anchor_id, anchor_hash } = req.query;
      const acquired = await app.redis.set(
        AUDIT_VERIFY_LOCK_KEY,
        req.id,
        'PX',
        AUDIT_VERIFY_LOCK_TTL_MS,
        'NX',
      );
      if (acquired !== 'OK') return reply.code(409).send({ error: 'verify_in_progress' });
      try {
        const verifier = new AuditChainVerifier({
          anchor:
            anchor_id !== undefined && anchor_hash !== undefined
              ? { id: anchor_id, rowHashHex: anchor_hash }
              : undefined,
        });
        await app.db.transaction(
          async (tx) => {
            await tx.execute(sql`SET LOCAL "TimeZone" = 'UTC'`);
            // A keyset page of a large chain may outlast the API's 30 s
            // statement budget; the run as a whole is bounded by the lock TTL.
            await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${AUDIT_VERIFY_LOCK_TTL_MS}`));
            let cursor = '0';
            for (;;) {
              const rows = await tx.execute<AuditChainRow>(sql`
                SELECT ${sql.raw(AUDIT_CHAIN_COLUMNS_SQL)}
                FROM audit_log
                WHERE audit_log.id > ${cursor}::bigint
                -- Qualified: a bare id would sort by the id::text output column.
                ORDER BY audit_log.id ASC
                LIMIT ${AUDIT_VERIFY_BATCH_SIZE}
              `);
              const last = rows.at(-1);
              if (!last || !verifier.feed(rows)) return;
              cursor = last.id;
              await setImmediate();
            }
          },
          { isolationLevel: 'repeatable read', accessMode: 'read only' },
        );
        const result = verifier.result();
        return {
          ok: result.ok,
          checked: result.checked,
          broken_at: result.brokenAt,
          reason: result.reason,
          head: verifier.head && { id: verifier.head.id, row_hash: verifier.head.rowHashHex },
        };
      } finally {
        await app.redis.eval(AUDIT_VERIFY_UNLOCK_SCRIPT, 1, AUDIT_VERIFY_LOCK_KEY, req.id);
      }
    },
  );
};

export default auditRoutes;
