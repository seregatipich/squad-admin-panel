import { appendConfigVersion, configFileLockName } from '@squad/db';
import { configSnapshotState, configSnapshotTokens, servers } from '@squad/db/schema';
import type { AllowedConfigFile } from '@squad/shared-config';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { extractBearerToken } from '../lib/api-tokens.js';
import { writeAuditEntry } from '../lib/audit.js';
import {
  CONFIG_SNAPSHOT_INGEST_PATH,
  configSnapshotInstallSnippet,
  hashConfigSnapshotToken,
  isSnapshotFile,
  maskSnapshotSecrets,
  mintConfigSnapshotToken,
  SNAPSHOT_AUTHOR_LABEL,
  SNAPSHOT_MESSAGE,
} from '../lib/config-snapshots.js';
import { hitFixedWindow } from '../lib/fixed-window-rate-limit.js';
import { requestUser } from '../lib/request-user.js';
import { sha256 } from '../lib/server-configs/common.js';
import { isExternalRuntime } from '../lib/server-runtime.js';

/** Pushes allowed from one IP per minute; a host pushes each server once every 2 minutes. */
export const CONFIG_SNAPSHOT_PUSHES_PER_MINUTE = 60;
export const CONFIG_SNAPSHOT_RATE_LIMIT_PREFIX = 'config-snapshots:push-rl:';

/**
 * Request body cap of the ingest, in bytes. Every allowlisted file of a real
 * server together stays far below it; `Bans.cfg` is the only file that grows
 * with use (one line per ban), and 2 MiB of JSON still holds tens of thousands
 * of ban lines. A larger push is answered 413 and stores nothing.
 */
export const CONFIG_SNAPSHOT_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/** Largest single file content, in characters (the editor's cap). */
const MAX_FILE_CHARS = 1024 * 1024;

const ingestBody = z.object({
  files: z
    .array(
      z.object({
        name: z.string().min(1).max(64),
        content: z.string().max(MAX_FILE_CHARS),
      }),
    )
    .min(1)
    .max(64),
});
const serverParams = z.object({ id: z.guid() });
const tokenParams = z.object({ id: z.guid(), tokenId: z.guid() });

/** Audit actor of a snapshot push: the host, identified by its token id in the row. */
const SNAPSHOT_AUDIT_ACTOR = { kind: 'system', label: 'config-snapshot' } as const;

/**
 * Loads an active server and answers 404 / 409 for the token routes: tokens
 * exist only for external servers, whose config files the panel cannot read.
 *
 * @returns The server's slug, or null when the reply was already sent.
 */
async function externalServerOr409(
  app: Parameters<FastifyPluginAsync>[0],
  id: string,
  reply: FastifyReply,
): Promise<{ slug: string } | null> {
  const row = await app.db.query.servers.findFirst({
    where: and(eq(servers.id, id), isNull(servers.deletedAt)),
    columns: { slug: true, runtime: true },
  });
  if (!row) {
    await reply.code(404).send({ error: 'not_found' });
    return null;
  }
  if (!isExternalRuntime(row.runtime)) {
    await reply.code(409).send({
      error: 'container_server',
      message:
        'Config snapshots are for external servers only; the panel reads a container server’s files itself.',
    });
    return null;
  }
  return { slug: row.slug };
}

/**
 * Read-only config copies of external servers (issue #212): the game host
 * pushes its config files, the panel never connects to the host.
 *
 *  - `PUT /api/v1/public/config-snapshots` is what the host's
 *    `squad-config-push` timer calls, with `Authorization: Bearer <token>`.
 *    Every rejection of a credential (missing, unknown, revoked, server gone
 *    or no longer external) is the same `401`, so the endpoint cannot be used
 *    to probe tokens. It is rate-limited per IP in Redis and fails closed while
 *    Redis is down. Only allowlisted names are stored (`License.cfg` never),
 *    secrets are masked before the append-only history sees them, and a file
 *    is versioned only when its masked content differs from the tip, so an
 *    identical push writes nothing but the push time. A push that stored a
 *    version is audited as `server.config.snapshot`; unchanged pushes, which
 *    arrive every two minutes, are not.
 *  - `/api/v1/servers/:id/config-snapshot-tokens` lets an operator with
 *    `config:edit` list, mint and revoke the tokens of one external server.
 *    The raw token leaves the process once, in the create response; audit rows
 *    record only the token id.
 */
const configSnapshotRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.put(
    CONFIG_SNAPSHOT_INGEST_PATH,
    {
      bodyLimit: CONFIG_SNAPSHOT_BODY_LIMIT_BYTES,
      schema: { body: ingestBody },
      config: { audit: 'manual', public: true },
    },
    async (req, reply) => {
      const verdict = await hitFixedWindow(
        app.redis,
        `${CONFIG_SNAPSHOT_RATE_LIMIT_PREFIX}${req.ip}`,
        CONFIG_SNAPSHOT_PUSHES_PER_MINUTE,
        60,
      );
      if (verdict === 'unavailable') {
        return reply.code(503).send({ error: 'rate_limit_unavailable' });
      }
      if (verdict === 'limited') return reply.code(429).send({ error: 'rate_limited' });

      const raw = extractBearerToken(req.headers.authorization);
      if (!raw) return reply.code(401).send({ error: 'invalid_token' });
      const [token] = await app.db
        .select({ id: configSnapshotTokens.id, serverId: configSnapshotTokens.serverId })
        .from(configSnapshotTokens)
        .innerJoin(servers, eq(servers.id, configSnapshotTokens.serverId))
        .where(
          and(
            eq(configSnapshotTokens.tokenHash, hashConfigSnapshotToken(raw)),
            isNull(configSnapshotTokens.revokedAt),
            isNull(servers.deletedAt),
            eq(servers.runtime, 'external'),
          ),
        )
        .limit(1);
      if (!token) return reply.code(401).send({ error: 'invalid_token' });

      const ignored: string[] = [];
      const accepted = new Map<AllowedConfigFile, string>();
      for (const file of req.body.files) {
        if (!isSnapshotFile(file.name)) {
          ignored.push(file.name);
          continue;
        }
        if (accepted.has(file.name)) {
          return reply.code(400).send({ error: 'duplicate_file', name: file.name });
        }
        accepted.set(file.name, maskSnapshotSecrets(file.name, file.content));
      }

      const storedVersions: string[] = [];
      const unchanged: string[] = [];
      // Sorted names give every concurrent push the same lock order.
      const names = [...accepted.keys()].sort();
      await app.db.transaction(async (tx) => {
        for (const name of names) {
          const content = accepted.get(name) ?? '';
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${configFileLockName(token.serverId, name)}, 0))`,
          );
          const appended = await appendConfigVersion(tx, {
            serverId: token.serverId,
            name,
            content,
            sha256: sha256(content),
            authorPlayerId: null,
            authorLabel: SNAPSHOT_AUTHOR_LABEL,
            authorIp: req.ip,
            message: SNAPSHOT_MESSAGE,
          });
          (appended.unchanged ? unchanged : storedVersions).push(name);
        }
        const receivedAt = new Date();
        await tx
          .insert(configSnapshotState)
          .values({ serverId: token.serverId, receivedAt, files: names })
          .onConflictDoUpdate({
            target: configSnapshotState.serverId,
            set: { receivedAt, files: names },
          });
        await tx
          .update(configSnapshotTokens)
          .set({ lastUsedAt: receivedAt })
          .where(eq(configSnapshotTokens.id, token.id));
        if (storedVersions.length > 0) {
          await writeAuditEntry(tx, {
            actor: SNAPSHOT_AUDIT_ACTOR,
            actorIp: req.ip,
            actionType: 'server.config.snapshot',
            targetType: 'server',
            targetId: token.serverId,
            after: { token_id: token.id, stored_versions: storedVersions },
            context: { requestId: req.id, method: req.method, url: CONFIG_SNAPSHOT_INGEST_PATH },
            statusCode: 200,
          });
        }
      });

      return {
        received: names.length,
        stored_versions: storedVersions,
        unchanged,
        ignored,
      };
    },
  );

  fast.get(
    '/api/v1/servers/:id/config-snapshot-tokens',
    { schema: { params: serverParams }, config: { permissions: ['config:edit'], audit: false } },
    async (req, reply) => {
      if (!(await externalServerOr409(app, req.params.id, reply))) return reply;
      const tokens = await app.db
        .select({
          id: configSnapshotTokens.id,
          created_at: configSnapshotTokens.createdAt,
          last_used_at: configSnapshotTokens.lastUsedAt,
          revoked_at: configSnapshotTokens.revokedAt,
        })
        .from(configSnapshotTokens)
        .where(eq(configSnapshotTokens.serverId, req.params.id))
        .orderBy(desc(configSnapshotTokens.createdAt));
      return { tokens };
    },
  );

  fast.post(
    '/api/v1/servers/:id/config-snapshot-tokens',
    {
      schema: { params: serverParams },
      config: {
        permissions: ['config:edit'],
        audit: { action: 'server.config_snapshot_token.create', resource: 'config_snapshot_token' },
      },
    },
    async (req, reply) => {
      const server = await externalServerOr409(app, req.params.id, reply);
      if (!server) return reply;
      const id = uuidv7();
      const minted = mintConfigSnapshotToken();
      const [row] = await app.db
        .insert(configSnapshotTokens)
        .values({
          id,
          serverId: req.params.id,
          tokenHash: minted.hash,
          createdByPlayerId: requestUser(req).playerId,
        })
        .returning({ createdAt: configSnapshotTokens.createdAt });
      req.auditSnapshots = { targetId: id, after: { id, server_id: req.params.id } };
      return reply.code(201).send({
        id,
        created_at: row?.createdAt ?? new Date(),
        token: minted.raw,
        ingest_url: `${app.config.PANEL_PUBLIC_URL.replace(/\/+$/, '')}${CONFIG_SNAPSHOT_INGEST_PATH}`,
        instance: server.slug,
        install_snippet: configSnapshotInstallSnippet(
          app.config.PANEL_PUBLIC_URL,
          server.slug,
          minted.raw,
        ),
      });
    },
  );

  fast.delete(
    '/api/v1/servers/:id/config-snapshot-tokens/:tokenId',
    {
      schema: { params: tokenParams },
      config: {
        permissions: ['config:edit'],
        audit: { action: 'server.config_snapshot_token.revoke', resource: 'config_snapshot_token' },
      },
    },
    async (req, reply) => {
      if (!(await externalServerOr409(app, req.params.id, reply))) return reply;
      const revoked = await app.db
        .update(configSnapshotTokens)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(configSnapshotTokens.id, req.params.tokenId),
            eq(configSnapshotTokens.serverId, req.params.id),
            isNull(configSnapshotTokens.revokedAt),
          ),
        )
        .returning({ id: configSnapshotTokens.id, server_id: configSnapshotTokens.serverId });
      const row = revoked[0];
      if (!row) return reply.code(404).send({ error: 'token_not_found' });
      req.auditSnapshots = { targetId: row.id, before: row };
      return reply.code(204).send();
    },
  );
};

export default configSnapshotRoutes;
