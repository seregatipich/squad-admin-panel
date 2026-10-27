import { serverCredentials, serverSettings, servers } from '@squad/db/schema';
import { resolveRconHost } from '@squad/shared-config';
import { serverPatch, serverSettingsUpdate } from '@squad/shared-types';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { encrypt, serialize } from '../lib/crypto.js';
import { idParam } from '../lib/id-param.js';
import { syncLicenseCfg } from '../lib/license-cfg.js';
import { planRconFirewall, rconRuleSources } from '../lib/rcon-firewall.js';
import { requestUser } from '../lib/request-user.js';
import { hasContainerPortConflict } from '../lib/server-ports.js';
import { isExternalRuntime } from '../lib/server-runtime.js';

/** Statuses that allow port changes (server is not running). */
const PORT_CHANGEABLE_STATUSES = new Set(['stopped', 'ready', 'pending', 'failed']);

/** Fields that map to a port column for conflict-checking and UFW updates. */
const PORT_FIELDS = ['game_port', 'query_port', 'beacon_port', 'rcon_port'] as const;
type PortField = (typeof PORT_FIELDS)[number];

/** Firewall protocol of each port field. */
const PORT_PROTO: Record<PortField, 'udp' | 'tcp'> = {
  game_port: 'udp',
  query_port: 'udp',
  beacon_port: 'udp',
  rcon_port: 'tcp',
};

/** Port column of each port field. */
const PORT_COLUMN = {
  game_port: 'gamePort',
  query_port: 'queryPort',
  beacon_port: 'beaconPort',
  rcon_port: 'rconPort',
} as const satisfies Record<PortField, keyof typeof serverSettings.$inferSelect>;

/** One UFW rule as the bridge `ufw_rule` call takes it (minus the action). */
interface UfwRuleSpec {
  port: number;
  proto: 'udp' | 'tcp';
  /** Source the rule is restricted to; absent means every source. */
  from?: string;
}

/**
 * Rules a port change must add and remove. A rule both the old and the new
 * port set need (a port moved from one field to another with the same
 * protocol) is neither added nor removed, so closing the old ports never
 * closes one the server still uses and a rollback never closes a rule that
 * existed before.
 *
 * RCON (#262) is the one TCP port: it is added only for `rconSource` (no rule at
 * all without one), and removed under every source its rule may exist for,
 * including the unrestricted rule installs created before `rconSource` existed.
 *
 * @param current - The settings row before the change.
 * @param portChange - Fields whose port actually changes, with the new value.
 * @param rconSource - `PANEL_RCON_SOURCE_CIDR`, if configured.
 */
function ufwRuleChanges(
  current: typeof serverSettings.$inferSelect,
  portChange: Partial<Record<PortField, number>>,
  rconSource: string | undefined,
): { toAdd: UfwRuleSpec[]; toRemove: UfwRuleSpec[] } {
  const key = (rule: UfwRuleSpec) => `${rule.port}/${rule.proto}`;
  const oldRules = PORT_FIELDS.map((field) => ({
    port: current[PORT_COLUMN[field]],
    proto: PORT_PROTO[field],
  }));
  const newRules = PORT_FIELDS.map((field) => ({
    port: portChange[field] ?? current[PORT_COLUMN[field]],
    proto: PORT_PROTO[field],
  }));
  const oldKeys = new Set(oldRules.map(key));
  const newKeys = new Set(newRules.map(key));
  const toAdd = newRules
    .filter((rule) => !oldKeys.has(key(rule)))
    .flatMap((rule): UfwRuleSpec[] => {
      if (rule.proto === 'udp') return [rule];
      return rconSource ? [{ ...rule, from: rconSource }] : [];
    });
  const toRemove = oldRules
    .filter((rule) => !newKeys.has(key(rule)))
    .flatMap((rule): UfwRuleSpec[] => {
      if (rule.proto === 'udp') return [rule];
      return rconRuleSources(rconSource, current.rconFirewallSource).map((from) => ({
        ...rule,
        ...(from && { from }),
      }));
    });
  return { toAdd, toRemove };
}

function serializeSettings(row: typeof serverSettings.$inferSelect) {
  return {
    server_id: row.serverId,
    install_path: row.installPath,
    game_port: row.gamePort,
    query_port: row.queryPort,
    beacon_port: row.beaconPort,
    rcon_port: row.rconPort,
    max_players: row.maxPlayers,
    tickrate: row.tickrate,
    multihome: row.multihome,
    extra_args: row.extraArgs,
    cpu_affinity: row.cpuAffinity,
    cpu_weight: row.cpuWeight,
    niceness: row.niceness,
    memory_high_mb: row.memoryHighMb,
    memory_max_mb: row.memoryMaxMb,
    pids_limit: row.pidsLimit,
    io_weight: row.ioWeight,
    seed_live_at: row.seedLiveAt,
    seed_hysteresis: row.seedHysteresis,
    chat_commands_enabled: row.chatCommandsEnabled,
    rules_text: row.rulesText,
    archive_logs_to_backup: row.archiveLogsToBackup,
  };
}

const serverSettingsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  /**
   * PUT /api/v1/servers/:id/settings
   * Partially updates the server_settings row.
   * - Port changes only allowed when server is stopped/ready/pending/failed.
   * - `multihome` must be a bare IP literal (it becomes a launch argument).
   * - Launch-arg and cgroup knobs (extra_args, cpu_affinity, cpu_weight,
   *   niceness, io_weight) are rejected with 400 unless unset (''/null, then
   *   ignored): the container is never started with them. The stored
   *   columns are still echoed back read-only.
   * - Resource limits `memory_max_mb` (`docker run --memory`), `memory_high_mb`
   *   (`--memory-reservation`) and `pids_limit` (`--pids-limit`) are stored
   *   (`null` = unlimited) and reach the container the next time it is
   *   created, i.e. on the next start or restart — like the ports and
   *   `max_players`, a running container keeps the limits it was created with.
   *   A soft limit above the effective hard limit answers 400
   *   `memory_high_exceeds_max`.
   * - New ports must not conflict with other active servers' ports.
   * - Same-server ports (across all four port fields) must all be distinct.
   * - If ports change, the new UFW rules are added first (a failure rolls
   *   them back and answers 502 `ufw_update_failed` with nothing saved), then
   *   the row is saved, then the old rules are removed.
   */
  fast.put(
    '/api/v1/servers/:id/settings',
    {
      config: {
        permissions: ['server:edit_settings'],
        audit: { action: 'server.update_settings', resource: 'server' },
      },
      schema: { params: idParam, body: serverSettingsUpdate },
    },
    async (req, reply) => {
      const { id } = req.params;
      const body = req.body;

      // --- load server row ---
      const server = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, id), isNull(servers.deletedAt)),
      });
      if (!server) return reply.code(404).send({ error: 'not_found' });

      const currentSettings = await app.db.query.serverSettings.findFirst({
        where: eq(serverSettings.serverId, id),
      });
      if (!currentSettings) return reply.code(404).send({ error: 'settings_not_found' });

      // --- detect which ports (if any) are being changed ---
      const portChange: Partial<Record<PortField, number>> = {};
      for (const field of PORT_FIELDS) {
        const newVal = body[field];
        if (newVal !== undefined && newVal !== currentSettings[PORT_COLUMN[field]]) {
          portChange[field] = newVal;
        }
      }

      const hasPortChange = Object.keys(portChange).length > 0;

      // --- guard: an external server's ports describe a remote host and are
      // edited through PUT /external-connection (no UFW, no container) ---
      if (hasPortChange && isExternalRuntime(server.runtime)) {
        reply.code(409);
        return {
          error: 'external_server',
          message: 'Ports of an external server are changed via PUT /external-connection.',
        };
      }

      // --- guard: ports only changeable when server is not running ---
      if (hasPortChange && !PORT_CHANGEABLE_STATUSES.has(server.status)) {
        reply.code(409);
        return {
          error: 'server_running',
          message: 'Port changes are only allowed when the server is stopped or ready.',
        };
      }

      // --- compute the effective full set of ports after the update ---
      const effectiveGamePort = body.game_port ?? currentSettings.gamePort;
      const effectiveQueryPort = body.query_port ?? currentSettings.queryPort;
      const effectiveBeaconPort = body.beacon_port ?? currentSettings.beaconPort;
      const effectiveRconPort = body.rcon_port ?? currentSettings.rconPort;

      if (hasPortChange) {
        // same-server uniqueness is already enforced by the schema refine() but
        // only for the ports provided in the body — we must check the merged set.
        const allPorts = [
          effectiveGamePort,
          effectiveQueryPort,
          effectiveBeaconPort,
          effectiveRconPort,
        ];
        if (new Set(allPorts).size !== allPorts.length) {
          return reply
            .code(409)
            .send({ error: 'duplicate_ports', message: 'All four server ports must be distinct.' });
        }

        // cross-server conflict: any port that changed must not exist on another server
        const changedPortValues = Object.values(portChange);
        if (await hasContainerPortConflict(app.db, changedPortValues, id)) {
          reply.code(409);
          return {
            error: 'port_conflict',
            message: 'One or more ports are already in use by another server.',
          };
        }
      }

      // --- the body's soft limit must fit the hard limit that will be stored ---
      // (the schema only compares the two when one request carries both)
      const effectiveMemoryHighMb =
        body.memory_high_mb !== undefined ? body.memory_high_mb : currentSettings.memoryHighMb;
      const effectiveMemoryMaxMb =
        body.memory_max_mb !== undefined ? body.memory_max_mb : currentSettings.memoryMaxMb;
      if (
        effectiveMemoryHighMb !== null &&
        effectiveMemoryMaxMb !== null &&
        effectiveMemoryHighMb > effectiveMemoryMaxMb
      ) {
        reply.code(400);
        return {
          error: 'memory_high_exceeds_max',
          message: 'The soft memory limit must not exceed the hard memory limit.',
        };
      }

      // --- build the update set ---
      const updateSet: Partial<typeof serverSettings.$inferInsert> = {};

      if (body.game_port !== undefined) updateSet.gamePort = body.game_port;
      if (body.query_port !== undefined) updateSet.queryPort = body.query_port;
      if (body.beacon_port !== undefined) updateSet.beaconPort = body.beacon_port;
      if (body.rcon_port !== undefined) updateSet.rconPort = body.rcon_port;
      if (body.max_players !== undefined) updateSet.maxPlayers = body.max_players;
      if (body.tickrate !== undefined) updateSet.tickrate = body.tickrate;
      if (body.multihome !== undefined) updateSet.multihome = body.multihome ?? null;
      if (body.memory_high_mb !== undefined) updateSet.memoryHighMb = body.memory_high_mb;
      if (body.memory_max_mb !== undefined) updateSet.memoryMaxMb = body.memory_max_mb;
      if (body.pids_limit !== undefined) updateSet.pidsLimit = body.pids_limit;
      if (body.chat_commands_enabled !== undefined)
        updateSet.chatCommandsEnabled = body.chat_commands_enabled;
      if ('rules_text' in body) updateSet.rulesText = body.rules_text ?? null;
      if (body.archive_logs_to_backup !== undefined)
        updateSet.archiveLogsToBackup = body.archive_logs_to_backup;

      // --- open new ports, persist, then close old ports ---
      // Order matters: until the DB points at the new ports the old ones must
      // stay open, and a failed `add` must leave host and DB as they were.
      const { source: rconSource } = await planRconFirewall(
        app.config.PANEL_RCON_SOURCE_CIDR,
        resolveRconHost(null),
      );
      const { toAdd, toRemove } = ufwRuleChanges(currentSettings, portChange, rconSource);
      const added: UfwRuleSpec[] = [];
      // The new RCON rule exists only when a source was worked out; the row records which one,
      // so a later delete or port change removes it under that source (#282).
      if (portChange.rcon_port !== undefined) {
        updateSet.rconFirewallSource = toAdd.find((rule) => rule.proto === 'tcp')?.from ?? null;
      }
      try {
        for (const rule of toAdd) {
          // A restricted add also removes the unrestricted rule and fails when that removal
          // fails, after the restricted rule is already in place; it must be rolled back too.
          if (rule.from) added.push(rule);
          await app.bridge.ufwRule({ action: 'add', ...rule });
          if (!rule.from) added.push(rule);
        }
      } catch (err) {
        for (const rule of added) {
          await app.bridge.ufwRule({ action: 'remove', ...rule }).catch((rollbackErr) => {
            req.log.warn({ err: rollbackErr, rule }, 'ufw rollback of added rule failed');
          });
        }
        req.log.error({ err, id }, 'ufw rule add failed; port change aborted');
        reply.code(502);
        return {
          error: 'ufw_update_failed',
          message: 'Opening the new ports failed; the previous ports are unchanged.',
        };
      }

      await app.db.update(serverSettings).set(updateSet).where(eq(serverSettings.serverId, id));

      for (const rule of toRemove) {
        await app.bridge.ufwRule({ action: 'remove', ...rule }).catch((err) => {
          // The server already uses the new ports; a leftover rule only keeps
          // an unused port open, which must not fail the saved change.
          req.log.warn({ err, rule, id }, 'ufw removal of old port rule failed');
        });
      }

      // --- return updated settings ---
      const updated = await app.db.query.serverSettings.findFirst({
        where: eq(serverSettings.serverId, id),
      });
      if (!updated) return reply.code(500).send({ error: 'settings_read_failed' });

      // config.audit-based routes write only the action, not what
      // changed — for security-sensitive fields (ports, UFW, resource
      // limits) there was no way to reconstruct the before/after from
      // audit_log alone. serializeSettings() never touches secrets (no
      // license fields live on server_settings), so the full before/after
      // is safe to record as-is.
      req.auditSnapshots = {
        before: serializeSettings(currentSettings),
        after: serializeSettings(updated),
      };

      return serializeSettings(updated);
    },
  );

  /**
   * PATCH /api/v1/servers/:id
   * Updates server metadata (display_name, description, tags) and the server
   * license. A license change is persisted to server_credentials
   * (key encrypted, license_updated_at stamped) and then synced to disk as
   * License.cfg via syncLicenseCfg — a requires_restart file, so no reload is
   * fired; the UI derives a restart badge from license_updated_at instead.
   */
  fast.patch(
    '/api/v1/servers/:id',
    {
      config: {
        permissions: ['server:edit_settings'],
        audit: { action: 'server.patch', resource: 'server' },
      },
      schema: { params: idParam, body: serverPatch },
      attachValidation: true,
    },
    async (req, reply) => {
      if (req.validationError) {
        const issues = (req.validationError.validation ?? []) as Array<{ message?: string }>;
        if (issues.some((issue) => issue.message === 'license_incomplete')) {
          return reply.code(422).send({ error: 'license_incomplete' });
        }
        throw req.validationError;
      }
      const { id } = req.params;
      const body = req.body;

      const server = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, id), isNull(servers.deletedAt)),
      });
      if (!server) return reply.code(404).send({ error: 'not_found' });

      // config.audit records only the action by default; capture
      // before/after here so audit_log can show what a PATCH actually
      // changed. The license key itself is never recorded, only whether a
      // key ends up present — the same redaction PUT /settings' sibling
      // license flows apply elsewhere.
      const licenseBefore = await app.db.query.serverCredentials.findFirst({
        where: eq(serverCredentials.serverId, id),
      });
      const auditBefore = {
        display_name: server.displayName,
        description: server.description,
        tags: server.tags,
        license_id: licenseBefore?.licenseId ?? null,
        has_license_key: licenseBefore?.licenseKeyEncrypted != null,
      };

      const updateSet: Partial<typeof servers.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (body.display_name !== undefined) updateSet.displayName = body.display_name;
      if ('description' in body) updateSet.description = body.description ?? null;
      if (body.tags !== undefined) updateSet.tags = body.tags;

      await app.db.update(servers).set(updateSet).where(eq(servers.id, id));

      if (body.license_id !== undefined || body.license_key !== undefined) {
        const credUpdate: Partial<typeof serverCredentials.$inferInsert> = {};
        if (body.license_key === null) {
          // Detach: clear the whole license; syncLicenseCfg writes the
          // comment-only placeholder to disk.
          credUpdate.licenseId = null;
          credUpdate.licenseKeyEncrypted = null;
          credUpdate.licenseUpdatedAt = null;
        } else {
          const creds = await app.db.query.serverCredentials.findFirst({
            where: eq(serverCredentials.serverId, id),
          });
          if (body.license_id !== undefined) credUpdate.licenseId = body.license_id;
          if (body.license_key !== undefined) {
            credUpdate.licenseKeyEncrypted = serialize(
              encrypt(app.encryptionKey, body.license_key),
            );
          }
          // Stamp only when a key ends up stored — an id saved without any key
          // changes nothing Squad can apply, so no restart badge.
          const willHaveKey = body.license_key !== undefined || creds?.licenseKeyEncrypted != null;
          credUpdate.licenseUpdatedAt = willHaveKey ? new Date() : null;
        }
        await app.db
          .update(serverCredentials)
          .set(credUpdate)
          .where(eq(serverCredentials.serverId, id));
        await syncLicenseCfg(app, id, requestUser(req).playerId, req.ip);
      }

      const updated = await app.db.query.servers.findFirst({
        where: eq(servers.id, id),
      });
      if (!updated) return reply.code(500).send({ error: 'server_read_failed' });

      const licenseAfter = await app.db.query.serverCredentials.findFirst({
        where: eq(serverCredentials.serverId, id),
      });
      req.auditSnapshots = {
        before: auditBefore,
        after: {
          display_name: updated.displayName,
          description: updated.description,
          tags: updated.tags,
          license_id: licenseAfter?.licenseId ?? null,
          has_license_key: licenseAfter?.licenseKeyEncrypted != null,
        },
      };

      return {
        id: updated.id,
        display_name: updated.displayName,
        slug: updated.slug,
        description: updated.description,
        status: updated.status,
        tags: updated.tags,
        created_at: updated.createdAt,
        updated_at: updated.updatedAt,
      };
    },
  );
};

export default serverSettingsRoutes;
