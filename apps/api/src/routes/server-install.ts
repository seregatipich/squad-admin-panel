import {
  type AdminsCfgSyncTransaction,
  appendConfigVersion,
  type DatabaseClient,
  withAdminsCfgServerLock,
  withConfigFileLock,
} from '@squad/db';
import { serverCredentials, serverSettings, servers } from '@squad/db/schema';
import type { Diag } from '@squad/diag';
import {
  ALLOWED_CONFIG_FILES,
  DEPOT_VOLUME_NAME,
  PANEL_CONFIGS_ROOT,
  PANEL_SAVED_ROOT,
  resolveRconHost,
  SERVER_IMAGE,
} from '@squad/shared-config';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AdminsCfgSyncEvent, publishAdminsCfgSyncForServer } from '../lib/admins-cfg-sync.js';
import { writeAuditEntry } from '../lib/audit.js';
import { maskConfigSecrets } from '../lib/config-secrets.js';
import { decryptString, deserialize } from '../lib/crypto.js';
import { planRconFirewall, type RconFirewallPlan } from '../lib/rcon-firewall.js';
import { probeTcpPort } from '../lib/rcon-reachability.js';
import { requestUser } from '../lib/request-user.js';
import { relaunchSidecar } from '../lib/rnsquadjs.js';
import { sha256 } from '../lib/server-configs/common.js';
import { diskWrite, snapshotUnrecordedDisk } from '../lib/server-configs/write.js';
import { containerResourceLimits } from '../lib/server-container.js';
import { containerOnlyPreHandler } from '../lib/server-runtime.js';
import { UUID_RE } from '../lib/uuid.js';
import { trackWsLifecycle } from '../lib/ws-diag.js';
import { sendUnlessStalled } from '../lib/ws-send.js';

const paramsSchema = z.object({ id: z.guid() });

/**
 * Statuses an install may start from: a new or restored server
 * (`pending`) or a failed attempt. Installing over a server that already has
 * a container would re-seed every config file over the operator's edits.
 */
const INSTALLABLE_STATUSES = ['pending', 'failed'] as const;

/**
 * How often a running install refreshes `servers.updated_at`. The
 * status reconciler fails an `installing` row whose `updated_at` is older than
 * `STALE_INSTALL_AFTER_MS` (30 min), and a first depot download alone can take
 * about 25 min, so a live install must keep proving it is alive.
 */
export const INSTALL_HEARTBEAT_MS = 60_000;

// Bind-mounted squad-depot volumes leave Docker's /var/lib/docker/volumes/${name}/_data stub
// directory empty, so reads through it return ENOENT. PANEL_DEPOT_HOST_PATH overrides the root with
// the actual bind-mount source (e.g. ${DATA_DIR}/depot); the Go bridge respects it too
// (apps/bridge/internal/fsx/fsx.go). Resolved on every call so tests can override it via vi.stubEnv
// without a module reload.
function depotHostRoot(): string {
  const v = process.env.PANEL_DEPOT_HOST_PATH;
  return v && v !== '' ? v : `/var/lib/docker/volumes/${DEPOT_VOLUME_NAME}/_data`;
}

function depotMarker(): string {
  return `${depotHostRoot()}/SquadGameServer.sh`;
}

/**
 * Directory holding the SteamCMD depot's default `ServerConfig` templates.
 * Exported for the reset-to-depot-default route in
 * `server-configs.ts`, which re-seeds a single file from the same templates
 * (and re-applies the same Rcon/Server rewrites) as the installer.
 */
export function depotConfigDir(): string {
  return `${depotHostRoot()}/SquadGame/ServerConfig`;
}

interface ProgressLine {
  ts: string;
  step: string;
  stream?: 'stdout' | 'stderr';
  message: string;
}

type Sink = (line: ProgressLine) => void;

async function depotPopulated(app: FastifyInstance): Promise<boolean> {
  try {
    const { content } = await app.bridge.fileRead({ path: depotMarker() });
    return content.length > 0;
  } catch {
    return false;
  }
}

