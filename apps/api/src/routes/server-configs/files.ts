import { serverCredentials, servers } from '@squad/db/schema';
import { ALLOWED_CONFIG_FILES, configFileClass } from '@squad/shared-config';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { isFileNotFoundError } from '../../lib/bridge-file-errors.js';
import { maskConfigSecrets } from '../../lib/config-secrets.js';
import { LICENSE_KEY_MASK, LICENSE_PLACEHOLDER } from '../../lib/license-cfg.js';
import { requestUser } from '../../lib/request-user.js';
import {
  configPath,
  fileWriteForbidden,
  hex,
  idParams,
  isAllowed,
  nameParams,
  sha256,
  userMessage,
} from '../../lib/server-configs/common.js';
import { gameWrittenFileError } from '../../lib/server-configs/drift.js';
import {
  isExternalServer,
  listSnapshotFiles,
  readSnapshotFile,
} from '../../lib/server-configs/snapshot.js';
import { ConfigStaleBaseError, writeVersion } from '../../lib/server-configs/write.js';
import { isExternalRuntime } from '../../lib/server-runtime.js';

const MAX_CONTENT_CHARS = 1024 * 1024;

/**
 * Request body cap for the write route, in bytes. Fastify's default (1 MiB)
 * counts bytes while the schema counts characters, so a Cyrillic file above
 * ~500k characters was answered with a raw 413 before validation ran. This
 * fits the worst case of four UTF-8 bytes per character plus 512 KiB for the
 * JSON envelope, escapes and `message`; the character cap stays the real limit.
 */
const WRITE_BODY_LIMIT_BYTES = MAX_CONTENT_CHARS * 4 + 512 * 1024;

