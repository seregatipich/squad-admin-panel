import { randomBytes } from 'node:crypto';
import {
  configVersions,
  players,
  serverCredentials,
  serverSettings,
  servers,
} from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { maskConfigSecrets } from '../lib/config-secrets.js';
import { encrypt, serialize } from '../lib/crypto.js';
import { uniqueViolationConstraint } from '../lib/pg-errors.js';
import { requestUser } from '../lib/request-user.js';
import { hasContainerPortConflict } from '../lib/server-ports.js';
import { deletionBackupRows, restoreConfigsFromArchive } from '../lib/server-restore.js';
import { isExternalRuntime, rejectExternalServer } from '../lib/server-runtime.js';

const idParam = z.object({ id: z.guid() });
const idAndFilename = z.object({
  id: z.guid(),
  filename: z.string().regex(/^[A-Za-z0-9_-]+\.cfg$/),
});

const portSchema = z.number().int().min(1024).max(65_535);
const restoreBody = z.object({
  slug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/, 'slug must be lowercase alphanumeric with hyphens'),
  display_name: z.string().min(1).max(120).optional(),
  game_port: portSchema.optional(),
  query_port: portSchema.optional(),
  beacon_port: portSchema.optional(),
  rcon_port: portSchema.optional(),
});

const restoreConfigsBody = z.object({
  from_archive_id: z.guid(),
});

const archiveRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/servers/archive',
    { config: { permissions: ['server:view'], audit: false } },
    async () => {
      const rows = await app.db
        .select({
          id: servers.id,
          display_name: servers.displayName,
          slug: servers.slug,
          description: servers.description,
          status: servers.status,
          tags: servers.tags,
          created_at: servers.createdAt,
          deleted_at: servers.deletedAt,
          deleted_by_player_id: servers.deletedByPlayerId,
          deleted_by_steam_id64: players.steamId64,
          deletion_backup_marker_id: servers.deletionBackupMarkerId,
        })
        .from(servers)
        .leftJoin(players, eq(players.id, servers.deletedByPlayerId))
        .where(isNotNull(servers.deletedAt))
        .orderBy(desc(servers.deletedAt));
      return {
        items: rows.map((r) => ({
          ...r,
          deleted_by_player_id: r.deleted_by_player_id ?? null,
          deleted_by_steam_id64:
            r.deleted_by_steam_id64 === null ? null : r.deleted_by_steam_id64.toString(),
        })),
        total: rows.length,
      };
    },
  );

  fast.get(
    '/api/v1/servers/archive/:id',
    {
      config: { permissions: ['server:view'], audit: false },
      schema: { params: idParam },
    },
    async (req, reply) => {
      const row = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.params.id), isNotNull(servers.deletedAt)),
      });
      if (!row) {
        reply.code(404);
        return { error: 'not_found' };
      }
      const deletedByPlayer = row.deletedByPlayerId
        ? await app.db.query.players.findFirst({
            where: eq(players.id, row.deletedByPlayerId),
            columns: { steamId64: true },
          })
        : null;
      const settingsRow = await app.db.query.serverSettings.findFirst({
        where: eq(serverSettings.serverId, row.id),
      });
      const backups = await app.db
        .select({
          id: configVersions.id,
          filename: configVersions.filename,
          sha256: configVersions.sha256,
          message: configVersions.message,
          created_at: configVersions.createdAt,
          author_player_id: configVersions.authorPlayerId,
          author_label: configVersions.authorLabel,
        })
        .from(configVersions)
        .where(deletionBackupRows(row.id, row.deletionBackupMarkerId))
        .orderBy(desc(configVersions.createdAt));

      const dedup = new Map<string, (typeof backups)[number]>();
      for (const b of backups) {
        if (!dedup.has(b.filename)) dedup.set(b.filename, b);
      }

      return {
        server: {
          id: row.id,
          display_name: row.displayName,
          slug: row.slug,
          description: row.description,
          deleted_at: row.deletedAt,
          deleted_by_player_id: row.deletedByPlayerId ?? null,
          deleted_by_steam_id64: deletedByPlayer?.steamId64?.toString() ?? null,
          deletion_backup_marker_id: row.deletionBackupMarkerId,
          tags: row.tags,
        },
        settings: settingsRow
          ? {
              install_path: settingsRow.installPath,
              game_port: settingsRow.gamePort,
              query_port: settingsRow.queryPort,
              beacon_port: settingsRow.beaconPort,
              rcon_port: settingsRow.rconPort,
              max_players: settingsRow.maxPlayers,
              tickrate: settingsRow.tickrate,
              multihome: settingsRow.multihome,
            }
          : null,
        backups: Array.from(dedup.values()).map((b) => ({
          id: b.id,
          filename: b.filename,
          sha256_hex: b.sha256.toString('hex'),
          message: b.message,
          created_at: b.created_at,
          author_player_id: b.author_player_id ?? null,
          author_label: b.author_label,
        })),
      };
    },
  );

  fast.get(
    '/api/v1/servers/archive/:id/configs/:filename',
    {
      config: { permissions: ['config:view'], audit: false },
      schema: { params: idAndFilename },
    },
    async (req, reply) => {
      const archive = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.params.id), isNotNull(servers.deletedAt)),
      });
      if (!archive) {
        reply.code(404);
        return { error: 'not_found' };
      }
      const rows = await app.db
        .select({
          id: configVersions.id,
          content: configVersions.content,
          sha256: configVersions.sha256,
          created_at: configVersions.createdAt,
          message: configVersions.message,
        })
        .from(configVersions)
        .where(
          and(
            deletionBackupRows(req.params.id, archive.deletionBackupMarkerId),
            eq(configVersions.filename, req.params.filename),
          ),
        )
        .orderBy(desc(configVersions.createdAt))
        .limit(1);
      const row = rows[0];
      if (!row) {
        reply.code(404);
        return { error: 'not_found' };
      }
      return {
        id: row.id,
        filename: req.params.filename,
        // #10: backup rows written before masking hold plaintext secrets.
        content: maskConfigSecrets(req.params.filename, row.content),
        sha256_hex: row.sha256.toString('hex'),
        created_at: row.created_at,
        message: row.message,
      };
    },
  );

  fast.post(
    '/api/v1/servers/archive/:id/restore',
    {
      config: {
        permissions: ['server:install'],
        audit: { action: 'server.restore', resource: 'server' },
      },
      schema: { params: idParam, body: restoreBody },
    },
    async (req, reply) => {
      const actorPlayerId = requestUser(req).playerId;
      const restoreT0 = Date.now();
      await req.diag.emit({
        component: 'api',
        kind: 'server.restore.requested',
        severity: 'info',
        serverId: req.params.id,
        actorPlayerId,
        message: 'restore requested',
        payload: { slug: req.body.slug },
      });
      const archive = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.params.id), isNotNull(servers.deletedAt)),
      });
      if (!archive) {
        reply.code(404);
        return { error: 'not_found' };
      }
      // An external archive has no config backup and its ports describe a
      // remote host: "restoring" it would mint a container row pointing at
      // nothing. Re-attach it through POST /api/v1/servers/external instead.
      if (isExternalRuntime(archive.runtime)) {
        reply.code(409);
        return {
          error: 'external_server',
          message: 'An external server is re-attached via POST /api/v1/servers/external.',
        };
      }

      const slug = req.body.slug;
      const existingActive = await app.db.query.servers.findFirst({
        where: and(eq(servers.slug, slug), isNull(servers.deletedAt)),
      });
      if (existingActive) {
        reply.code(409);
        return { error: 'slug_in_use' };
      }

      const archiveSettings = await app.db.query.serverSettings.findFirst({
        where: eq(serverSettings.serverId, archive.id),
      });
      if (!archiveSettings) {
        reply.code(409);
        return { error: 'archive_settings_missing' };
      }

      const newId = uuidv7();
      const displayName = req.body.display_name ?? `${archive.displayName} (restored)`;
      const gamePort = req.body.game_port ?? archiveSettings.gamePort;
      const queryPort = req.body.query_port ?? archiveSettings.queryPort;
      const beaconPort = req.body.beacon_port ?? archiveSettings.beaconPort;
      const rconPort = req.body.rcon_port ?? archiveSettings.rconPort;
      const restoredPorts = [gamePort, queryPort, beaconPort, rconPort];
      if (new Set(restoredPorts).size !== restoredPorts.length) {
        reply.code(409);
        return { error: 'duplicate_ports', message: 'All four server ports must be distinct.' };
      }
      // The archived server's ports may have been reused since it was deleted
      // (archived rows are excluded from this very check), so re-check them
      // exactly like POST /api/v1/servers does.
      if (await hasContainerPortConflict(app.db, restoredPorts)) {
        reply.code(409);
        return {
          error: 'port_conflict',
          message: 'One or more ports are already in use by another server.',
        };
      }

      // The pre-check above is only the fast path: a concurrent create or
      // restore can still take the slug before this insert, which the partial
      // unique index servers_slug_active_key then rejects — same 409.
      try {
        await app.db.transaction(async (tx) => {
          await tx.insert(servers).values({
            id: newId,
            displayName,
            slug,
            description: archive.description,
            status: 'pending',
            runtime: 'container',
            tags: archive.tags,
            timezone: archive.timezone,
          });
          await tx.insert(serverSettings).values({
            serverId: newId,
            installPath: `${PANEL_CONFIGS_ROOT}/${newId}`,
            gamePort,
            queryPort,
            beaconPort,
            rconPort,
            maxPlayers: archiveSettings.maxPlayers,
            tickrate: archiveSettings.tickrate,
            multihome: archiveSettings.multihome,
            extraArgs: archiveSettings.extraArgs,
            launchArgsOverride: archiveSettings.launchArgsOverride,
            cpuAffinity: archiveSettings.cpuAffinity,
            cpuWeight: archiveSettings.cpuWeight,
            niceness: archiveSettings.niceness,
            memoryHighMb: archiveSettings.memoryHighMb,
            memoryMaxMb: archiveSettings.memoryMaxMb,
            pidsLimit: archiveSettings.pidsLimit,
            ioWeight: archiveSettings.ioWeight,
          });
          const rconPassword = randomBytes(24).toString('base64url');
          const blob = encrypt(app.encryptionKey, rconPassword);
          await tx.insert(serverCredentials).values({
            serverId: newId,
            rconPort,
            rconPasswordEncrypted: serialize(blob),
          });
        });
      } catch (err) {
        if (uniqueViolationConstraint(err) === 'servers_slug_active_key') {
          reply.code(409);
          return { error: 'slug_in_use' };
        }
        throw err;
      }

      app.liveBus.publish({
        type: 'server.restored',
        ts: new Date().toISOString(),
        data: { old_server_id: archive.id, new_server_id: newId },
      });

      await req.diag.emit({
        component: 'api',
        kind: 'server.restore.done',
        severity: 'info',
        serverId: newId,
        actorPlayerId,
        message: 'restore complete',
        payload: {
          archive_id: archive.id,
          new_server_id: newId,
          slug,
          durationMs: Date.now() - restoreT0,
        },
      });

      reply.code(201);
      return {
        id: newId,
        archive_id: archive.id,
        slug,
        display_name: displayName,
        status: 'pending',
        ports: {
          game: gamePort,
          query: queryPort,
          beacon: beaconPort,
          rcon: rconPort,
        },
        next_steps: [
          'POST /api/v1/servers/:id/install',
          'POST /api/v1/servers/:id/restore-configs { from_archive_id }',
          'POST /api/v1/servers/:id/start',
        ],
      };
    },
  );

  fast.post(
    '/api/v1/servers/:id/restore-configs',
    {
      config: {
        permissions: ['config:edit'],
        audit: { action: 'server.restore_configs', resource: 'server' },
      },
      schema: { params: idParam, body: restoreConfigsBody },
    },
    async (req, reply) => {
      const target = await app.db.query.servers.findFirst({
        where: eq(servers.id, req.params.id),
      });
      if (!target || target.deletedAt) {
        reply.code(404);
        return { error: 'not_found' };
      }
      // An external server's configs live on its remote host: overlaying an
      // archive would write local files it never reads and record
      // config_versions that describe nothing (same rule as server-configs.ts).
      if (isExternalRuntime(target.runtime)) return rejectExternalServer(reply);
      const archive = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.body.from_archive_id), isNotNull(servers.deletedAt)),
      });
      if (!archive) {
        reply.code(404);
        return { error: 'archive_not_found' };
      }
      const result = await restoreConfigsFromArchive(
        {
          db: app.db,
          bridge: app.bridge,
          log: req.log,
          actorPlayerId: requestUser(req).playerId ?? null,
          actorIp: req.ip ?? null,
          actorLabel: req.user ? `player:${requestUser(req).playerId}` : 'system',
        },
        req.params.id,
        archive.id,
      );
      return { ok: true, ...result };
    },
  );
};

export default archiveRoutes;
