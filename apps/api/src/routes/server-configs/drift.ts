import { configVersions, serverCredentials, servers } from '@squad/db/schema';
import type { AllowedConfigFile } from '@squad/shared-config';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { isFileNotFoundError } from '../../lib/bridge-file-errors.js';
import { decryptString, deserialize } from '../../lib/crypto.js';
import { requestUser } from '../../lib/request-user.js';
import {
  configPath,
  fileWriteForbidden,
  hex,
  idParams,
  nameParams,
  restoreBody,
  sha256,
} from '../../lib/server-configs/common.js';
import type { DriftState } from '../../lib/server-configs/drift.js';
import {
  DRIFT_SWEEP_FILES,
  driftGuardError,
  gameWrittenFileError,
  readTipVersion,
} from '../../lib/server-configs/drift.js';
import { ConfigStaleBaseError, writeVersion } from '../../lib/server-configs/write.js';
import { depotConfigDir, rewriteRconCfg, rewriteServerCfg } from '../../lib/server-install.js';
import { isExternalRuntime } from '../../lib/server-runtime.js';

/** Config drift detection and resolution, and reset to the depot default. */
const serverConfigDriftRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  // ---------------------------------------------------------------------
  // Generic drift detection and resolution for the non-managed config files: the `config_versions`
  // tip is the panel's source of truth, and drift is `disk sha256 != tip sha256`.
  // ---------------------------------------------------------------------

  // --------- drift status for the whole sweep set (reads live) ---------
  fast.get(
    '/api/v1/servers/:id/configs/drift',
    {
      config: { permissions: ['config:view'], audit: false },
      schema: { params: idParams },
    },
    async (req, reply) => {
      const row = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.params.id), isNull(servers.deletedAt)),
      });
      if (!row) return reply.code(404).send({ error: 'not_found' });
      // An external server has no disk the panel could compare with its
      // history: its copies arrive from the game host and are the tips
      // themselves, so there is never drift to report or resolve.
      if (isExternalRuntime(row.runtime)) {
        return { items: [], checked_at: new Date().toISOString() };
      }
      // One tip row per file (DISTINCT ON over the server_file_time
      // index), not the whole append-only history of the server.
      const tipRows = await app.db
        .selectDistinctOn([configVersions.filename], {
          id: configVersions.id,
          filename: configVersions.filename,
          sha: configVersions.sha256,
        })
        .from(configVersions)
        .where(eq(configVersions.serverId, req.params.id))
        .orderBy(configVersions.filename, desc(configVersions.createdAt));
      const tipByFile = new Map<string, { id: string; sha: string | null }>();
      for (const t of tipRows) {
        tipByFile.set(t.filename, { id: t.id, sha: hex(t.sha) });
      }
      const items = await Promise.all(
        DRIFT_SWEEP_FILES.map(async (name) => {
          const tip = tipByFile.get(name) ?? null;
          let diskSha: string | null = null;
          let readError: unknown = null;
          try {
            const { content } = await app.bridge.fileRead({
              path: configPath(req.params.id, name),
            });
            diskSha = hex(sha256(content));
          } catch (err) {
            readError = err;
          }
          let state: DriftState;
          if (!tip) {
            state = 'unknown';
          } else if (readError) {
            state = isFileNotFoundError(readError) ? 'missing' : 'unreachable';
          } else {
            state = diskSha === tip.sha ? 'in_sync' : 'drift';
          }
          return {
            name,
            state,
            disk_sha256: diskSha,
            version_sha256: tip?.sha ?? null,
            tip_version_id: tip?.id ?? null,
          };
        }),
      );
      return { items, checked_at: new Date().toISOString() };
    },
  );

  // --------- accept: record the disk bytes as a new version ------------
  fast.post(
    '/api/v1/servers/:id/configs/:name/drift/accept',
    {
      config: {
        permissions: ['config:edit'],
        audit: { action: 'server.config.drift_accept', resource: 'server' },
      },
      schema: { params: nameParams, body: restoreBody },
    },
    async (req, reply) => {
      const guard = driftGuardError(req.params.name);
      if (guard) return reply.code(400).send({ error: guard });
      const forbidden = fileWriteForbidden(req, reply, req.params.name as AllowedConfigFile);
      if (forbidden) return forbidden;
      let disk: string;
      try {
        disk = (
          await app.bridge.fileRead({
            path: configPath(req.params.id, req.params.name as AllowedConfigFile),
          })
        ).content;
      } catch (err) {
        if (isFileNotFoundError(err)) return reply.code(404).send({ error: 'file_not_found' });
        req.log.warn({ err, id: req.params.id, name: req.params.name }, 'config file read failed');
        return reply.code(502).send({ error: 'bridge_read_failed' });
      }
      const tip = await readTipVersion(app, req.params.id, req.params.name);
      if (tip && Buffer.from(tip.sha).equals(sha256(disk))) {
        return reply.code(409).send({ error: 'no_drift' });
      }
      // writeVersion re-applies the identical bytes via fileAtomicWrite, so
      // the disk content is untouched while history gains the new row. The
      // base digest makes it re-check, under the write lock, that the file
      // still holds the bytes read above: otherwise a write that landed in
      // between would be overwritten with the stale copy.
      try {
        return await writeVersion(
          app,
          req.params.id,
          req.params.name as AllowedConfigFile,
          disk,
          req.body?.message ?? 'accept out-of-band disk change',
          requestUser(req).playerId,
          req.ip,
          { baseSha256: hex(sha256(disk)) ?? undefined },
        );
      } catch (err) {
        if (!(err instanceof ConfigStaleBaseError)) throw err;
        return reply.code(409).send({ error: 'stale_base', current_sha256: err.currentSha256 });
      }
    },
  );

  // --------- revert: repair the disk back to the DB tip ----------------
  fast.post(
    '/api/v1/servers/:id/configs/:name/drift/revert',
    {
      config: {
        permissions: ['config:rollback'],
        audit: { action: 'server.config.drift_revert', resource: 'server' },
      },
      schema: { params: nameParams, body: restoreBody },
    },
    async (req, reply) => {
      const guard = driftGuardError(req.params.name);
      if (guard) return reply.code(400).send({ error: guard });
      const forbidden = fileWriteForbidden(req, reply, req.params.name as AllowedConfigFile);
      if (forbidden) return forbidden;
      const gameWritten = gameWrittenFileError(req.params.name);
      if (gameWritten) return reply.code(409).send({ error: gameWritten });
      const tip = await readTipVersion(app, req.params.id, req.params.name);
      if (!tip) return reply.code(404).send({ error: 'version_not_found' });
      // A failing/absent read counts as drift: the repair below rewrites the
      // file either way.
      let diskInSync = false;
      try {
        const { content } = await app.bridge.fileRead({
          path: configPath(req.params.id, req.params.name as AllowedConfigFile),
        });
        diskInSync = sha256(content).equals(Buffer.from(tip.sha));
      } catch {
        diskInSync = false;
      }
      if (diskInSync) return reply.code(409).send({ error: 'no_drift' });
      // force: the tip content matches the DB tip sha by construction, so the
      // dedup branch is taken — the force flag makes it repair the disk
      // byte-for-byte without appending a duplicate history row. A masked
      // Rcon.cfg tip is filled with the panel's password, not the drifted one
      // on disk.
      return writeVersion(
        app,
        req.params.id,
        req.params.name as AllowedConfigFile,
        tip.content,
        req.body?.message ?? `revert to panel version ${tip.id.slice(0, 8)}`,
        requestUser(req).playerId,
        req.ip,
        { force: true },
      );
    },
  );

  // --------- reset to the SteamCMD depot default template --------------
  fast.post(
    '/api/v1/servers/:id/configs/:name/reset-default',
    {
      config: {
        permissions: ['config:edit'],
        audit: { action: 'server.config.reset_default', resource: 'server' },
      },
      schema: { params: nameParams, body: restoreBody },
    },
    async (req, reply) => {
      const guard = driftGuardError(req.params.name);
      if (guard) return reply.code(400).send({ error: guard });
      const forbidden = fileWriteForbidden(req, reply, req.params.name as AllowedConfigFile);
      if (forbidden) return forbidden;
      const gameWritten = gameWrittenFileError(req.params.name);
      if (gameWritten) return reply.code(409).send({ error: gameWritten });
      let content: string;
      try {
        content = (await app.bridge.fileRead({ path: `${depotConfigDir()}/${req.params.name}` }))
          .content;
      } catch {
        return reply.code(422).send({ error: 'depot_default_unavailable' });
      }
      // Re-apply the install-time rewrites (server-install.ts seedConfigs):
      // without them a reset would clobber the live RCON port/password or the
      // panel-assigned server name with depot placeholders.
      if (req.params.name === 'Rcon.cfg') {
        const creds = await app.db.query.serverCredentials.findFirst({
          where: eq(serverCredentials.serverId, req.params.id),
        });
        if (!creds?.rconPasswordEncrypted) {
          return reply.code(422).send({ error: 'depot_default_unavailable' });
        }
        const password = decryptString(
          app.encryptionKey,
          deserialize(Buffer.from(creds.rconPasswordEncrypted)),
        );
        content = rewriteRconCfg(content, { port: creds.rconPort, password });
      } else if (req.params.name === 'Server.cfg') {
        const row = await app.db.query.servers.findFirst({
          where: and(eq(servers.id, req.params.id), isNull(servers.deletedAt)),
        });
        if (!row) return reply.code(404).send({ error: 'not_found' });
        content = rewriteServerCfg(content, row.displayName);
      }
      return writeVersion(
        app,
        req.params.id,
        req.params.name as AllowedConfigFile,
        content,
        req.body?.message ?? 'reset to depot default',
        requestUser(req).playerId,
        req.ip,
      );
    },
  );
};

export default serverConfigDriftRoutes;
