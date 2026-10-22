import { loadRemoteListPullState, snapshotRolesAndAdmins } from '@squad/db';
import { type RemoteListKind, remoteListTokens, servers } from '@squad/db/schema';
import type { AllowedConfigFile } from '@squad/shared-config';
import { buildManagedSegmentBody } from '@squad/shared-config/admins-config';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { buildBanlistEntries, formatRemoteBanList } from '../lib/banlist-publish.js';
import { hitFixedWindow } from '../lib/fixed-window-rate-limit.js';
import { computeEtag, ifNoneMatchHits } from '../lib/http-etag.js';
import { classifyFetchSource } from '../lib/remote-list-fetch-source.js';
import {
  hashRemoteListToken,
  mintRemoteListToken,
  REMOTE_LIST_FILES,
  type RemoteListFile,
  remoteListUrl,
} from '../lib/remote-lists.js';
import { requestUser } from '../lib/request-user.js';
import { fileWriteForbidden } from '../lib/server-configs/common.js';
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
/**
 * The config file whose write permission guards each list: a token or a switch changes what the
 * game bans or grants exactly like a line in that file does, so it needs the same permission
 * (`fileWriteForbidden`) on top of `config:edit`.
 */
const GUARDING_CONFIG_FILE = {
  admins: 'RemoteAdminListHosts.cfg',
  bans: 'RemoteBanListHosts.cfg',
} as const satisfies Record<RemoteListKind, AllowedConfigFile>;

const fetchParams = z.object({ file: z.enum(REMOTE_LIST_FILE_NAMES) });
const fetchQuery = z.object({ token: z.string().min(1).max(200) });
const createBody = z.object({
  kind: z.enum(['admins', 'bans']),
  label: z.string().trim().min(1).max(80),
  /** Binds the token to the one server that pulls it; omitted, the token is unbound. */
  server_id: z.uuid().optional(),
});
const tokenParams = z.object({ id: z.uuid() });
const serverParams = z.object({ id: z.uuid() });
const serverSwitchesBody = z
  .object({
    admins_via_remote_list: z.boolean().optional(),
    bans_via_remote_list: z.boolean().optional(),
  })
  .refine(
    (body) => body.admins_via_remote_list !== undefined || body.bans_via_remote_list !== undefined,
    'at least one switch is required',
  );

/** Admin list: the roles and admins of the panel, in the `Group=` / `Admin=` form Squad reads. */
async function renderAdminsList(app: Parameters<FastifyPluginAsync>[0]): Promise<string> {
  const snapshot = await snapshotRolesAndAdmins(app.db);
  return `${buildManagedSegmentBody(snapshot).body}\r\n`;
}

/**
 * Ban list: every active panel ban, one line per id, in the form Squad's remote ban lists use.
 *
 * @param serverId - The server a bound token belongs to: only the bans issued on it are listed.
 *   `null` (an unbound token) lists the bans of every server.
 */