async function ensureDepot(app: FastifyInstance, sink: Sink): Promise<void> {
  if (await depotPopulated(app)) {
    sink({
      ts: new Date().toISOString(),
      step: 'depot',
      message: `depot volume ${DEPOT_VOLUME_NAME} already populated`,
    });
    return;
  }
  sink({
    ts: new Date().toISOString(),
    step: 'depot',
    message: `populating ${DEPOT_VOLUME_NAME} via depot-init container`,
  });
  const { exit_code: exitCode } = await app.bridge.depotUpdate((frame) => {
    const text = typeof frame.data === 'string' ? frame.data : JSON.stringify(frame.data);
    sink({
      ts: new Date().toISOString(),
      step: 'depot',
      message: text,
      stream: frame.stream === 'stderr' ? 'stderr' : 'stdout',
    });
  });
  // The bridge reports a failed SteamCMD run as a normal reply.
  if (exitCode !== 0) throw new Error(`steamcmd failed with exit code ${exitCode}`);
}

async function seedConfigs(
  app: FastifyInstance,
  serverId: string,
  displayName: string,
  rconPort: number,
  rconPassword: string,
  sink: Sink,
): Promise<{ seededCount: number }> {
  const destDir = `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig`;
  sink({ ts: new Date().toISOString(), step: 'configs', message: `seeding ${destDir}` });
  for (const file of ALLOWED_CONFIG_FILES) {
    let content = '';
    try {
      content = (await app.bridge.fileRead({ path: `${depotConfigDir()}/${file}` })).content;
    } catch (err) {
      sink({
        ts: new Date().toISOString(),
        step: 'configs',
        message: `default ${file} not in depot (${(err as Error).message}); creating empty`,
        stream: 'stderr',
      });
    }
    if (file === 'Rcon.cfg') {
      content = rewriteRconCfg(content, { port: rconPort, password: rconPassword });
    } else if (file === 'Server.cfg') {
      content = rewriteServerCfg(content, displayName);
    }
    const contentSha = sha256(content);
    const seedFile = async (tx: AdminsCfgSyncTransaction) => {
      // A `failed` server may have run: the game appends to `Bans.cfg` and hand edits leave other
      // files with bytes no version holds. Keep them as a `system` version before the depot default
      // replaces them; a read that fails for any reason but "missing" aborts the install (#200).
      await snapshotUnrecordedDisk(app.bridge, tx, {
        serverId,
        name: file,
        incomingSha: contentSha,
        authorPlayerId: null,
        authorIp: null,
      });
      // The initial config_versions row makes History / Blame / Diff meaningful from day one.
      // author_user_id=NULL means "system" (the installer); the next human PUT becomes the next
      // version. The history row keeps the RCON password masked; the sha still describes the disk
      // bytes so drift detection compares like with like. The row precedes the disk write so a failed
      // write rolls it back.
      await appendConfigVersion(tx, {
        serverId,
        name: file,
        content: maskConfigSecrets(file, content),
        sha256: contentSha,
        authorPlayerId: null,
        authorLabel: 'system',
        authorIp: null,
        message: `initial install — SteamCMD depot ${file === 'Rcon.cfg' || file === 'Server.cfg' ? '+ panel rewrite' : 'default'}`,
      });
      await app.bridge.fileAtomicWrite(diskWrite(serverId, file, content));
    };
    // The same per-file locks as every other panel config write (`writeVersion`).
    if (file === 'Admins.cfg') {
      await withAdminsCfgServerLock(app.db, serverId, seedFile);
    } else {
      await withConfigFileLock(app.db, serverId, file, seedFile);
    }
  }
  sink({
    ts: new Date().toISOString(),
    step: 'configs',
    message: `seeded ${ALLOWED_CONFIG_FILES.length} files + initial version baseline (saved/ auto-created by docker on container_run)`,
  });
  return { seededCount: ALLOWED_CONFIG_FILES.length };
}

interface InstallEmitContext {
  diag: Diag;
  actorPlayerId: string | undefined;
}

export async function markServerRunningAndEnqueue(
  db: Pick<DatabaseClient, 'transaction'>,
  serverId: string,
  containerId: string,
  event: AdminsCfgSyncEvent,
): Promise<void> {
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(servers)
      .set({ status: 'running', containerId, updatedAt: new Date() })
      .where(and(eq(servers.id, serverId), isNull(servers.deletedAt)))
      .returning({ id: servers.id });
    if (updated.length === 0) throw new Error('server_not_found');
    await publishAdminsCfgSyncForServer(tx, serverId, event);
  });
}

/**
 * Tells the install log whether the api can reach the new server's RCON port
 * through the host firewall. The game is not listening yet, so a refusal means
 * the packets got through; silence means the firewall dropped them, which is
 * what a source that misses the api's address looks like (#262).
 */
