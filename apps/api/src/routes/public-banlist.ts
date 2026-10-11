import { createHash } from 'node:crypto';
import type { DatabaseClient } from '@squad/db';
import { banlistPublicationSettings, moderationActions, players } from '@squad/db/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  BAN_LENGTH_UNIT_MILLISECONDS,
  type BanlistEntry,
  buildBanlistEntries,
  formatSquadBansCfg,
  type ModerationBanRow,
} from '../lib/banlist-publish.js';
import { readThroughJsonCache } from '../lib/redis-json-cache.js';

const SINGLETON_ID = 1;
const RATE_LIMIT_MAX = 30;
/** How long the built banlist is shared between requests. */
const BANLIST_CACHE_TTL_SECONDS = 15;

const querystring = z.object({
  format: z.enum(['squad_cfg', 'json']).default('squad_cfg'),
});

const author = alias(players, 'banlist_author');
const banLength = sql`btrim(${moderationActions.context} ->> 'ban_length')`;
const banLengthAmount = sql`substring(${banLength} from '^([0-9]+)')::numeric`;
const banLengthUnitMs = sql`CASE substring(${banLength} from '[smhdwMy]$') ${sql.join(
  Object.entries(BAN_LENGTH_UNIT_MILLISECONDS).map(
    ([unit, ms]) => sql`WHEN ${sql.raw(`'${unit}'`)} THEN ${sql.raw(String(ms))}`,
  ),
  sql` `,
)} ELSE ${sql.raw(String(BAN_LENGTH_UNIT_MILLISECONDS.d))} END`;

/**
 * Loads the unreverted `ban` rows that can still be published at `now`.
 *
 * Temporary bans that already expired are dropped in SQL — they never get a
 * `reverted_at`, so without this prefilter every request loaded the whole ban
 * history. The predicate mirrors `parseBanLengthToExpiry` (same grammar, same
 * unit table); a value it cannot parse is kept and left to
 * `buildBanlistEntries`, which stays the authority on what is published.
 * `numeric` arithmetic keeps absurdly long durations from overflowing.
 */
export async function loadPublishableBanRows(
  db: DatabaseClient,
  now: Date,
): Promise<ModerationBanRow[]> {
  const expired = sql`(
    ${banLength} ~ '^[0-9]+[smhdwMy]?$'
    AND ${banLengthAmount} > 0
    AND ${banLengthAmount} * ${banLengthUnitMs}
      <= extract(epoch FROM (${now.toISOString()}::timestamptz - ${moderationActions.createdAt})) * 1000
  )`;
  const rows = await db
    .select({
      playerId: players.id,
      steamId64: players.steamId64,
      eosId: players.eosId,
      nickname: players.canonicalName,
      reason: moderationActions.reason,
      context: moderationActions.context,
      createdAt: moderationActions.createdAt,
      revertedAt: moderationActions.revertedAt,
      authorName: author.canonicalName,
      authorSystemLabel: moderationActions.authorSystemLabel,
    })
    .from(moderationActions)
    .innerJoin(players, eq(players.id, moderationActions.playerId))
    .leftJoin(author, eq(author.id, moderationActions.authorPlayerId))
    .where(
      and(
        eq(moderationActions.actionType, 'ban'),
        isNull(moderationActions.revertedAt),
        sql`NOT coalesce(${expired}, false)`,
      ),
    );
  return rows.map((row) => {
    const context = (row.context ?? {}) as { ban_length?: unknown };
    return {
      playerId: row.playerId,
      steamId64: row.steamId64 != null ? String(row.steamId64) : null,
      eosId: row.eosId,
      nickname: row.nickname,
      reason: row.reason,
      banLength: typeof context.ban_length === 'string' ? context.ban_length : null,
      issuedAt: row.createdAt,
      revertedAt: row.revertedAt,
      admin: row.authorName ?? row.authorSystemLabel,
    };
  });
}

interface JsonBanEntry {
  steam_id64: string | null;
  eos_id: string | null;
  nickname: string | null;
  reason: string | null;
  issued_at: string;
  expires_at: string | null;
  admin: string | null;
}

function toJsonEntry(entry: BanlistEntry): JsonBanEntry {
  return {
    steam_id64: entry.steamId64,
    eos_id: entry.eosId,
    nickname: entry.nickname,
    reason: entry.reason,
    issued_at: entry.issuedAt.toISOString(),
    expires_at: entry.expiresAt ? entry.expiresAt.toISOString() : null,
    admin: entry.admin,
  };
}

function computeEtag(body: string): string {
  return `"${createHash('sha256').update(body).digest('hex')}"`;
}