async function renderBansList(
  app: Parameters<FastifyPluginAsync>[0],
  serverId: string | null,
): Promise<string> {
  const now = new Date();
  const rows = await loadPublishableBanRows(app.db, now, serverId ?? undefined);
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
 * A token may be bound to one server (`server_id`): a bound `bans` token lists only the bans
 * issued on that server, and its `last_fetched_at` tells that the server really pulls the list
 * (it is set only by a fetch from the server's own address, see `remote-list-fetch-source.ts`);
 * the admin list is panel-wide, so binding it only records who pulls. Two per-server switches,
 * both off by default (`GET|PUT /api/v1/servers/:id/remote-lists`), let config-sync stop writing
 * the `Admins.cfg` segment and let a panel ban skip `AdminBan`; they take effect only while the
 * server is seen pulling (see `@squad/db` `remote-lists.ts`).
 *
 * Three parts:
 *  - `GET /api/v1/public/remote-lists/:file?token=` is what the game fetches.
 *    The token is the only credential and opens exactly one list kind. Every
 *    rejection (unknown, wrong kind, revoked) is the same `404`, so the
 *    endpoint cannot be used to probe which tokens exist. It is rate-limited
 *    per IP in Redis and fails closed while Redis is down.
 *  - `/api/v1/remote-lists/tokens` lets an operator with `config:edit` list,
 *    create and revoke tokens; creating or revoking a token of a list also needs the permission
 *    that guards writing that list's host file (`mod:ban_perm` for bans, `user:manage_roles` for
 *    admins; `fileWriteForbidden`). The raw token and the URL leave the process
 *    once, in the create response; the audit trail records only the token id,
 *    kind and label (and the server it is bound to).
 *  - `/api/v1/servers/:id/remote-lists` reads and sets the two per-server
 *    switches and reports whether the server is pulling each list; setting a switch needs the
 *    same list permission as the tokens.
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
        .select({ id: remoteListTokens.id, serverId: remoteListTokens.serverId })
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

      // A bound token's `last_fetched_at` is the evidence that the server pulls the list, so only
      // a fetch from the server's own address is recorded; a URL holder elsewhere gets the list
      // but cannot make the panel believe the server pulls. It is recorded after the list
      // rendered: a fetch the panel answered with a 500 delivered nothing, so it is no pull.
      // An external server whose host is a name needs a DNS lookup to tell; the list is not held
      // back for it (the game's fetch has its own timeout), the pull is recorded once it settles.
      const source =
        token.serverId === null
          ? { counts: true }
          : await classifyFetchSource(app.db, token.serverId, req.ip);
      const body =
        kind === 'admins' ? await renderAdminsList(app) : await renderBansList(app, token.serverId);
      const fetchedAt = new Date();
      const recordFetch = async (counts: boolean) => {
        if (counts) {
          await app.db
            .update(remoteListTokens)
            .set({ lastFetchedAt: fetchedAt })
            .where(eq(remoteListTokens.id, token.id));
          return;
        }
        req.log.info(
          { tokenId: token.id, serverId: token.serverId, clientIp: req.ip },
          'remote list fetched by a client that is not the bound server; not counted as a pull',
        );
      };
      if ('pending' in source) {
        void source.pending
          .then(recordFetch)
          .catch((error: unknown) =>
            req.log.error({ err: error, tokenId: token.id }, 'recording a remote list pull failed'),
          );
      } else {
        await recordFetch(source.counts);
      }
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
          server_id: remoteListTokens.serverId,
          server_name: servers.displayName,
          created_at: remoteListTokens.createdAt,
          last_fetched_at: remoteListTokens.lastFetchedAt,
          revoked_at: remoteListTokens.revokedAt,
        })
        .from(remoteListTokens)
        .leftJoin(servers, eq(servers.id, remoteListTokens.serverId))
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
      const { kind, label, server_id: serverId = null } = req.body;
      const forbidden = fileWriteForbidden(req, reply, GUARDING_CONFIG_FILE[kind]);
      if (forbidden) return forbidden;
      if (serverId) {
        const [server] = await app.db
          .select({ id: servers.id })
          .from(servers)
          .where(and(eq(servers.id, serverId), isNull(servers.deletedAt)))
          .limit(1);
        if (!server) return reply.code(404).send({ error: 'server_not_found' });
      }
      const id = uuidv7();
      const minted = mintRemoteListToken();
      await app.db.insert(remoteListTokens).values({
        id,
        kind,
        label,
        serverId,
        tokenHash: minted.hash,
        createdByPlayerId: requestUser(req).playerId,
      });
      req.auditSnapshots = { targetId: id, after: { id, kind, label, server_id: serverId } };
      return reply.code(201).send({
        id,
        kind,
        label,
        server_id: serverId,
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
      const [existing] = await app.db
        .select({ kind: remoteListTokens.kind })
        .from(remoteListTokens)
        .where(and(eq(remoteListTokens.id, req.params.id), isNull(remoteListTokens.revokedAt)))
        .limit(1);
      if (!existing) return reply.code(404).send({ error: 'token_not_found' });
      const forbidden = fileWriteForbidden(
        req,
        reply,
        GUARDING_CONFIG_FILE[existing.kind as RemoteListKind],
      );
      if (forbidden) return forbidden;
      const revoked = await app.db
        .update(remoteListTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(remoteListTokens.id, req.params.id), isNull(remoteListTokens.revokedAt)))
        .returning({
          id: remoteListTokens.id,
          kind: remoteListTokens.kind,
          label: remoteListTokens.label,
          serverId: remoteListTokens.serverId,
        });
      const row = revoked[0];
      if (!row) return reply.code(404).send({ error: 'token_not_found' });
      req.auditSnapshots = { targetId: row.id, before: row };
      return reply.code(204).send();
    },
  );

  /**
   * The remote-list state of one server: the two opt-in switches and, per list, whether a token
   * bound to the server was fetched recently. A switch only takes effect while its list is also
   * `pulling`, so a server that stopped fetching falls back to the file-writing path.
   */
  async function loadServerRemoteLists(serverId: string) {
    const [server] = await app.db
      .select({
        adminsViaRemoteList: servers.adminsViaRemoteList,
        bansViaRemoteList: servers.bansViaRemoteList,
      })
      .from(servers)
      .where(and(eq(servers.id, serverId), isNull(servers.deletedAt)))
      .limit(1);
    if (!server) return null;
    const now = new Date();
    const [admins, bans] = await Promise.all([
      loadRemoteListPullState(app.db, serverId, 'admins', now),
      loadRemoteListPullState(app.db, serverId, 'bans', now),
    ]);
    const describe = (state: typeof admins) => ({
      token_count: state.tokenCount,
      last_fetched_at: state.lastFetchedAt?.toISOString() ?? null,
      pulling: state.pulling,
    });
    return {
      admins_via_remote_list: server.adminsViaRemoteList,
      bans_via_remote_list: server.bansViaRemoteList,
      admins: describe(admins),
      bans: describe(bans),
    };
  }

  fast.get(
    '/api/v1/servers/:id/remote-lists',
    {
      schema: { params: serverParams },
      config: { permissions: ['config:edit'], audit: false },
    },
    async (req, reply) => {
      const state = await loadServerRemoteLists(req.params.id);
      if (!state) return reply.code(404).send({ error: 'server_not_found' });
      return state;
    },
  );

  fast.put(
    '/api/v1/servers/:id/remote-lists',
    {
      schema: { params: serverParams, body: serverSwitchesBody },
      config: {
        permissions: ['config:edit'],
        audit: { action: 'server.remote_lists.update', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { admins_via_remote_list: admins, bans_via_remote_list: bans } = req.body;
      for (const [kind, requested] of [
        ['admins', admins],
        ['bans', bans],
      ] as const) {
        if (requested === undefined) continue;
        const forbidden = fileWriteForbidden(req, reply, GUARDING_CONFIG_FILE[kind]);
        if (forbidden) return forbidden;
      }
      const before = await loadServerRemoteLists(req.params.id);
      if (!before) return reply.code(404).send({ error: 'server_not_found' });
      await app.db
        .update(servers)
        .set({
          ...(admins === undefined ? {} : { adminsViaRemoteList: admins }),
          ...(bans === undefined ? {} : { bansViaRemoteList: bans }),
          updatedAt: new Date(),
        })
        .where(eq(servers.id, req.params.id));
      const after = await loadServerRemoteLists(req.params.id);
      req.auditSnapshots = {
        targetId: req.params.id,
        before: {
          admins_via_remote_list: before.admins_via_remote_list,
          bans_via_remote_list: before.bans_via_remote_list,
        },
        after: {
          admins_via_remote_list: after?.admins_via_remote_list,
          bans_via_remote_list: after?.bans_via_remote_list,
        },
      };
      return after;
    },
  );
};

export default remoteListsRoutes;
