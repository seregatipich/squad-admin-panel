import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from '../src/protocol.js';
import { RconSupervisor, type Target } from '../src/supervisor.js';

/**
 * What worker-rcon's heartbeat gate reads from the supervisor: whether the
 * polling loops of the servers with a live connection are making progress.
 * `silent` game servers authenticate and then never answer a command, which
 * leaves the first roster refresh awaiting its reply — a stuck loop.
 */

const STALE_AFTER_MS = 60_000;

function makeGameServer(options: { silent: boolean }): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      const reply = (id: number, body: string, type = SERVERDATA_RESPONSE_VALUE) => {
        if (!sock.destroyed) sock.write(encodePacket({ id, type, body }));
      };
      sock.on('error', () => undefined);
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type === SERVERDATA_AUTH) {
            reply(packet.id, '');
            reply(packet.id, '', SERVERDATA_AUTH_RESPONSE);
            continue;
          }
          if (packet.type !== SERVERDATA_EXECCOMMAND) continue;
          if (options.silent && packet.body !== '') continue;
          reply(packet.id, packet.body === 'ListPlayers' ? '----- Active Players -----' : '');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

function makeRedis() {
  return {
    set: vi.fn().mockResolvedValue('OK'),
    eval: vi.fn().mockResolvedValue(1),
    publish: vi.fn().mockResolvedValue(0),
    xadd: vi.fn().mockResolvedValue('0-0'),
    get: vi.fn().mockResolvedValue(null),
  };
}

function makeLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as never;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await sleep(10);
  }
}

/** Starts a supervisor over the given servers; `null` stands for a port nobody listens on. */
async function start(servers: Array<{ id: string; silent: boolean } | null>) {
  const redis = makeRedis();
  const supervisor = new RconSupervisor({
    db: {} as never,
    redis: redis as never,
    log: makeLogger(),
    pollIntervalMs: 600_000,
    rosterIntervalMs: 600_000,
    infoIntervalMs: 600_000,
    hintDebounceMs: 5,
    hintFollowUpMs: 600_000,
    initialBackoffMs: 600_000,
  });
  const targets: Target[] = [];
  for (const [index, spec] of servers.entries()) {
    if (spec === null) {
      targets.push({
        serverId: `down-${index}`,
        host: '127.0.0.1',
        port: 1,
        queryPort: 2,
        password: 'pw',
      });
      continue;
    }
    const { server, port } = await makeGameServer({ silent: spec.silent });
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    targets.push({
      serverId: spec.id,
      host: '127.0.0.1',
      port,
      queryPort: port + 1000,
      password: 'pw',
    });
  }
  cleanups.push(() => supervisor.stop());
  await supervisor.reconcile(targets);
  return { supervisor, redis };
}

function connected(redis: ReturnType<typeof makeRedis>, serverId: string): boolean {
  return redis.set.mock.calls.some(
    ([key, value]) =>
      key === `rcon:status:${serverId}` && JSON.parse(String(value)).state === 'connected',
  );
}

/** Roster cache writes: full SETs plus in-place refreshes of an unchanged roster. */
function rosterWrites(redis: ReturnType<typeof makeRedis>, serverId: string): number {
  const key = `rcon:roster:${serverId}`;
  return (
    redis.set.mock.calls.filter(([setKey]) => setKey === key).length +
    redis.eval.mock.calls.filter((call) => call[2] === key).length
  );
}

describe('RconSupervisor.isPolling', () => {
  it('is healthy with no targets', async () => {
    const { supervisor } = await start([]);
    expect(supervisor.isPolling(STALE_AFTER_MS)).toBe(true);
    expect(supervisor.stalledServers(STALE_AFTER_MS)).toBe(0);
  });

  it('is healthy while a connected server answers, however quiet the game server is', async () => {
    const { supervisor, redis } = await start([{ id: 'srv-ok', silent: false }]);
    await waitFor(() => rosterWrites(redis, 'srv-ok') > 0);

    expect(supervisor.isPolling(STALE_AFTER_MS)).toBe(true);
    expect(supervisor.stalledServers(STALE_AFTER_MS)).toBe(0);
  });

  it('is healthy when the only server is down: an unreachable game server is not a stalled worker', async () => {
    const { supervisor } = await start([null]);
    await sleep(100);
    const muchLater = Date.now() + 24 * 60 * 60 * 1000;

    expect(supervisor.isPolling(STALE_AFTER_MS, muchLater)).toBe(true);
    expect(supervisor.stalledServers(STALE_AFTER_MS, muchLater)).toBe(0);
  });

  it('is stalled when every connected server has a stuck loop', async () => {
    const { supervisor, redis } = await start([{ id: 'srv-stuck', silent: true }]);
    await waitFor(() => connected(redis, 'srv-stuck'));
    const later = Date.now() + 2 * STALE_AFTER_MS;

    expect(supervisor.isPolling(STALE_AFTER_MS, later)).toBe(false);
    expect(supervisor.stalledServers(STALE_AFTER_MS, later)).toBe(1);
  });

  it('stays healthy while one connected server keeps progressing, and counts the stuck one', async () => {
    const { supervisor, redis } = await start([
      { id: 'srv-stuck', silent: true },
      { id: 'srv-ok', silent: false },
      null,
    ]);
    await waitFor(() => connected(redis, 'srv-stuck') && rosterWrites(redis, 'srv-ok') > 0);

    // Two minutes on, the healthy server refreshes again while the stuck one is still waiting.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 2 * STALE_AFTER_MS);
      const before = rosterWrites(redis, 'srv-ok');
      supervisor.hint('srv-ok', ['roster']);
      await waitFor(() => rosterWrites(redis, 'srv-ok') > before);

      expect(supervisor.stalledServers(STALE_AFTER_MS)).toBe(1);
      expect(supervisor.isPolling(STALE_AFTER_MS)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