/**
 * RFC 9110 §13.1.2 `If-None-Match` evaluation: the header is a
 * comma-separated list (or `*`) and uses weak comparison, so a `W/` prefix
 * on either side is ignored.
 */
function ifNoneMatchHits(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const strip = (tag: string) => tag.trim().replace(/^W\//, '');
  const target = strip(etag);
  return header.split(',').some((candidate) => {
    const tag = candidate.trim();
    return tag === '*' || strip(tag) === target;
  });
}

/**
 * Outbound banlist federation (CBAN-5): read-only, API-token-gated endpoint
 * publishing this panel's active bans so another instance can subscribe to
 * it as an `external_ban_sources` entry (CBAN-1/CBAN-2, `format=squad_bans_cfg`
 * or `json_generic`). Never publishes IP addresses or admin notes — only
 * `steam_id64`/`eos_id`/`nickname`/`reason`/`issued_at`/`expires_at`/`admin`.
 * Gated on the `banlist:read` scope (a normal `PermissionKey`, grantable to a
 * role or intersected into an API token like any other scope) and the
 * `banlist_publication_settings` master switch; the publish scope
 * (`all_active` vs `permanent_only`) is also read from that singleton row.
 */
/** Lets the authorised caller cache and revalidate the list, never a shared cache. */
const BANLIST_CACHE_CONTROL = 'private, no-cache';

const publicBanlistRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/public/banlist',
    {
      schema: {
        querystring,
        description:
          'Publishes this panel’s active bans for outbound federation (CBAN-5). ' +
          'Requires an API token (or session) with the `banlist:read` scope. ' +
          '`format=squad_cfg` returns `Banned:<SteamID64>:<unix-expiry> // <reason>` lines ' +
          'consumable by another instance’s ban-sync worker (`squad_bans_cfg`); ' +
          '`format=json` returns the same data with `eos_id`/`nickname`/`issued_at` included. ' +
          'Never includes IP addresses or admin notes. Supports `ETag`/`If-None-Match` caching.',
      },
      config: {
        audit: false,
        permissions: ['banlist:read'],
        rateLimit: { max: RATE_LIMIT_MAX, timeWindow: '1 minute' },
      },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!req.user.permissions.permissions.has('banlist:read')) {
        reply.code(403);
        return { error: 'forbidden', required: 'banlist:read' };
      }

      const settingsRows = await app.db
        .select()
        .from(banlistPublicationSettings)
        .where(eq(banlistPublicationSettings.id, SINGLETON_ID))
        .limit(1);
      const settings = settingsRows[0];
      if (!settings?.enabled) {
        reply.code(404);
        return { error: 'banlist_publication_disabled' };
      }
      const scope = settings.publishScope === 'permanent_only' ? 'permanent_only' : 'all_active';

      // Loading every active ban and parsing its length is the whole cost of a
      // request, and the consumers poll (ban-sync every >= 15 minutes): the
      // built list is shared per scope for a few seconds. Disabling publication
      // is checked above on every request, so it still takes effect at once.
      const { bans, cfgBody, lastModified } = await readThroughJsonCache(
        app,
        `public-banlist:v1:${scope}`,
        BANLIST_CACHE_TTL_SECONDS,
        async () => {
          const now = new Date();
          const banRows = await loadPublishableBanRows(app.db, now);
          const entries = buildBanlistEntries(banRows, scope, now);
          const lastModifiedMs = entries.reduce(
            (latest, entry) => Math.max(latest, entry.issuedAt.getTime()),
            0,
          );
          return {
            bans: entries.map(toJsonEntry),
            cfgBody: formatSquadBansCfg(entries),
            lastModified: new Date(lastModifiedMs).toUTCString(),
          };
        },
      );
      // Revalidation by ETag stays available to the caller, but the list is
      // served to `banlist:read` credentials only, so no shared cache may
      // keep it (the global cache-control plugin adds `Vary`).
      void reply.header('cache-control', BANLIST_CACHE_CONTROL);

      if (req.query.format === 'json') {
        // The ETag covers only the ban set: `generated_at` changes on every
        // request and would otherwise make If-None-Match never match.
        const etag = computeEtag(JSON.stringify(bans));
        void reply.header('etag', etag);
        void reply.header('last-modified', lastModified);
        if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
          reply.code(304);
          return null;
        }
        void reply.header('content-type', 'application/json; charset=utf-8');
        return JSON.stringify({ generated_at: new Date().toISOString(), bans });
      }

      const body = cfgBody;
      const etag = computeEtag(body);
      void reply.header('etag', etag);
      void reply.header('last-modified', lastModified);
      if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
        reply.code(304);
        return null;
      }
      void reply.header('content-type', 'text/plain; charset=utf-8');
      return body;
    },
  );
};

export default publicBanlistRoutes;
