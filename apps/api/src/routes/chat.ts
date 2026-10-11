import { CHAT_SCOPES, CHAT_SOURCES, chatMessages, players } from '@squad/db/schema';
import { and, desc, eq, gte, inArray, lte, ne, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { boundedCount } from '../lib/bounded-count.js';
import { canViewPlayerIds } from '../lib/ip-visibility.js';
import { panelGuard } from '../lib/panel-guard.js';
import { playerNameMatch } from '../lib/player-name-search.js';
import { escapeLike } from '../lib/sql-like.js';

const LIMIT_MAX = 300;
const LIMIT_DEFAULT = 100;
/** Longest `/chat/messages/count` may run before it answers `count: null`. */
const COUNT_TIMEOUT_MS = 1_500;
/** A SteamID64 is always 17 digits, so it always fits Postgres int8 (#119). */
const STEAM_ID_RE = /^\d{17}$/;
/** Largest value of Postgres `bigint`; a cursor id past it would 500 in SQL. */
const INT8_MAX = 9_223_372_036_854_775_807n;

const scopeEnum = z.enum(CHAT_SCOPES);
const sourceEnum = z.enum(CHAT_SOURCES);
const boolFlag = z.enum(['true', 'false']);

const listQuery = z.object({
  serverId: z.union([z.guid(), z.array(z.guid())]).optional(),
  scope: z.union([scopeEnum, z.array(scopeEnum)]).optional(),
  playerId: z.guid().optional(),
  playerQuery: z.string().trim().min(1).max(128).optional(),
  text: z.string().min(1).max(500).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  flaggedOnly: boolFlag.optional(),
  source: sourceEnum.optional(),
  limit: z.coerce.number().int().min(1).max(LIMIT_MAX).default(LIMIT_DEFAULT),
  cursor: z.string().min(1).max(512).optional(),
});

const countQuery = listQuery.pick({
  serverId: true,
  scope: true,
  playerId: true,
  playerQuery: true,
  text: true,
  from: true,
  to: true,
  flaggedOnly: true,
  source: true,
});

type ListQuery = z.infer<typeof listQuery>;
type CountQuery = z.infer<typeof countQuery>;

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function encodeCursor(sentAt: Date, id: bigint): string {
  return Buffer.from(`${sentAt.toISOString()}~${id.toString()}`).toString('base64url');
}

function decodeCursor(raw: string): { sentAt: Date; id: bigint } | null {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const sep = decoded.lastIndexOf('~');
    if (sep < 0) return null;
    const sentAt = new Date(decoded.slice(0, sep));
    if (Number.isNaN(sentAt.getTime())) return null;
    const rawId = decoded.slice(sep + 1);
    if (!/^\d{1,19}$/.test(rawId)) return null;
    const id = BigInt(rawId);
    if (id > INT8_MAX) return null;
    return { sentAt, id };
  } catch {
    return null;
  }
}

/**
 * `direct` rows are private player-to-player messages, so reading them takes
 * `player:view` on top of the archive's `events:view` (#157). An explicit
 * request for the scope without it is refused; an unscoped query silently
 * leaves those rows out (see {@link chatRoutes}' `buildFilters`).
 *
 * @returns the 403 body to send, or `null` when the request may proceed.
 */
function directScopeGuard(
  req: FastifyRequest,
  reply: FastifyReply,
  query: CountQuery,
): { error: string; required: string } | null {
  if (canViewPlayerIds(req) || !asArray(query.scope).includes('direct')) return null;
  reply.code(403);
  return { error: 'forbidden', required: 'player:view' };
}

const chatRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  /**
   * Chat rows of the player(s) `query` names: an exact SteamID64 or EOS id,
   * or a (normalised) nickname substring over current and past names. Kept
   * as subqueries so no id list is materialised (audit #117/#118).
   */
  function playerQueryClause(query: string): SQL | undefined {
    const alternatives: SQL[] = [];
    if (STEAM_ID_RE.test(query)) {
      alternatives.push(
        inArray(
          chatMessages.playerId,
          app.db
            .select({ id: players.id })
            .from(players)
            .where(eq(players.steamId64, BigInt(query))),
        ),
      );
    }
    alternatives.push(
      inArray(
        chatMessages.playerId,
        app.db.select({ id: players.id }).from(players).where(eq(players.eosId, query)),
      ),
    );
    const byName = playerNameMatch(chatMessages.playerId, query);
    if (byName) alternatives.push(byName);
    return or(...alternatives);
  }

  /**
   * @param includeDirect - whether the caller may read `direct` rows; an
   *   unscoped query without it excludes them.
   */
  function buildFilters(query: CountQuery, includeDirect: boolean): SQL | undefined {
    const clauses: SQL[] = [];

    if (query.playerId) clauses.push(eq(chatMessages.playerId, query.playerId));

    const serverIds = asArray(query.serverId);
    if (serverIds.length > 0) clauses.push(inArray(chatMessages.serverId, serverIds));

    const scopes = asArray(query.scope);
    if (scopes.length > 0) clauses.push(inArray(chatMessages.scope, scopes));
    else if (!includeDirect) clauses.push(ne(chatMessages.scope, 'direct'));

    if (query.source) clauses.push(eq(chatMessages.source, query.source));
    if (query.flaggedOnly === 'true') clauses.push(eq(chatMessages.isFlagged, true));
    if (query.from) clauses.push(gte(chatMessages.sentAt, query.from));
    if (query.to) clauses.push(lte(chatMessages.sentAt, query.to));

    if (query.text) {
      const pattern = `%${escapeLike(query.text)}%`;
      clauses.push(sql`${chatMessages.message} ILIKE ${pattern}`);
    }

    if (query.playerQuery) {
      const byPlayer = playerQueryClause(query.playerQuery);
      if (byPlayer) clauses.push(byPlayer);
    }

    return clauses.length > 0 ? and(...clauses) : undefined;
  }

  fast.get(
    '/api/v1/chat/messages',
    {
      schema: { querystring: listQuery },
      config: { audit: false, permissions: ['events:view'] },
    },
    async (req, reply) => {
      const denied = panelGuard(req, reply) ?? directScopeGuard(req, reply, req.query);
      if (denied) return denied;

      const query: ListQuery = req.query;
      const where = buildFilters(query, canViewPlayerIds(req));

      const clauses: SQL[] = where ? [where] : [];
      if (query.cursor) {
        const cursor = decodeCursor(query.cursor);
        if (!cursor) {
          reply.code(400);
          return { error: 'invalid_cursor' };
        }
        const cursorSentAt = cursor.sentAt.toISOString();
        const cursorId = cursor.id.toString();
        clauses.push(
          sql`(${chatMessages.sentAt}, ${chatMessages.id}) < (${cursorSentAt}::timestamptz, ${cursorId}::bigint)`,
        );
      }

      const whereClause = clauses.length > 0 ? and(...clauses) : undefined;
      const rows = await app.db
        .select({
          id: chatMessages.id,
          serverId: chatMessages.serverId,
          scope: chatMessages.scope,
          message: chatMessages.message,
          source: chatMessages.source,
          isFlagged: chatMessages.isFlagged,
          teamId: chatMessages.teamId,
          squadId: chatMessages.squadId,
          sentAt: chatMessages.sentAt,
          playerId: chatMessages.playerId,
          nickname: players.canonicalName,
        })
        .from(chatMessages)
        .innerJoin(players, eq(players.id, chatMessages.playerId))
        .where(whereClause)
        .orderBy(desc(chatMessages.sentAt), desc(chatMessages.id))
        .limit(query.limit);

      const last = rows.length === query.limit ? rows[rows.length - 1] : null;
      return {
        items: rows.map((row) => ({
          id: Number(row.id),
          serverId: row.serverId,
          scope: row.scope,
          message: row.message,
          source: row.source,
          isFlagged: row.isFlagged,
          teamId: row.teamId,
          squadId: row.squadId,
          sentAt: row.sentAt.toISOString(),
          player: { id: row.playerId, nickname: row.nickname },
        })),
        next_cursor: last ? encodeCursor(last.sentAt, last.id) : null,
      };
    },
  );

  fast.get(
    '/api/v1/chat/messages/count',
    {
      schema: { querystring: countQuery },
      config: { audit: false, permissions: ['events:view'] },
    },
    async (req, reply) => {
      const denied = panelGuard(req, reply) ?? directScopeGuard(req, reply, req.query);
      if (denied) return denied;

      const where = buildFilters(req.query, canViewPlayerIds(req));

      // The archive is the largest append-only table and a filter such as a
      // one- or two-character text (no trigram can serve it) counts most of
      // it; past the timeout the count is unknown (`null`).
      const count = await boundedCount(app.db, COUNT_TIMEOUT_MS, async (tx) => {
        const countRows = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(chatMessages)
          .where(where);
        return countRows[0]?.total ?? 0;
      });
      return { count };
    },
  );
};

export default chatRoutes;
