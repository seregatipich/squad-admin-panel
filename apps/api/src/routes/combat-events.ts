import { Readable } from 'node:stream';
import { COMBAT_EVENT_TYPES, combatEvents, players } from '@squad/db/schema';
import { and, asc, desc, eq, gte, inArray, lte, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { csvCell } from '../lib/csv.js';
import { playerNameMatch } from '../lib/player-name-search.js';
import { escapeLike } from '../lib/sql-like.js';

const LIMIT_MAX = 200;
const LIMIT_DEFAULT = 100;
const EXPORT_MAX = 100_000;
const EXPORT_BATCH = 1_000;
const COUNT_TIMEOUT_MS = 1_500;

const typeEnum = z.enum(COMBAT_EVENT_TYPES);
const boolFlag = z.enum(['true', 'false']);

const filterShape = {
  type: z.union([typeEnum, z.array(typeEnum)]).optional(),
  serverId: z.union([z.guid(), z.array(z.guid())]).optional(),
  matchId: z.guid().optional(),
  attackerPlayerId: z.guid().optional(),
  victimPlayerId: z.guid().optional(),
  playerId: z.guid().optional(),
  attackerName: z.string().trim().min(1).max(128).optional(),
  victimName: z.string().trim().min(1).max(128).optional(),
  weapon: z.string().trim().min(1).max(128).optional(),
  teamkillsOnly: boolFlag.optional(),
  /** `true` drops teamkill events (the "kills" view; teamkills have their own). */
  excludeTeamkills: boolFlag.optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
};

const filterSchema = z.object(filterShape);

/**
 * `sort=time` (default) pages newest first. `sort=damage` orders by damage in
 * `dir` (default `desc`) with the event id as tiebreaker, over events that
 * carry a damage value only, and pages with a (damage, id) keyset cursor.
 */
const listQuery = filterSchema.extend({
  limit: z.coerce.number().int().min(1).max(LIMIT_MAX).default(LIMIT_DEFAULT),
  cursor: z.string().min(1).optional(),
  sort: z.enum(['time', 'damage']).default('time'),
  dir: z.enum(['asc', 'desc']).default('desc'),
});

const exportQuery = filterSchema.extend({ format: z.literal('csv').default('csv') });

type FilterQuery = z.infer<typeof filterSchema>;
type ListQuery = z.infer<typeof listQuery>;

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function encodeCursor(occurredAt: Date, id: bigint): string {
  return Buffer.from(`${occurredAt.toISOString()}~${id.toString()}`).toString('base64url');
}

function decodeCursor(raw: string): { occurredAt: Date; id: bigint } | null {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const sep = decoded.lastIndexOf('~');
    if (sep < 0) return null;
    const occurredAt = new Date(decoded.slice(0, sep));
    if (Number.isNaN(occurredAt.getTime())) return null;
    return { occurredAt, id: BigInt(decoded.slice(sep + 1)) };
  } catch {
    return null;
  }
}

const DAMAGE_CURSOR_PREFIX = 'damage:';

function encodeDamageCursor(damage: string, id: bigint): string {
  return Buffer.from(`${DAMAGE_CURSOR_PREFIX}${damage}~${id.toString()}`).toString('base64url');
}

function decodeDamageCursor(raw: string): { damage: string; id: bigint } | null {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    if (!decoded.startsWith(DAMAGE_CURSOR_PREFIX)) return null;
    const sep = decoded.lastIndexOf('~');
    const damage = decoded.slice(DAMAGE_CURSOR_PREFIX.length, sep);
    if (sep < 0 || !/^-?\d+(\.\d+)?$/.test(damage)) return null;
    return { damage, id: BigInt(decoded.slice(sep + 1)) };
  } catch {
    return null;
  }
}

function combatGuard(req: FastifyRequest, reply: FastifyReply): { error: string } | null {
  if (!req.user) {
    reply.code(401);
    return { error: 'unauthenticated' };
  }
  if (!req.user.permissions.combatView) {
    reply.code(403);
    return { error: 'forbidden' };
  }
  return null;
}