async function reportRconReachability(
  emit: (step: string, message: string, stream?: 'stdout' | 'stderr') => void,
  rconHost: string,
  rconPort: number,
  plan: RconFirewallPlan,
): Promise<void> {
  const probe = await probeTcpPort(rconHost, rconPort);
  if (probe === 'reachable') {
    emit('ufw', `tcp/${rconPort} reachable from the api on ${rconHost}`, 'stdout');
    return;
  }
  if (probe === 'unreachable') {
    emit('ufw', `tcp/${rconPort} on ${rconHost} is unreachable from the api (no route)`, 'stderr');
    return;
  }
  const from = plan.route
    ? ` The api connects from ${plan.route.address} (${plan.route.subnet}).`
    : '';
  const fix = plan.route ? ` Set PANEL_RCON_SOURCE_CIDR=${plan.route.subnet}.` : '';
  emit(
    'ufw',
    `tcp/${rconPort} on ${rconHost} did not answer: the host firewall drops the api's connections, ` +
      `so the panel cannot use RCON on this server.${from}${fix} ` +
      "Then change the server's RCON port to open the rule again.",
    'stderr',
  );
}

async function runInstall(
  app: FastifyInstance,
  serverId: string,
  sink: Sink,
  emitCtx: InstallEmitContext,
): Promise<void> {
  const emit = (step: string, message: string, stream?: 'stdout' | 'stderr') =>
    sink({ ts: new Date().toISOString(), step, message, stream });

  const srv = await app.db.query.servers.findFirst({
    where: and(eq(servers.id, serverId), isNull(servers.deletedAt)),
  });
  if (!srv) throw new Error('server_not_found');
  const settings = await app.db.query.serverSettings.findFirst({
    where: eq(serverSettings.serverId, serverId),
  });
  if (!settings) throw new Error('server_settings_missing');
  const creds = await app.db.query.serverCredentials.findFirst({
    where: eq(serverCredentials.serverId, serverId),
  });
  if (!creds) throw new Error('server_credentials_missing');

  await ensureDepot(app, sink);

  const rconPassword = decryptString(
    app.encryptionKey,
    deserialize(Buffer.from(creds.rconPasswordEncrypted)),
  );
  const seedT0 = Date.now();
  const { seededCount } = await seedConfigs(
    app,
    serverId,
    srv.displayName,
    settings.rconPort,
    rconPassword,
    sink,
  );
  await emitCtx.diag.emit({
    component: 'api',
    kind: 'server.install.depot_seed',
    severity: 'info',
    serverId,
    actorPlayerId: emitCtx.actorPlayerId,
    message: `seeded ${seededCount} cfg files`,
    payload: { seededCount, durationMs: Date.now() - seedT0 },
  });

  const rconHost = resolveRconHost(null);
  const rconPlan = await planRconFirewall(app.config.PANEL_RCON_SOURCE_CIDR, rconHost);
  const rconSource = rconPlan.source;
  emit(
    'ufw',
    `allow udp ${settings.gamePort}, udp ${settings.queryPort}, udp ${settings.beaconPort}` +
      (rconSource ? `, tcp ${settings.rconPort} from ${rconSource}` : ''),
  );
  if (rconPlan.warning) emit('ufw', rconPlan.warning, 'stderr');
  if (rconPlan.origin === 'local') {
    emit(
      'ufw',
      `tcp/${settings.rconPort} needs no ufw rule: the api reaches RCON on ${rconHost} without leaving the machine`,
      'stdout',
    );
  }
  const firewallRules: Array<{
    proto: 'udp' | 'tcp';
    port: number;
    comment: string;
    from?: string;
  }> = [
    { proto: 'udp', port: settings.gamePort, comment: 'squad-game' },
    { proto: 'udp', port: settings.queryPort, comment: 'squad-query' },
    { proto: 'udp', port: settings.beaconPort, comment: 'squad-beacon' },
  ];
  if (rconSource) {
    firewallRules.push({
      proto: 'tcp',
      port: settings.rconPort,
      comment: 'squad-rcon',
      from: rconSource,
    });
  }
  for (const { proto, port, comment, from } of firewallRules) {
    const ufwT0 = Date.now();
    try {
      const r = await app.bridge.ufwRule({
        action: 'add',
        proto,
        port,
        comment: `${comment}-${serverId.slice(0, 8)}`,
        ...(from && { from }),
      });
      emit('ufw', `${proto}/${port} ${r.status}`, 'stdout');
      if (from) {
        await app.db
          .update(serverSettings)
          .set({ rconFirewallSource: from })
          .where(eq(serverSettings.serverId, serverId));
      }
      await emitCtx.diag.emit({
        component: 'api',
        kind: 'server.install.ufw_rule',
        severity: 'info',
        serverId,
        actorPlayerId: emitCtx.actorPlayerId,
        message: `${proto}/${port} ${r.status}`,
        payload: { proto, port, status: r.status, durationMs: Date.now() - ufwT0 },
      });
    } catch (err) {
      const errorMessage = (err as Error).message;
      emit('ufw', `${proto}/${port} skipped: ${errorMessage}`, 'stderr');
      await emitCtx.diag.emit({
        component: 'api',
        kind: 'server.install.ufw_rule',
        severity: 'error',
        serverId,
        actorPlayerId: emitCtx.actorPlayerId,
        message: `${proto}/${port} failed: ${errorMessage}`,
        payload: { proto, port, errorMessage, durationMs: Date.now() - ufwT0 },
      });
    }
  }

  await reportRconReachability(emit, rconHost, settings.rconPort, rconPlan);

  // Every Squad container mounts the one shared depot volume. A depot
  // update may have started after the request-time check; booting now would
  // run the server on a half-written install, so fail the install instead.
  if ((await app.redis.get('depot:updating')) !== null) {
    throw new Error('depot_update_in_progress');
  }

  emit('container', `docker run --network host --name squad-${serverId} ${SERVER_IMAGE}`);
  const containerT0 = Date.now();
  const res = await app.bridge.containerRun({
    server_id: serverId,
    image: SERVER_IMAGE,
    game_port: settings.gamePort,
    query_port: settings.queryPort,
    beacon_port: settings.beaconPort,
    rcon_port: settings.rconPort,
    max_players: settings.maxPlayers,
    tickrate: settings.tickrate,
    multihome: settings.multihome,
    configs_host: `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig`,
    saved_host: `${PANEL_SAVED_ROOT}/${serverId}`,
    depot_volume: DEPOT_VOLUME_NAME,
    ...containerResourceLimits(settings),
  });
  emit('container', `started ${res.container_id}`);
  await emitCtx.diag.emit({
    component: 'api',
    kind: 'server.install.container_run',
    severity: 'info',
    serverId,
    actorPlayerId: emitCtx.actorPlayerId,
    message: `container started ${res.container_id}`,
    payload: {
      container_id: res.container_id,
      image: SERVER_IMAGE,
      durationMs: Date.now() - containerT0,
    },
  });

  await markServerRunningAndEnqueue(app.db, serverId, res.container_id, {
    reason: 'server.install.completed',
    actor_player_id: emitCtx.actorPlayerId ?? null,
    enqueued_at: new Date().toISOString(),
  });
  await emitCtx.diag.emit({
    component: 'api',
    kind: 'server.install.verify',
    severity: 'info',
    serverId,
    actorPlayerId: emitCtx.actorPlayerId,
    message: 'server row marked running',
    payload: { container_id: res.container_id },
  });

  // Launch the per-server sidecar in whichever engine the server is assigned
  // to. A shadow sidecar is not load-bearing for
  // the install, so any failure here is logged to the progress stream and
  // swallowed — the server is already running and the install must succeed.
  // The sidecar's read-only Logs bind source needs no preparation: `docker run
  // -v` creates a missing source directory, exactly as on start/restart
  // (servers.ts). The bridge refuses file writes under saved/.
  try {
    const sidecar = await relaunchSidecar(app, serverId);
    emit('sidecar', `rnsquadjs sidecar ${sidecar.containerId} started (${sidecar.mode})`);
  } catch (err) {
    emit('sidecar', `sidecar launch failed (non-fatal): ${(err as Error).message}`, 'stderr');
  }
}

