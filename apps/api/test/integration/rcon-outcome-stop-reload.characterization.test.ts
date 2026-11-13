import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { rconCommandJournal, serverCredentials, serverSettings, servers } from '@squad/db/schema';
import type { DiagEvent } from '@squad/diag';
import { rconCommandStream, rconPauseKey } from '@squad/shared-types';
import { eq, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { encrypt, serialize } from '../../src/lib/crypto.js';
import {
  type FakeRconWorker,
  type FakeRconWorkerReply,
  startFakeRconWorker,
} from '../helpers/fake-rcon-worker.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * Characterization of origin/dev 9016f2d22 (T12.1, #182): what `POST /api/v1/servers/:id/stop` and
 * the live config reload report for every delivery result of their RCON commands, and what they
 * leave behind. Expected values are what the code did when this file was written; a surprising
 * one is pinned as it is and named in its title.
 *
 * Nothing here mocks the client, the codec or the outcome decoding, so the file keeps holding while
 * they are replaced:
 * - worker path: a fake worker on Redis (`startFakeRconWorker`) answers through the result key;
 * - direct fallback (`worker_not_connected`): a fake Squad RCON server on a local socket;
 * - journal: `rcon_command_journal` rows of the direct path, the `source` field of the command
 *   stream entry of the worker path (worker-rcon writes the journal rows of that path itself).
 */

const OWNER_STEAM_ID = testSteamId(188300);
const GRACE_PERIOD_MS = 15_000;
const BROADCAST_REPLY = 'Message broadcasted <Server is shutting down in 15 seconds>';
const END_MATCH_REPLY = 'Match ended';
const RELOAD_REPLY = 'Reloading server config...';
const BROADCAST_REJECTION = 'ERROR: AdminBroadcast is not a valid admin command';
const END_MATCH_REJECTION = 'ERROR: AdminEndMatch is not a valid admin command';
const RELOAD_REJECTION = 'ERROR: AdminReloadServerConfig is not a valid admin command';

let h: IntegrationHarness;
let captured: DiagEvent[];
let game: FakeGame | undefined;
let worker: FakeRconWorker | undefined;

/** How the fake game answers a connection. */
type GameBehaviour =
  | { kind: 'reply'; replies: Record<string, string> }
  | { kind: 'auth_failed' }
  | { kind: 'close_on_command' };

interface FakeGame {
  port: number;
  /** Commands the game read, in order. */
  commands: string[];
  connections: () => number;
  close: () => Promise<void>;
}

function packet(id: number, type: number, body: string): Buffer {
  const payload = Buffer.from(body, 'utf-8');
  const buf = Buffer.alloc(4 + 4 + payload.byteLength + 2);
  buf.writeInt32LE(id, 0);
  buf.writeInt32LE(type, 4);
  payload.copy(buf, 8);
  const header = Buffer.alloc(4);
  header.writeInt32LE(buf.byteLength, 0);
  return Buffer.concat([header, buf]);
}

/** A local socket that speaks enough of Squad's RCON for the API's direct connection. */
async function startFakeGame(behaviour: GameBehaviour): Promise<FakeGame> {
  const commands: string[] = [];
  let connections = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((sock) => {
    connections += 1;
    sockets.add(sock);
    sock.on('error', () => undefined);
    sock.on('close', () => sockets.delete(sock));
    let pending = Buffer.alloc(0);
    sock.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.byteLength >= 4 && pending.byteLength - 4 >= pending.readInt32LE(0)) {
        const size = pending.readInt32LE(0);
        const id = pending.readInt32LE(4);
        const type = pending.readInt32LE(8);
        const body = pending.subarray(12, 4 + size - 2).toString('utf-8');
        pending = pending.subarray(4 + size);
        if (type === 3) {
          sock.write(packet(behaviour.kind === 'auth_failed' ? -1 : id, 2, ''));
        } else if (body === '') {
          sock.write(packet(id, 0, ''));
        } else {
          commands.push(body);
          if (behaviour.kind === 'close_on_command') {
            sock.destroy();
            return;
          }
          if (behaviour.kind === 'reply') {
            const verb = body.split(' ')[0] ?? '';
            sock.write(packet(id, 0, behaviour.replies[verb] ?? ''));
          }
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    commands,
    connections: () => connections,
    close: () =>
      new Promise<void>((resolve) => {
        for (const sock of sockets) sock.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const probe = await startFakeGame({ kind: 'reply', replies: {} });
  const { port } = probe;
  await probe.close();
  return port;
}

function diagPayload(kind: string): Record<string, unknown> | undefined {
  return captured.find((event) => event.kind === kind)?.payload as
    | Record<string, unknown>
    | undefined;
}

function graceWaited(): boolean {
  return vi.mocked(globalThis.setTimeout).mock.calls.some(([, delay]) => delay === GRACE_PERIOD_MS);
}

/** The journal rows of `serverId`, once `count` of them exist, in a stable order. */
async function journalOf(serverId: string, count: number) {
  await expect
    .poll(
      async () =>
        (
          await h.db
            .select()
            .from(rconCommandJournal)
            .where(eq(rconCommandJournal.serverId, serverId))
        ).length,
      { timeout: 5_000 },
    )
    .toBe(count);
  const rows = await h.db
    .select()
    .from(rconCommandJournal)
    .where(eq(rconCommandJournal.serverId, serverId));
  return rows
    .map((row) => ({
      source: row.source,
      verb: row.verb,
      phase: row.phase,
      reason: row.reason,
      replyVerdict: row.replyVerdict,
      requestId: row.requestId,
      actorPlayerId: row.actorPlayerId,
    }))
    .sort((a, b) => `${a.source}/${a.phase}`.localeCompare(`${b.source}/${b.phase}`));
}

/** What the command stream of `serverId` holds: the command, the `source` field and whether a deadline is set. */
async function streamOf(serverId: string) {
  const entries = await h.redis.xrange(rconCommandStream(serverId), '-', '+');
  return entries.map(([, fields]) => {
    const field = (name: string) => fields[fields.indexOf(name) + 1];
    const request = JSON.parse(field('request') ?? '{}') as { command: string; args: string[] };
    return {
      command: request.command,
      args: request.args,
      source: field('source'),
      hasDeadline: Boolean(field('deadline_at')),
    };
  });
}

async function setStatus(serverId: string, status: Record<string, unknown>): Promise<void> {
  await h.redis.set(`rcon:status:${serverId}`, JSON.stringify(status), 'EX', 120);
}

describeIfDbAndRedis('stop and config reload RCON outcomes (characterization of 9016f2d22)', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  beforeEach(() => {
    captured = [];
    h.app.diag.emit = async (event) => {
      captured.push(event);
    };
    // Only the 15 s grace period is shortened; every other timer keeps its delay.
    const realSetTimeout = globalThis.setTimeout as unknown as (...args: unknown[]) => unknown;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: () => void,
      delay?: number,
      ...args: unknown[]
    ) =>
      realSetTimeout(
        handler,
        delay === GRACE_PERIOD_MS ? 0 : delay,
        ...args,
      )) as unknown as typeof setTimeout);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await worker?.stop();
    worker = undefined;
    await game?.close();
    game = undefined;
  });

  describe('POST /api/v1/servers/:id/stop', () => {
    async function seedRunningServer(rconPort: number): Promise<string> {
      const id = uuidv7();
      await h.db.insert(servers).values({
        id,
        displayName: `Stop ${id}`,
        slug: `stop-char-${id.slice(-12)}`,
        status: 'running',
      });
      await h.db.insert(serverSettings).values({
        serverId: id,
        installPath: `/var/lib/squad-panel/configs/${id}`,
        gamePort: 7787,
        queryPort: 27165,
        beaconPort: 15000,
        rconPort,
      });
      await h.db.insert(serverCredentials).values({
        serverId: id,
        rconHost: '127.0.0.1',
        rconPort,
        rconPasswordEncrypted: serialize(encrypt(h.app.encryptionKey, 'rcon-pw')),
      });
      return id;
    }

    /** Stops a fresh server against the fake game; the worker, when `reply` is given, is connected. */
    async function stopServer(opts: {
      game?: GameBehaviour;
      reply?: (command: string) => FakeRconWorkerReply;
      status?: Record<string, unknown>;
      pauseKey?: boolean;
    }) {
      game = await startFakeGame(opts.game ?? { kind: 'reply', replies: {} });
      const id = await seedRunningServer(game.port);
      if (opts.pauseKey) {
        await h.redis.set(
          rconPauseKey(id),
          JSON.stringify({ until: Date.now() + 600_000 }),
          'EX',
          600,
        );
      }
      if (opts.reply) {
        const reply = opts.reply;
        worker = await startFakeRconWorker(h.redis, id, (request) => reply(request.command));
      }
      if (opts.status) await setStatus(id, opts.status);
      const containerStop = vi.fn(async () => ({ status: 'ok' }));
      h.bridge.containerStop = containerStop;
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${id}/stop`,
        headers: { cookie: await loginAsOwner(h) },
      });
      if (opts.pauseKey) await h.redis.del(rconPauseKey(id));
      return { id, res, containerStop };
    }

    describe('through worker-rcon', () => {
      it('replied: reports both commands as sent with the worker request ids and a journal source', async () => {
        const { id, res, containerStop } = await stopServer({
          reply: (command) => ({
            kind: 'ok',
            response: command === 'AdminBroadcast' ? BROADCAST_REPLY : END_MATCH_REPLY,
          }),
        });

        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ status: 'stopping' });
        expect(containerStop).toHaveBeenCalledWith({ name: `squad-${id}`, timeout_sec: 60 });
        expect(graceWaited()).toBe(true);
        expect(diagPayload('server.stop.broadcast')).toEqual({
          ok: true,
          via: 'worker-rcon',
          requestId: worker?.requests[0]?.request_id,
          raw_response: BROADCAST_REPLY,
          durationMs: expect.any(Number),
        });
        expect(diagPayload('server.stop.end_match')).toEqual({
          ok: true,
          via: 'worker-rcon',
          requestId: worker?.requests[1]?.request_id,
          raw_response: END_MATCH_REPLY,
          durationMs: expect.any(Number),
        });
        expect(worker?.requests.map((r) => [r.command, r.args, r.actor_player_id])).toEqual([
          ['AdminBroadcast', ['Server is shutting down in 15 seconds'], h.seed.ownerPlayerId],
          ['AdminEndMatch', [], h.seed.ownerPlayerId],
        ]);
        expect(await streamOf(id)).toEqual([
          {
            command: 'AdminBroadcast',
            args: ['Server is shutting down in 15 seconds'],
            source: 'api:server.stop.broadcast',
            hasDeadline: true,
          },
          {
            command: 'AdminEndMatch',
            args: [],
            source: 'api:server.stop.end-match',
            hasDeadline: true,
          },
        ]);
        expect(game?.connections()).toBe(0);
      });

      it('game-rejected: reports both commands as failed with the game text, skips the grace period and never dials', async () => {
        const { id, res, containerStop } = await stopServer({
          reply: (command) => ({
            kind: 'ok',
            response: command === 'AdminBroadcast' ? BROADCAST_REJECTION : END_MATCH_REJECTION,
          }),
        });

        expect(res.statusCode).toBe(200);
        expect(containerStop).toHaveBeenCalledWith({ name: `squad-${id}`, timeout_sec: 60 });
        expect(graceWaited()).toBe(false);
        expect(diagPayload('server.stop.broadcast')).toMatchObject({
          ok: false,
          via: 'worker-rcon',
          requestId: worker?.requests[0]?.request_id,
          raw_response: BROADCAST_REJECTION,
        });
        expect(diagPayload('server.stop.end_match')).toMatchObject({
          ok: false,
          via: 'worker-rcon',
          requestId: worker?.requests[1]?.request_id,
          raw_response: END_MATCH_REJECTION,
        });
        expect(captured.find((event) => event.kind === 'server.stop.end_match')?.severity).toBe(
          'error',
        );
        expect(game?.connections()).toBe(0);
      });

      it('not sent: reports the worker error text as the response and never dials', async () => {
        const { res } = await stopServer({
          reply: () => ({ kind: 'error', error: 'rcon not connected' }),
        });

        expect(res.statusCode).toBe(200);
        expect(graceWaited()).toBe(false);
        expect(diagPayload('server.stop.broadcast')).toMatchObject({
          ok: false,
          via: 'worker-rcon',
          requestId: worker?.requests[0]?.request_id,
          raw_response: 'rcon not connected',
        });
        expect(diagPayload('server.stop.end_match')).toMatchObject({
          ok: false,
          via: 'worker-rcon',
          raw_response: 'rcon not connected',
        });
        expect(game?.connections()).toBe(0);
      });

      it('indeterminate: reports an exec timeout of the broadcast and a silent end-match (timeout) as failed, never dials', async () => {
        const { res } = await stopServer({
          reply: (command) =>
            command === 'AdminBroadcast'
              ? { kind: 'error', error: 'rcon exec timeout' }
              : { kind: 'silence' },
        });

        expect(res.statusCode).toBe(200);
        expect(diagPayload('server.stop.broadcast')).toMatchObject({
          ok: false,
          via: 'worker-rcon',
          raw_response: 'rcon exec timeout',
        });
        expect(diagPayload('server.stop.end_match')).toMatchObject({
          ok: false,
          via: 'worker-rcon',
          requestId: worker?.requests[1]?.request_id,
          raw_response: 'timeout',
        });
        expect(game?.connections()).toBe(0);
      }, 20_000);

      it('paused: reports both commands as failed with the pause deadline, enqueues nothing, never dials, and names via "direct" (surprise)', async () => {
        const until = new Date(Date.now() + 600_000).toISOString();
        const { id, res, containerStop } = await stopServer({
          status: { state: 'paused', until, by_name: 'Operator' },
        });

        expect(res.statusCode).toBe(200);
        expect(containerStop).toHaveBeenCalledWith({ name: `squad-${id}`, timeout_sec: 60 });
        expect(graceWaited()).toBe(false);
        // `via` stays at its initial value although no direct connection was made.
        expect(diagPayload('server.stop.broadcast')).toMatchObject({
          ok: false,
          via: 'direct',
          requestId: undefined,
          raw_response: `rcon paused until ${until}`,
        });
        expect(diagPayload('server.stop.end_match')).toMatchObject({
          ok: false,
          via: 'direct',
          raw_response: `rcon paused until ${until}`,
        });
        expect(await streamOf(id)).toEqual([]);
        expect(game?.connections()).toBe(0);
      });
    });

    describe('through the direct fallback (worker not connected)', () => {
      it('replied: reports both commands as sent and journals sent and replied rows without request id or actor (surprise)', async () => {
        const { id, res } = await stopServer({
          game: {
            kind: 'reply',
            replies: { AdminBroadcast: BROADCAST_REPLY, AdminEndMatch: END_MATCH_REPLY },
          },
        });

        expect(res.statusCode).toBe(200);
        expect(graceWaited()).toBe(true);
        expect(game?.commands).toEqual([
          'AdminBroadcast Server is shutting down in 15 seconds',
          'AdminEndMatch',
        ]);
        expect(diagPayload('server.stop.broadcast')).toMatchObject({
          ok: true,
          via: 'direct',
          requestId: undefined,
          raw_response: BROADCAST_REPLY,
        });
        expect(diagPayload('server.stop.end_match')).toMatchObject({
          ok: true,
          via: 'direct',
          raw_response: END_MATCH_REPLY,
        });
        // The stop knows the actor, but the direct journal rows carry neither it nor a request id.
        expect(await journalOf(id, 4)).toEqual([
          {
            source: 'api:direct:server.stop.broadcast',
            verb: 'AdminBroadcast',
            phase: 'replied',
            reason: null,
            replyVerdict: 'unknown',
            requestId: null,
            actorPlayerId: null,
          },
          {
            source: 'api:direct:server.stop.broadcast',
            verb: 'AdminBroadcast',
            phase: 'sent',
            reason: null,
            replyVerdict: null,
            requestId: null,
            actorPlayerId: null,
          },
          {
            source: 'api:direct:server.stop.end-match',
            verb: 'AdminEndMatch',
            phase: 'replied',
            reason: null,
            replyVerdict: 'unknown',
            requestId: null,
            actorPlayerId: null,
          },
          {
            source: 'api:direct:server.stop.end-match',
            verb: 'AdminEndMatch',
            phase: 'sent',
            reason: null,
            replyVerdict: null,
            requestId: null,
            actorPlayerId: null,
          },
        ]);
      });

      it('game-rejected: reports both commands as failed with the game text and skips the grace period', async () => {
        const { id, res } = await stopServer({
          game: {
            kind: 'reply',
            replies: { AdminBroadcast: BROADCAST_REJECTION, AdminEndMatch: END_MATCH_REJECTION },
          },
        });

        expect(res.statusCode).toBe(200);
        expect(graceWaited()).toBe(false);
        expect(diagPayload('server.stop.broadcast')).toMatchObject({
          ok: false,
          via: 'direct',
          raw_response: BROADCAST_REJECTION,
        });
        expect(diagPayload('server.stop.end_match')).toMatchObject({
          ok: false,
          via: 'direct',
          raw_response: END_MATCH_REJECTION,
        });
        const journal = await journalOf(id, 4);
        expect(
          journal.filter((row) => row.phase === 'replied').map((row) => row.replyVerdict),
        ).toEqual(['rejected', 'rejected']);
      });

      it('not sent: an auth failure fails both commands, journals refused rows, and loses the end-match response (surprise)', async () => {
        const { id, res, containerStop } = await stopServer({ game: { kind: 'auth_failed' } });

        expect(res.statusCode).toBe(200);
        expect(containerStop).toHaveBeenCalledWith({ name: `squad-${id}`, timeout_sec: 60 });
        expect(graceWaited()).toBe(false);
        expect(game?.commands).toEqual([]);
        expect(diagPayload('server.stop.broadcast')).toMatchObject({
          ok: false,
          via: 'direct',
          raw_response: 'rcon auth failed',
        });
        // The broadcast branch records the error text, the end-match branch does not.
        expect(diagPayload('server.stop.end_match')).toMatchObject({ ok: false, via: 'direct' });
        expect(diagPayload('server.stop.end_match')?.raw_response).toBeUndefined();
        expect(await journalOf(id, 2)).toEqual([
          {
            source: 'api:direct:server.stop.broadcast',
            verb: 'AdminBroadcast',
            phase: 'refused',
            reason: 'auth_failed',
            replyVerdict: null,
            requestId: null,
            actorPlayerId: null,
          },
          {
            source: 'api:direct:server.stop.end-match',
            verb: 'AdminEndMatch',
            phase: 'refused',
            reason: 'auth_failed',
            replyVerdict: null,
            requestId: null,
            actorPlayerId: null,
          },
        ]);
      });

      it('indeterminate: a socket closed after the write fails both commands and journals sent and socket_closed rows', async () => {
        const { id, res } = await stopServer({ game: { kind: 'close_on_command' } });

        expect(res.statusCode).toBe(200);
        expect(graceWaited()).toBe(false);
        expect(game?.commands).toEqual([
          'AdminBroadcast Server is shutting down in 15 seconds',
          'AdminEndMatch',
        ]);
        expect(diagPayload('server.stop.broadcast')).toMatchObject({
          ok: false,
          via: 'direct',
          raw_response: 'rcon socket closed before the reply',
        });
        const journal = await journalOf(id, 4);
        expect(journal.map((row) => `${row.verb}/${row.phase}`)).toEqual([
          'AdminBroadcast/sent',
          'AdminBroadcast/socket_closed',
          'AdminEndMatch/sent',
          'AdminEndMatch/socket_closed',
        ]);
      });

      it('paused: a pause key without a worker status does not stop the API from dialing the game (surprise)', async () => {
        const { res } = await stopServer({
          game: {
            kind: 'reply',
            replies: { AdminBroadcast: BROADCAST_REPLY, AdminEndMatch: END_MATCH_REPLY },
          },
          pauseKey: true,
        });

        expect(res.statusCode).toBe(200);
        expect(game?.connections()).toBe(2);
        expect(diagPayload('server.stop.broadcast')).toMatchObject({ ok: true, via: 'direct' });
        expect(diagPayload('server.stop.end_match')).toMatchObject({ ok: true, via: 'direct' });
      });
    });
  });

  describe('config write reload (AdminReloadServerConfig)', () => {
    interface ReloadBody {
      reload: Record<string, unknown>;
    }

    async function createRunningServer(cookie: string, slug: string, rconPort: number) {
      const created = await h.app.inject({
        method: 'POST',
        url: '/api/v1/servers',
        headers: { cookie },
        payload: {
          display_name: 'Reload Characterization',
          slug,
          game_port: 7787,
          query_port: 27165,
          beacon_port: 15000,
          rcon_port: 21114,
          max_players: 80,
          tickrate: 50,
          multihome: '0.0.0.0',
        },
      });
      if (created.statusCode !== 201) throw new Error(`server create failed: ${created.body}`);
      const { id } = created.json<{ id: string }>();
      await h.db.update(servers).set({ status: 'running' }).where(eq(servers.id, id));
      await h.db
        .update(serverCredentials)
        .set({ rconHost: '127.0.0.1', rconPort })
        .where(eq(serverCredentials.serverId, id));
      return id;
    }

    /** Writes Admins.cfg of a fresh server whose RCON points at the fake game. */
    async function writeConfig(opts: {
      slug: string;
      game?: GameBehaviour;
      rconPort?: number;
      reply?: FakeRconWorkerReply;
      status?: Record<string, unknown>;
      pauseKey?: boolean;
    }) {
      game = await startFakeGame(opts.game ?? { kind: 'reply', replies: {} });
      const cookie = await loginAsOwner(h);
      const id = await createRunningServer(cookie, opts.slug, opts.rconPort ?? game.port);
      if (opts.reply) {
        const reply = opts.reply;
        worker = await startFakeRconWorker(h.redis, id, () => reply);
      }
      if (opts.status) await setStatus(id, opts.status);
      if (opts.pauseKey) {
        await h.redis.set(
          rconPauseKey(id),
          JSON.stringify({ until: Date.now() + 600_000 }),
          'EX',
          600,
        );
      }
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/servers/${id}/configs/Admins.cfg`,
        headers: { cookie },
        payload: { content: 'Group=Admin:kick' },
      });
      if (opts.pauseKey) await h.redis.del(rconPauseKey(id));
      return { id, res, body: res.json<ReloadBody>() };
    }

    beforeEach(async () => {
      // Every case creates a server on the same ports; retire the previous one.
      await h.db
        .update(servers)
        .set({ status: 'stopped', deletedAt: new Date() })
        .where(isNull(servers.deletedAt));
    });

    describe('through worker-rcon', () => {
      it('replied: reports the reply and request id, and enqueues the command with its journal source and a deadline', async () => {
        const { id, res, body } = await writeConfig({
          slug: 'reload-char-worker-ok',
          reply: { kind: 'ok', response: RELOAD_REPLY },
        });

        expect(res.statusCode).toBe(200);
        expect(body.reload).toEqual({
          applied: true,
          via: 'worker-rcon',
          command: 'AdminReloadServerConfig',
          response: RELOAD_REPLY,
          request_id: worker?.requests[0]?.request_id,
        });
        expect(await streamOf(id)).toEqual([
          {
            command: 'AdminReloadServerConfig',
            args: [],
            source: 'api:config-reload',
            hasDeadline: true,
          },
        ]);
        expect(game?.connections()).toBe(0);
      });

      it('paused: keeps the write, reports rcon_failed with the reason rcon_paused, enqueues nothing and never dials', async () => {
        const until = new Date(Date.now() + 600_000).toISOString();
        const { id, res, body } = await writeConfig({
          slug: 'reload-char-worker-paused',
          status: { state: 'paused', until, by_name: 'Operator' },
        });

        expect(res.statusCode).toBe(200);
        expect(body.reload).toEqual({
          applied: false,
          reason: 'rcon_failed',
          detail: 'rcon_paused',
        });
        expect(await streamOf(id)).toEqual([]);
        expect(game?.connections()).toBe(0);
      });
    });

    describe('through the direct fallback (worker not connected)', () => {
      it('replied: reports applied via "rcon" without a request id and journals sent and replied rows', async () => {
        const { id, res, body } = await writeConfig({
          slug: 'reload-char-direct-ok',
          game: { kind: 'reply', replies: { AdminReloadServerConfig: RELOAD_REPLY } },
        });

        expect(res.statusCode).toBe(200);
        expect(body.reload).toEqual({
          applied: true,
          via: 'rcon',
          command: 'AdminReloadServerConfig',
          response: RELOAD_REPLY,
        });
        expect(game?.commands).toEqual(['AdminReloadServerConfig']);
        expect(await journalOf(id, 2)).toEqual([
          {
            source: 'api:direct:config-reload',
            verb: 'AdminReloadServerConfig',
            phase: 'replied',
            reason: null,
            replyVerdict: 'unknown',
            requestId: null,
            actorPlayerId: null,
          },
          {
            source: 'api:direct:config-reload',
            verb: 'AdminReloadServerConfig',
            phase: 'sent',
            reason: null,
            replyVerdict: null,
            requestId: null,
            actorPlayerId: null,
          },
        ]);
      });

      it('game-rejected: reports rcon_failed with the game text and journals a rejected reply', async () => {
        const { id, res, body } = await writeConfig({
          slug: 'reload-char-direct-rejected',
          game: { kind: 'reply', replies: { AdminReloadServerConfig: RELOAD_REJECTION } },
        });

        expect(res.statusCode).toBe(200);
        expect(body.reload).toEqual({
          applied: false,
          reason: 'rcon_failed',
          detail: RELOAD_REJECTION,
        });
        const journal = await journalOf(id, 2);
        expect(journal.find((row) => row.phase === 'replied')?.replyVerdict).toBe('rejected');
      });

      it('not sent: reports rcon_failed with the socket error and journals a refused connect_failed row', async () => {
        const { id, res, body } = await writeConfig({
          slug: 'reload-char-direct-refused',
          rconPort: await closedPort(),
        });

        expect(res.statusCode).toBe(200);
        expect(body.reload).toMatchObject({ applied: false, reason: 'rcon_failed' });
        expect(body.reload.detail).toMatch(/ECONNREFUSED/);
        expect(await journalOf(id, 1)).toEqual([
          {
            source: 'api:direct:config-reload',
            verb: 'AdminReloadServerConfig',
            phase: 'refused',
            reason: 'connect_failed',
            replyVerdict: null,
            requestId: null,
            actorPlayerId: null,
          },
        ]);
      });

      it('indeterminate: reports rcon_failed when the socket closes after the write and journals socket_closed', async () => {
        const { id, res, body } = await writeConfig({
          slug: 'reload-char-direct-closed',
          game: { kind: 'close_on_command' },
        });

        expect(res.statusCode).toBe(200);
        expect(body.reload).toEqual({
          applied: false,
          reason: 'rcon_failed',
          detail: 'rcon socket closed before the reply',
        });
        const journal = await journalOf(id, 2);
        expect(journal.map((row) => row.phase)).toEqual(['sent', 'socket_closed']);
      });

      it('paused: a pause key without a worker status does not stop the API from dialing the game (surprise)', async () => {
        const { res, body } = await writeConfig({
          slug: 'reload-char-direct-pausekey',
          game: { kind: 'reply', replies: { AdminReloadServerConfig: RELOAD_REPLY } },
          pauseKey: true,
        });

        expect(res.statusCode).toBe(200);
        expect(body.reload).toMatchObject({ applied: true, via: 'rcon', response: RELOAD_REPLY });
        expect(game?.connections()).toBe(1);
      });
    });
  });
});
