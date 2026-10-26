import { type LayerRow as LayerDbRow, layers } from '@squad/db/schema';
import type { LayerRow } from '@squad/shared-types';
import { layerListQuery } from '@squad/shared-types';
import { and, asc, eq, type SQL } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { computeEtag, ifNoneMatchHits } from '../lib/http-etag.js';

function serialize(row: LayerDbRow): LayerRow {
  return {
    id: row.id,
    name: row.name,
    map: row.map,
    gamemode: row.gamemode,
    version: row.version,
    is_seed: row.isSeed,
    teams: row.teams,
    depot_version: row.depotVersion,
    deprecated: row.deprecated,
    created_at: row.createdAt.toISOString(),
  };
}

/**
 * Layer catalog powering the current/next-map widget and its set-next / change-map pickers.
 * Read-only for now: rows come from the Squad 10.6 layer list applied by migration
 * 0167, where `name` is the raw Squad layer id (`Kohat_RAAS_v2`) the game accepts; the
 * picker's text is built from `map`, `gamemode` and `version`.
 */
const layersRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/layers',
    {
      schema: { querystring: layerListQuery },
      config: { permissions: ['server:view'], audit: false },
    },
    async (req, reply) => {
      const { map, gamemode, is_seed } = req.query;
      const clauses: SQL[] = [];
      if (map) clauses.push(eq(layers.map, map));
      if (gamemode) clauses.push(eq(layers.gamemode, gamemode));
      if (is_seed !== undefined) clauses.push(eq(layers.isSeed, is_seed === 'true'));

      const rows = await app.db
        .select()
        .from(layers)
        .where(clauses.length > 0 ? and(...clauses) : undefined)
        .orderBy(asc(layers.name));

      // The catalog changes only on a depot sync, so a client that already holds
      // the current list revalidates with a 304 instead of re-downloading it.
      const body = JSON.stringify({ rows: rows.map(serialize) });
      const etag = computeEtag(body);
      void reply.header('etag', etag);
      void reply.header('cache-control', 'private, no-cache');
      if (ifNoneMatchHits(req.headers['if-none-match'], etag)) return reply.code(304).send();
      void reply.header('content-type', 'application/json; charset=utf-8');
      return body;
    },
  );
};

export default layersRoutes;