export function rewriteRconCfg(existing: string, opts: { port: number; password: string }): string {
  const lines = existing.split(/\r?\n/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const line = raw;
    const m = /^\s*(Port|Password|IP)\s*=/i.exec(line);
    if (m?.[1]) {
      const key = m[1].toLowerCase();
      seen.add(key);
      if (key === 'port') result.push(`Port=${opts.port}`);
      else if (key === 'password') result.push(`Password=${opts.password}`);
      else if (key === 'ip') result.push(`IP=0.0.0.0`);
    } else {
      result.push(line);
    }
  }
  if (!seen.has('port')) result.push(`Port=${opts.port}`);
  if (!seen.has('password')) result.push(`Password=${opts.password}`);
  if (!seen.has('ip')) result.push(`IP=0.0.0.0`);
  return result.join('\n').replace(/\n+$/, '\n');
}

export function rewriteServerCfg(existing: string, displayName: string): string {
  // display_name is validated (no quotes/CR/LF) at the zod schema, but
  // this is the last line of defense before it becomes a raw Server.cfg
  // directive — strip anything that could break out of the ServerName value
  // or inject additional lines.
  const safeName = displayName.replace(/[\r\n"]/g, '');
  const lines = existing.split(/\r?\n/);
  const result: string[] = [];
  let seenName = false;
  for (const raw of lines) {
    const m = /^\s*ServerName\s*=/i.exec(raw);
    if (m) {
      seenName = true;
      result.push(`ServerName="${safeName}"`);
    } else {
      result.push(raw);
    }
  }
  if (!seenName) result.push(`ServerName="${safeName}"`);
  return result.join('\n').replace(/\n+$/, '\n');
}

const serverInstallRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();
  // Every `:id` in this plugin is a server id; an external server has no
  // container/config tree here, so refuse up front with 409 external_server.
  fast.addHook('preHandler', containerOnlyPreHandler(app));

  fast.post(
    '/api/v1/servers/:id/install',
    {
      config: {
        permissions: ['server:install'],
        audit: { action: 'server.install.started', resource: 'server' },
      },
      schema: { params: paramsSchema },
    },
    async (req, reply) => {
      const { id } = req.params;
      const srv = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, id), isNull(servers.deletedAt)),
      });
      if (!srv) return reply.code(404).send({ error: 'not_found' });
      if (srv.status === 'installing') {
        return reply.code(409).send({ error: 'install_in_progress' });
      }
      if ((await app.redis.get('depot:updating')) !== null) {
        return reply.code(409).send({ error: 'depot_update_in_progress' });
      }
      // Claim the server with one conditional UPDATE, so a double click
      // or a retrying client cannot start two installs, and an installed
      // server is never re-seeded over its operator's config edits.
      const claimed = await app.db
        .update(servers)
        .set({ status: 'installing', updatedAt: new Date() })
        .where(
          and(
            eq(servers.id, id),
            isNull(servers.deletedAt),
            inArray(servers.status, [...INSTALLABLE_STATUSES]),
          ),
        )
        .returning({ id: servers.id });
      if (claimed.length === 0) {
        const current = await app.db.query.servers.findFirst({
          where: and(eq(servers.id, id), isNull(servers.deletedAt)),
          columns: { status: true },
        });
        if (!current) return reply.code(404).send({ error: 'not_found' });
        reply.code(409);
        return current.status === 'installing'
          ? { error: 'install_in_progress' }
          : { error: 'server_not_installable', status: current.status };
      }
      // A retry must not replay the previous attempt's terminal line.
      app.installProgress.reset(id);
      const actorPlayerId = requestUser(req).playerId;
      const actor = { kind: 'steam' as const, playerId: actorPlayerId, tokenId: null };
      const actorIp = req.ip;
      const requestId = req.requestId;
      const installDiag: Diag = {
        emit: (ev) => app.diag.emit({ ...ev, requestId: ev.requestId ?? requestId }),
      };
      await installDiag.emit({
        component: 'api',
        kind: 'server.install.requested',
        severity: 'info',
        serverId: id,
        actorPlayerId,
        message: 'install requested',
        payload: { display_name: srv.displayName, kind: 'install' },
      });
      (async () => {
        const startedAt = Date.now();
        const heartbeat = setInterval(() => {
          app.db
            .update(servers)
            .set({ updatedAt: new Date() })
            .where(and(eq(servers.id, id), eq(servers.status, 'installing')))
            .catch((err: unknown) => {
              app.log.warn({ err, server_id: id }, 'install heartbeat failed');
            });
        }, INSTALL_HEARTBEAT_MS);
        try {
          await runInstall(
            app,
            id,
            (line) => {
              // SteamCMD output is hundreds of lines; only the step markers
              // (no stream) are worth an info record each.
              if (line.stream) app.log.debug({ server_id: id, ...line }, 'install progress');
              else app.log.info({ server_id: id, ...line }, 'install progress');
              app.installProgress.publish(id, line);
            },
            { diag: installDiag, actorPlayerId },
          );
          await writeAuditEntry(app.db, {
            actor,
            actorIp,
            actionType: 'server.install.completed',
            targetType: 'server',
            targetId: id,
            context: { durationMs: Date.now() - startedAt },
            statusCode: 200,
            durationMs: Date.now() - startedAt,
          });
          await installDiag.emit({
            component: 'api',
            kind: 'server.install.done',
            severity: 'info',
            serverId: id,
            actorPlayerId,
            message: 'install complete',
            payload: { totalDurationMs: Date.now() - startedAt },
          });
          app.installProgress.publish(id, {
            ts: new Date().toISOString(),
            step: 'done',
            message: 'install complete; container running',
          });
        } catch (err) {
          const errorMessage = (err as Error).message;
          app.log.error({ err, server_id: id }, 'install failed');
          try {
            await app.db
              .update(servers)
              .set({ status: 'failed', updatedAt: new Date() })
              .where(eq(servers.id, id));
            await writeAuditEntry(app.db, {
              actor,
              actorIp,
              actionType: 'server.install.failed',
              targetType: 'server',
              targetId: id,
              context: { error: errorMessage, durationMs: Date.now() - startedAt },
              statusCode: 500,
              durationMs: Date.now() - startedAt,
            });
            await installDiag.emit({
              component: 'api',
              kind: 'server.install.failed',
              severity: 'error',
              serverId: id,
              actorPlayerId,
              message: `install failed: ${errorMessage}`,
              payload: {
                stage: 'runInstall',
                errorMessage,
                totalDurationMs: Date.now() - startedAt,
              },
            });
          } finally {
            app.installProgress.publish(id, {
              ts: new Date().toISOString(),
              step: 'error',
              message: errorMessage,
              stream: 'stderr',
            });
          }
        } finally {
          clearInterval(heartbeat);
        }
      })().catch((err) => {
        // If the `catch` block above itself fails (e.g. the status='failed' UPDATE),
        // the row stays 'installing' until the 30-minute watchdog and retries get 409.
        app.log.error({ err, server_id: id }, 'install failure handling itself failed');
      });
      return { status: 'installing', server_id: id };
    },
  );

  fast.get(
    '/api/v1/servers/:id/install/progress',
    {
      config: { permissions: ['server:view'], audit: false },
      schema: { params: paramsSchema },
    },
    async (req) => {
      return { lines: app.installProgress.snapshot(req.params.id) };
    },
  );

  app.get(
    '/api/v1/servers/:id/install/ws',
    {
      websocket: true,
      config: { permissions: ['server:view'], audit: false },
    },
    (socket, req) => {
      const params = (req.params ?? {}) as { id?: string };
      const id = params.id;
      if (!id || !UUID_RE.test(id)) {
        socket.send(JSON.stringify({ error: 'invalid_id' }));
        socket.close();
        return;
      }

      trackWsLifecycle(app, socket, req, id);

      // A viewer that stops reading is dropped rather than buffering the
      // install output in the API process (the same limit as the other push
      // sockets, see `ws-send.ts`).
      const snapshot = app.installProgress.snapshot(id);
      for (const line of snapshot) {
        if (!sendUnlessStalled(socket, JSON.stringify(line))) return;
      }
      // An install that ended before the socket connected publishes no
      // further line, so the terminal frame must come from the snapshot.
      const last = snapshot.at(-1);
      if (last && (last.step === 'done' || last.step === 'error')) {
        socket.send(JSON.stringify({ done: true, final: last.step }));
        socket.close();
        return;
      }
      const unsubscribe = app.installProgress.subscribe(id, (line) => {
        try {
          if (!sendUnlessStalled(socket, JSON.stringify(line))) return;
          if (line.step === 'done' || line.step === 'error') {
            socket.send(JSON.stringify({ done: true, final: line.step }));
            socket.close();
          }
        } catch {
          // socket gone
        }
      });
      socket.on('close', () => {
        unsubscribe();
      });
    },
  );
};

export default serverInstallRoutes;
