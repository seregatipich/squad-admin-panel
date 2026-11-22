import { banlistPublicationSettings } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  type BanlistEntry,
  buildBanlistEntries,
  formatSquadBansCfg,
} from '../lib/banlist-publish.js';
import { loadPublishableBanRows } from '../lib/banlist-rows.js';
import { computeEtag, ifNoneMatchHits } from '../lib/http-etag.js';
import { readThroughJsonCache } from '../lib/redis-json-cache.js';

const SINGLETON_ID = 1;
const RATE_LIMIT_MAX = 30;
/** How long the built banlist is shared between requests. */
const BANLIST_CACHE_TTL_SECONDS = 15;

const querystring = z.object({
  format: z.enum(['squad_cfg', 'json']).default('squad_cfg'),
});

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
    expires_at: entry.expiresAt?.toISOString() ?? null,
    admin: entry.admin,
  };
}

/**
 * Outbound banlist federation: read-only, API-token-gated endpoint publishing this panel's active
 * bans so another instance can subscribe to it as an `external_ban_sources` entry
 * (`format=squad_bans_cfg` or `json_generic`). Never publishes IP addresses or admin notes, only
 * `steam_id64`/`eos_id`/`nickname`/`reason`/`issued_at`/`expires_at`/`admin`. Gated on the
 * `banlist:read` scope (a normal `PermissionKey`, grantable to a role or intersected into an API
 * token like any other scope) and the `banlist_publication_settings` master switch; the publish
 * scope (`all_active` vs `permanent_only`) is also read from that singleton row.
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
          '`format=squad_cfg` returns `Banned:<id>:<unix-expiry> // <reason>` lines (the SteamID64, or the EOS id when the player has none) ' +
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
      const settingsRows = await app.db
        .select()
        .from(banlistPublicationSettings)
        .where(eq(banlistPublicationSettings.id, SINGLETON_ID))
        .limit(1);
      const settings = settingsRows[0];
      if (!settings?.enabled) {
        return reply.code(404).send({ error: 'banlist_publication_disabled' });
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
