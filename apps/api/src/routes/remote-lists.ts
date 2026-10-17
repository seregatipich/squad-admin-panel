import { snapshotRolesAndAdmins } from '@squad/db';
import { type RemoteListKind, remoteListTokens } from '@squad/db/schema';
import { buildManagedSegmentBody } from '@squad/shared-config/admins-config';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { buildBanlistEntries, formatRemoteBanList } from '../lib/banlist-publish.js';
import { hitFixedWindow } from '../lib/fixed-window-rate-limit.js';
import { computeEtag, ifNoneMatchHits } from '../lib/http-etag.js';
import {
  hashRemoteListToken,
  mintRemoteListToken,
  REMOTE_LIST_FILES,
  type RemoteListFile,
  remoteListUrl,
} from '../lib/remote-lists.js';
import { requestUser } from '../lib/request-user.js';
import { loadPublishableBanRows } from './public-banlist.js';

/** Fetches allowed from one IP per minute; a game server polls once every few minutes. */
export const REMOTE_LIST_FETCHES_PER_MINUTE = 120;
export const REMOTE_LIST_RATE_LIMIT_PREFIX = 'remote-lists:fetch-rl:';

const REMOTE_LIST_FILE_NAMES = Object.keys(REMOTE_LIST_FILES) as [
  RemoteListFile,
  ...RemoteListFile[],
];
const FILE_BY_KIND: Record<RemoteListKind, RemoteListFile> = {
  admins: 'admins.cfg',
  bans: 'bans.cfg',
};

const fetchParams = z.object({ file: z.enum(REMOTE_LIST_FILE_NAMES) });
const fetchQuery = z.object({ token: z.string().min(1).max(200) });
const createBody = z.object({
  kind: z.enum(['admins', 'bans']),
  label: z.string().trim().min(1).max(80),
});
const tokenParams = z.object({ id: z.uuid() });

/** Admin list: the roles and admins of the panel, in the `Group=` / `Admin=` form Squad reads. */
async function renderAdminsList(app: Parameters<FastifyPluginAsync>[0]): Promise<string> {
  const snapshot = await snapshotRolesAndAdmins(app.db);
  return `${buildManagedSegmentBody(snapshot).body}\r\n`;
}

/** Ban list: every active panel ban that has a SteamID64, in the form Squad's remote ban lists use. */
async function renderBansList(app: Parameters<FastifyPluginAsync>[0]): Promise<string> {
  const now = new Date();
  const rows = await loadPublishableBanRows(app.db, now);
  return formatRemoteBanList(buildBanlistEntries(rows, 'all_active', now));
}

/**
 * The panel as the source of the admin and ban lists, instead of a writer of
 * `Admins.cfg` / `Bans.cfg`: a Squad server lists a panel URL in
 * `RemoteAdminListHosts.cfg` / `RemoteBanListHosts.cfg` and pulls it itself
 * (the game re-reads the admin list about every 5 minutes and the ban lists at
 * each match start). Works the same for container and external servers, since
 * nothing is written to the game host.
 *
 * Two halves:
 *  - `GET /api/v1/public/remote-lists/:file?token=` is what the game fetches.
 *    The token is the only credential and opens exactly one list kind. Every
 *    rejection (unknown, wrong kind, revoked) is the same `404`, so the
 *    endpoint cannot be used to probe which tokens exist. It is rate-limited
 *    per IP in Redis and fails closed while Redis is down.
 *  - `/api/v1/remote-lists/tokens` lets an operator with `config:edit` list,
 *    create and revoke tokens. The raw token and the URL leave the process
 *    once, in the create response; the audit trail records only the token id,
 *    kind and label.
 */
const remoteListsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/public/remote-lists/:file',
    {
      schema: { params: fetchParams, querystring: fetchQuery },
      config: { audit: false, public: true },
    },
    async (req, reply) => {
      const verdict = await hitFixedWindow(
        app.redis,
        `${REMOTE_LIST_RATE_LIMIT_PREFIX}${req.ip}`,
        REMOTE_LIST_FETCHES_PER_MINUTE,
        60,
      );
      if (verdict === 'unavailable') {
        return reply.code(503).send({ error: 'rate_limit_unavailable' });
      }
      if (verdict === 'limited') return reply.code(429).send({ error: 'rate_limited' });

      const kind = REMOTE_LIST_FILES[req.params.file];
      const rows = await app.db
        .select({ id: remoteListTokens.id })
        .from(remoteListTokens)
        .where(
          and(
            eq(remoteListTokens.tokenHash, hashRemoteListToken(req.query.token)),
            eq(remoteListTokens.kind, kind),
            isNull(remoteListTokens.revokedAt),
          ),
        )
        .limit(1);
      const token = rows[0];
      if (!token) return reply.code(404).send({ error: 'not_found' });

      await app.db
        .update(remoteListTokens)
        .set({ lastFetchedAt: new Date() })
        .where(eq(remoteListTokens.id, token.id));

      const body = kind === 'admins' ? await renderAdminsList(app) : await renderBansList(app);
      const etag = computeEtag(body);
      void reply.header('cache-control', 'private, no-cache');
      void reply.header('etag', etag);
      if (ifNoneMatchHits(req.headers['if-none-match'], etag)) {
        reply.code(304);
        return null;
      }
      void reply.header('content-type', 'text/plain; charset=utf-8');
      return body;
    },
  );

  fast.get(
    '/api/v1/remote-lists/tokens',
    { config: { permissions: ['config:edit'], audit: false } },
    async () => {
      const rows = await app.db
        .select({
          id: remoteListTokens.id,
          kind: remoteListTokens.kind,
          label: remoteListTokens.label,
          created_at: remoteListTokens.createdAt,
          last_fetched_at: remoteListTokens.lastFetchedAt,
          revoked_at: remoteListTokens.revokedAt,
        })
        .from(remoteListTokens)
        .orderBy(desc(remoteListTokens.createdAt));
      return { tokens: rows };
    },
  );

  fast.post(
    '/api/v1/remote-lists/tokens',
    {
      schema: { body: createBody },
      config: {
        permissions: ['config:edit'],
        audit: { action: 'remote_list.token.create', resource: 'remote_list_token' },
      },
    },
    async (req, reply) => {
      const { kind, label } = req.body;
      const id = uuidv7();
      const minted = mintRemoteListToken();
      await app.db.insert(remoteListTokens).values({
        id,
        kind,
        label,
        tokenHash: minted.hash,
        createdByPlayerId: requestUser(req).playerId,
      });
      req.auditSnapshots = { targetId: id, after: { id, kind, label } };
      return reply.code(201).send({
        id,
        kind,
        label,
        token: minted.raw,
        url: remoteListUrl(app.config.PANEL_PUBLIC_URL, FILE_BY_KIND[kind], minted.raw),
      });
    },
  );

  fast.delete(
    '/api/v1/remote-lists/tokens/:id',
    {
      schema: { params: tokenParams },
      config: {
        permissions: ['config:edit'],
        audit: { action: 'remote_list.token.revoke', resource: 'remote_list_token' },
      },
    },
    async (req, reply) => {
      const revoked = await app.db
        .update(remoteListTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(remoteListTokens.id, req.params.id), isNull(remoteListTokens.revokedAt)))
        .returning({
          id: remoteListTokens.id,
          kind: remoteListTokens.kind,
          label: remoteListTokens.label,
        });
      const row = revoked[0];
      if (!row) return reply.code(404).send({ error: 'token_not_found' });
      req.auditSnapshots = { targetId: row.id, before: row };
      return reply.code(204).send();
    },
  );
};

export default remoteListsRoutes;