const bodySchema = z.object({
  content: z.string().max(MAX_CONTENT_CHARS),
  message: userMessage.optional(),
  // Optional lost-update guard: the sha256 the editor's content was
  // last loaded from. When present, the write is rejected with 409 if the
  // file on disk no longer matches it; the check runs inside the write lock.
  // Optional, except that a Bans.cfg write without it is refused with 409 when the file exists.
  base_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

/**
 * Config file listing, current content and write.
 *
 * Reads need `config:view`, the same key as history, blame and drift: the catalogue grants it as
 * "read .cfg files", so a role without it (the seeded Moderator) sees no file content at all.
 * A bridge read that fails for any reason other than a missing file is never reported as a
 * missing file: the list marks it `unreadable` and the content route answers 502
 * `bridge_read_failed`, so the editor does not offer to create a file that exists.
 *
 * An external server is read-only: the list and the content come from the snapshots its game
 * host pushes (`lib/server-configs/snapshot.ts`), list items carry `source`, `snapshot_at` and
 * `writable: false`, the list says `read_only: true` with the time of the latest push, and the
 * write route is refused with 409 `external_server` by the entry plugin.
 */
const serverConfigFilesRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  // --------- list of files with behaviour class + current sha -----------
  fast.get(
    '/api/v1/servers/:id/configs',
    {
      config: { permissions: ['config:view'], audit: false },
      schema: { params: idParams },
    },
    async (req, reply) => {
      const row = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.params.id), isNull(servers.deletedAt)),
      });
      if (!row) return reply.code(404).send({ error: 'not_found' });
      if (isExternalRuntime(row.runtime)) {
        const snapshot = await listSnapshotFiles(app.db, req.params.id);
        return { ...snapshot, read_only: true };
      }
      const items = await Promise.all(
        ALLOWED_CONFIG_FILES.map(async (name) => {
          try {
            const { content } = await app.bridge.fileRead({
              path: configPath(req.params.id, name),
            });
            return {
              name,
              size: Buffer.byteLength(content, 'utf-8'),
              sha256: hex(sha256(content)),
              behavior: configFileClass(name),
              exists: true,
              unreadable: false,
            };
          } catch (err) {
            const missing = isFileNotFoundError(err);
            if (!missing) {
              req.log.warn({ err, id: req.params.id, name }, 'config file read failed');
            }
            return {
              name,
              size: 0,
              sha256: null,
              behavior: configFileClass(name),
              exists: false,
              unreadable: !missing,
            };
          }
        }),
      );
      return { items };
    },
  );

  // --------- current content of a single file --------------------------
  fast.get(
    '/api/v1/servers/:id/configs/:name',
    {
      config: { permissions: ['config:view'], audit: false },
      schema: { params: nameParams },
    },
    async (req, reply) => {
      if (!isAllowed(req.params.name)) {
        return reply.code(400).send({ error: 'file_not_in_allowlist' });
      }
      if (await isExternalServer(app.db, req.params.id)) {
        const copy = await readSnapshotFile(app.db, req.params.id, req.params.name);
        return copy ?? reply.code(404).send({ error: 'file_not_found' });
      }
      // License.cfg is panel-managed and holds the license key in
      // plaintext on disk. The editor never sees the disk bytes — the response
      // is re-rendered from server_credentials with the key masked.
      if (req.params.name === 'License.cfg') {
        const creds = await app.db.query.serverCredentials.findFirst({
          where: eq(serverCredentials.serverId, req.params.id),
        });
        const content = creds?.licenseKeyEncrypted
          ? `LicenseId=${creds.licenseId ?? ''}\nLicenseKey=${LICENSE_KEY_MASK}\n`
          : LICENSE_PLACEHOLDER;
        return {
          name: req.params.name,
          content,
          sha256: hex(sha256(content)),
          behavior: configFileClass(req.params.name),
        };
      }
      try {
        const { content } = await app.bridge.fileRead({
          path: configPath(req.params.id, req.params.name),
        });
        // The RCON password in Rcon.cfg is masked like the license key;
        // the sha still describes the disk bytes so it matches what a PUT
        // reports and what drift detection compares.
        return {
          name: req.params.name,
          content: maskConfigSecrets(req.params.name, content),
          sha256: hex(sha256(content)),
          behavior: configFileClass(req.params.name),
        };
      } catch (err) {
        if (isFileNotFoundError(err)) {
          return reply.code(404).send({ error: 'file_not_found' });
        }
        req.log.warn({ err, id: req.params.id, name: req.params.name }, 'config file read failed');
        return reply.code(502).send({ error: 'bridge_read_failed' });
      }
    },
  );

  // --------- write (creates new version) -------------------------------
  fast.put(
    '/api/v1/servers/:id/configs/:name',
    {
      bodyLimit: WRITE_BODY_LIMIT_BYTES,
      config: {
        permissions: ['config:edit'],
        audit: { action: 'server.config.write', resource: 'server' },
      },
      schema: { params: nameParams, body: bodySchema },
    },
    async (req, reply) => {
      if (!isAllowed(req.params.name)) {
        return reply.code(400).send({ error: 'file_not_in_allowlist' });
      }
      // License.cfg is written exclusively by the server-settings
      // license flow (syncLicenseCfg); an editor PUT would either leak the key
      // into config_versions or clobber the real key on disk.
      if (req.params.name === 'License.cfg') {
        return reply.code(400).send({ error: 'panel_managed_file' });
      }
      const forbidden = fileWriteForbidden(req, reply, req.params.name);
      if (forbidden) return forbidden;
      try {
        return await writeVersion(
          app,
          req.params.id,
          req.params.name,
          req.body.content,
          req.body.message ?? null,
          requestUser(req).playerId,
          req.ip,
          {
            // The game appends to Bans.cfg, so no hash means "I saw no file".
            baseSha256:
              req.body.base_sha256 ?? (gameWrittenFileError(req.params.name) ? null : undefined),
          },
        );
      } catch (err) {
        if (!(err instanceof ConfigStaleBaseError)) throw err;
        return reply.code(409).send({ error: 'stale_base', current_sha256: err.currentSha256 });
      }
    },
  );
};

export default serverConfigFilesRoutes;