function hasActiveFilters(query: FilterQuery): boolean {
  return (
    asArray(query.type).length > 0 ||
    asArray(query.serverId).length > 0 ||
    query.matchId !== undefined ||
    query.attackerPlayerId !== undefined ||
    query.victimPlayerId !== undefined ||
    query.playerId !== undefined ||
    query.attackerName !== undefined ||
    query.victimName !== undefined ||
    query.weapon !== undefined ||
    query.teamkillsOnly === 'true' ||
    query.excludeTeamkills === 'true' ||
    query.from !== undefined ||
    query.to !== undefined
  );
}

const combatEventsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();
  const attacker = alias(players, 'attacker');
  const victim = alias(players, 'victim');

  async function buildFilters(query: FilterQuery): Promise<{ clauses: SQL[]; empty: boolean }> {
    const clauses: SQL[] = [];

    const types = asArray(query.type);
    if (types.length > 0) clauses.push(inArray(combatEvents.eventType, types));

    const serverIds = asArray(query.serverId);
    if (serverIds.length > 0) clauses.push(inArray(combatEvents.serverId, serverIds));

    if (query.matchId !== undefined) clauses.push(eq(combatEvents.matchUuid, query.matchId));
    if (query.attackerPlayerId)
      clauses.push(eq(combatEvents.attackerPlayerId, query.attackerPlayerId));
    if (query.victimPlayerId) clauses.push(eq(combatEvents.victimPlayerId, query.victimPlayerId));

    if (query.playerId) {
      const playerMatch = or(
        eq(combatEvents.attackerPlayerId, query.playerId),
        eq(combatEvents.victimPlayerId, query.playerId),
      );
      if (playerMatch) clauses.push(playerMatch);
    }

    if (query.attackerName) {
      const byName = playerNameMatch(combatEvents.attackerPlayerId, query.attackerName);
      if (!byName) return { clauses, empty: true };
      clauses.push(byName);
    }

    if (query.victimName) {
      const byName = playerNameMatch(combatEvents.victimPlayerId, query.victimName);
      if (!byName) return { clauses, empty: true };
      clauses.push(byName);
    }

    if (query.weapon) {
      const pattern = `%${escapeLike(query.weapon)}%`;
      clauses.push(sql`${combatEvents.weapon} ILIKE ${pattern}`);
    }

    if (query.teamkillsOnly === 'true') clauses.push(eq(combatEvents.isTeamkill, true));
    if (query.excludeTeamkills === 'true') clauses.push(eq(combatEvents.isTeamkill, false));
    if (query.from) clauses.push(gte(combatEvents.occurredAt, query.from));
    if (query.to) clauses.push(lte(combatEvents.occurredAt, query.to));

    return { clauses, empty: false };
  }

  /**
   * Sum of the planner's row estimates over every partition. A partition that
   * was never analysed reports `reltuples = -1`; counting it would pull the sum
   * below the real size, so only positive estimates are summed.
   */
  async function estimateTotal(): Promise<number> {
    const rows = await app.db.execute<{ est: string }>(sql`
      SELECT COALESCE(SUM(c.reltuples) FILTER (WHERE c.reltuples > 0), 0)::bigint AS est
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'combat_events'::regclass
    `);
    const first = (rows as unknown as { est: string }[])[0];
    return first ? Number(first.est) : 0;
  }

  /**
   * Row count behind the list header: the planner estimate for an unfiltered
   * log, an exact count (bounded by `COUNT_TIMEOUT_MS`) for a filtered one.
   * A filtered count that times out answers `null`: the estimate ignores the
   * filters, so showing it next to a filtered list would be off by orders of
   * magnitude.
   */
  async function approxTotal(query: FilterQuery, where: SQL | undefined): Promise<number | null> {
    if (!hasActiveFilters(query)) return estimateTotal();
    try {
      return await app.db.transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${COUNT_TIMEOUT_MS}`));
        const rows = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(combatEvents)
          .where(where);
        return rows[0]?.total ?? 0;
      });
    } catch {
      return null;
    }
  }

  fast.get(
    '/api/v1/combat-events',
    { schema: { querystring: listQuery }, config: { audit: false } },
    async (req, reply) => {
      const denied = combatGuard(req, reply);
      if (denied) return denied;

      const query: ListQuery = req.query;
      const { clauses, empty } = await buildFilters(query);
      if (empty) return { rows: [], nextCursor: null, approxTotal: 0 };

      const baseWhere = clauses.length > 0 ? and(...clauses) : undefined;

      const damageSort = query.sort === 'damage';
      const pageClauses = [...clauses];
      if (damageSort) pageClauses.push(sql`${combatEvents.damage} IS NOT NULL`);
      if (query.cursor) {
        if (damageSort) {
          const cursor = decodeDamageCursor(query.cursor);
          if (!cursor) {
            reply.code(400);
            return { error: 'invalid_cursor' };
          }
          const cursorId = cursor.id.toString();
          pageClauses.push(
            query.dir === 'desc'
              ? sql`(${combatEvents.damage} < ${cursor.damage}::numeric OR (${combatEvents.damage} = ${cursor.damage}::numeric AND ${combatEvents.id} < ${cursorId}::bigint))`
              : sql`(${combatEvents.damage} > ${cursor.damage}::numeric OR (${combatEvents.damage} = ${cursor.damage}::numeric AND ${combatEvents.id} > ${cursorId}::bigint))`,
          );
        } else {
          const cursor = decodeCursor(query.cursor);
          if (!cursor) {
            reply.code(400);
            return { error: 'invalid_cursor' };
          }
          const cursorAt = cursor.occurredAt.toISOString();
          const cursorId = cursor.id.toString();
          pageClauses.push(
            sql`(${combatEvents.occurredAt} < ${cursorAt}::timestamptz OR (${combatEvents.occurredAt} = ${cursorAt}::timestamptz AND ${combatEvents.id} < ${cursorId}::bigint))`,
          );
        }
      }

      const pageWhere = pageClauses.length > 0 ? and(...pageClauses) : undefined;
      const rows = await app.db
        .select({
          id: combatEvents.id,
          eventType: combatEvents.eventType,
          serverId: combatEvents.serverId,
          matchId: combatEvents.matchUuid,
          weapon: combatEvents.weapon,
          damage: combatEvents.damage,
          attackerKit: combatEvents.attackerKit,
          victimVehicle: combatEvents.victimVehicle,
          attackerVehicle: combatEvents.attackerVehicle,
          isTeamkill: combatEvents.isTeamkill,
          occurredAt: combatEvents.occurredAt,
          attackerId: combatEvents.attackerPlayerId,
          attackerName: attacker.canonicalName,
          victimId: combatEvents.victimPlayerId,
          victimName: victim.canonicalName,
        })
        .from(combatEvents)
        .leftJoin(attacker, eq(attacker.id, combatEvents.attackerPlayerId))
        .leftJoin(victim, eq(victim.id, combatEvents.victimPlayerId))
        .where(pageWhere)
        .orderBy(
          ...(damageSort
            ? query.dir === 'desc'
              ? [desc(combatEvents.damage), desc(combatEvents.id)]
              : [asc(combatEvents.damage), asc(combatEvents.id)]
            : [desc(combatEvents.occurredAt), desc(combatEvents.id)]),
        )
        .limit(query.limit);

      const last = rows.length === query.limit ? rows[rows.length - 1] : null;
      return {
        rows: rows.map((row) => ({
          id: Number(row.id),
          eventType: row.eventType,
          serverId: row.serverId,
          matchId: row.matchId,
          weapon: row.weapon,
          damage: row.damage,
          attackerKit: row.attackerKit,
          victimVehicle: row.victimVehicle,
          attackerVehicle: row.attackerVehicle,
          isTeamkill: row.isTeamkill,
          occurredAt: row.occurredAt.toISOString(),
          attacker: row.attackerId
            ? { player_id: row.attackerId, current_name: row.attackerName }
            : null,
          victim: row.victimId ? { player_id: row.victimId, current_name: row.victimName } : null,
        })),
        nextCursor: last
          ? damageSort
            ? encodeDamageCursor(String(last.damage), last.id)
            : encodeCursor(last.occurredAt, last.id)
          : null,
        // The count is the same for every page of one filter set, so it is
        // computed for the first page only; cursor pages answer null and the
        // client keeps the first page's value (#144).
        approxTotal: query.cursor ? null : await approxTotal(query, baseWhere),
      };
    },
  );

  fast.get(
    '/api/v1/combat-events/export',
    { schema: { querystring: exportQuery }, config: { audit: false } },
    async (req, reply) => {
      const denied = combatGuard(req, reply);
      if (denied) {
        reply.header('content-type', 'application/json; charset=utf-8');
        return denied;
      }

      const { clauses, empty } = await buildFilters(req.query);
      const stamp = new Date().toISOString().slice(0, 10);
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="combat-events-${stamp}.csv"`);

      const db = app.db;
      const stream = Readable.from(csvRows(db, clauses, empty), { objectMode: false });
      return reply.send(stream);
    },
  );

  async function* csvRows(
    db: typeof app.db,
    baseClauses: SQL[],
    empty: boolean,
  ): AsyncGenerator<string> {
    yield `${CSV_COLUMNS.join(',')}\r\n`;
    if (empty) return;

    let cursor: { occurredAt: Date; id: bigint } | null = null;
    let remaining = EXPORT_MAX;

    while (remaining > 0) {
      const batchSize = Math.min(EXPORT_BATCH, remaining);
      const pageClauses = [...baseClauses];
      if (cursor) {
        const cursorAt = cursor.occurredAt.toISOString();
        const cursorId = cursor.id.toString();
        pageClauses.push(
          sql`(${combatEvents.occurredAt} < ${cursorAt}::timestamptz OR (${combatEvents.occurredAt} = ${cursorAt}::timestamptz AND ${combatEvents.id} < ${cursorId}::bigint))`,
        );
      }
      const where = pageClauses.length > 0 ? and(...pageClauses) : undefined;
      const rows = await db
        .select({
          id: combatEvents.id,
          eventType: combatEvents.eventType,
          serverId: combatEvents.serverId,
          matchId: combatEvents.matchUuid,
          occurredAt: combatEvents.occurredAt,
          attackerId: combatEvents.attackerPlayerId,
          attackerName: attacker.canonicalName,
          victimId: combatEvents.victimPlayerId,
          victimName: victim.canonicalName,
          weapon: combatEvents.weapon,
          damage: combatEvents.damage,
          attackerKit: combatEvents.attackerKit,
          victimVehicle: combatEvents.victimVehicle,
          attackerVehicle: combatEvents.attackerVehicle,
          isTeamkill: combatEvents.isTeamkill,
        })
        .from(combatEvents)
        .leftJoin(attacker, eq(attacker.id, combatEvents.attackerPlayerId))
        .leftJoin(victim, eq(victim.id, combatEvents.victimPlayerId))
        .where(where)
        .orderBy(desc(combatEvents.occurredAt), desc(combatEvents.id))
        .limit(batchSize);

      const tail = rows.at(-1);
      if (!tail) break;

      let chunk = '';
      for (const row of rows) chunk += `${csvRow(row)}\r\n`;
      yield chunk;

      cursor = { occurredAt: tail.occurredAt, id: tail.id };
      remaining -= rows.length;
      if (rows.length < batchSize) break;
    }
  }
};

const CSV_COLUMNS = [
  'id',
  'event_type',
  'server_id',
  'match_id',
  'occurred_at',
  'attacker_player_id',
  'attacker_name',
  'victim_player_id',
  'victim_name',
  'victim_vehicle',
  'attacker_vehicle',
  'weapon',
  'damage',
  'attacker_kit',
  'is_teamkill',
] as const;

interface CsvSourceRow {
  id: bigint;
  eventType: string;
  serverId: string;
  matchId: string | null;
  occurredAt: Date;
  attackerId: string | null;
  attackerName: string | null;
  victimId: string | null;
  victimName: string | null;
  weapon: string | null;
  damage: string | null;
  attackerKit: string | null;
  victimVehicle: string | null;
  attackerVehicle: string | null;
  isTeamkill: boolean;
}

function csvRow(row: CsvSourceRow): string {
  const cells = [
    Number(row.id),
    row.eventType,
    row.serverId,
    row.matchId,
    row.occurredAt.toISOString(),
    row.attackerId,
    row.attackerName,
    row.victimId,
    row.victimName,
    row.victimVehicle,
    row.attackerVehicle,
    row.weapon,
    row.damage,
    row.attackerKit,
    row.isTeamkill,
  ];
  return cells.map(csvCell).join(',');
}

export default combatEventsRoutes;
