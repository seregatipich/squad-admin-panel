import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DiagEvent } from '@squad/diag';
import { describe, expect, it, vi } from 'vitest';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_RESPONSE_VALUE,
} from '../../src/rcon/protocol.js';
import { RconSupervisor, type Target } from '../../src/rcon/supervisor.js';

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

function makeRedis() {
  return {
    set: vi.fn().mockResolvedValue('OK'),
    publish: vi.fn().mockResolvedValue(0),
    xadd: vi.fn().mockResolvedValue('0-0'),
    xgroup: vi.fn().mockResolvedValue('OK'),
    xreadgroup: vi.fn().mockResolvedValue(null),
    xautoclaim: vi.fn().mockResolvedValue(['0-0', [], []]),
    get: vi.fn().mockResolvedValue(null),
    xack: vi.fn().mockResolvedValue(1),
  };
}

/** Accepts auth, then drops the connection after `lifetimeMs`, like a server that kicks a session it cannot serve. */
function makeAuthThenDropServer(lifetimeMs: number): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      sock.on('error', () => undefined);
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type !== SERVERDATA_AUTH) continue;
          sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
          sock.write(encodePacket({ id: packet.id, type: SERVERDATA_AUTH_RESPONSE, body: '' }));
          setTimeout(() => sock.destroy(), lifetimeMs);
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

/** What a {@link makeScriptedServer} connection does: die `young` after auth, refuse auth, or stay up. */
type ConnectionScript = 'young' | 'reject' | 'stay';

/** Plays one script entry per connection, repeating the last entry once the list is used up. */
function makeScriptedServer(
  script: ConnectionScript[],
): Promise<{ server: Server; port: number; kickAll: () => void; connections: () => number }> {
  return new Promise((resolve) => {
    const sockets = new Set<Socket>();
    let accepted = 0;
    const server = createServer((sock: Socket) => {
      const behaviour = script[Math.min(accepted, script.length - 1)];
      accepted += 1;
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
      const stream = new RconPacketStream();
      sock.on('error', () => undefined);
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type !== SERVERDATA_AUTH) continue;
          if (behaviour === 'reject') {
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
            sock.write(encodePacket({ id: -1, type: SERVERDATA_AUTH_RESPONSE, body: '' }));
            continue;
          }
          sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
          sock.write(encodePacket({ id: packet.id, type: SERVERDATA_AUTH_RESPONSE, body: '' }));
          if (behaviour === 'young') setTimeout(() => sock.destroy(), 10);
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: (server.address() as AddressInfo).port,
        kickAll: () => {
          for (const sock of sockets) sock.destroy();
        },
        connections: () => accepted,
      });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

/** Backoffs the supervisor announced between reconnects, read from the `connecting` status writes. */
function announcedBackoffs(redis: ReturnType<typeof makeRedis>, serverId: string): number[] {
  const backoffs: number[] = [];
  for (const [key, value] of redis.set.mock.calls) {
    if (key !== `rcon:status:${serverId}` || typeof value !== 'string') continue;
    const status = JSON.parse(value) as { reason?: string; backoffMs?: number };
    if (status.reason === 'reconnect-backoff' && typeof status.backoffMs === 'number') {
      backoffs.push(status.backoffMs);
    }
  }
  return backoffs;
}

const baseTarget: Target = {
  serverId: 'srv-backoff',
  host: '127.0.0.1',
  port: 0,
  queryPort: 27165,
  tickrate: 50,
  password: 'testpass',
};

describe('reconnect backoff after a session that authenticated and then dropped', () => {
  // Regression: the backoff was reset right after auth succeeded, so a server
  // that accepted auth and dropped the session was redialled at the initial
  // delay forever, with an rcon.connected / rcon.disconnected pair each cycle.
  it('keeps doubling the backoff while sessions die young', async () => {
    const { server, port } = await makeAuthThenDropServer(10);
    const redis = makeRedis();
    const supervisor = new RconSupervisor({
      db: {} as never,
      redis: redis as never,
      log: makeLogger(),
      initialBackoffMs: 30,
      maxBackoffMs: 200,
      stableConnectionMs: 60_000,
      pollIntervalMs: 60_000,
    });

    try {
      await supervisor.reconcile([{ ...baseTarget, port }]);
      await vi.waitFor(
        () =>
          expect(announcedBackoffs(redis, baseTarget.serverId).length).toBeGreaterThanOrEqual(4),
        { timeout: 5000 },
      );
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }

    expect(announcedBackoffs(redis, baseTarget.serverId).slice(0, 4)).toEqual([30, 60, 120, 200]);
  }, 10_000);

  it('starts over from the initial backoff once a session stayed up long enough', async () => {
    const { server, port } = await makeAuthThenDropServer(150);
    const redis = makeRedis();
    const supervisor = new RconSupervisor({
      db: {} as never,
      redis: redis as never,
      log: makeLogger(),
      initialBackoffMs: 30,
      maxBackoffMs: 200,
      stableConnectionMs: 100,
      pollIntervalMs: 60_000,
    });

    try {
      await supervisor.reconcile([{ ...baseTarget, port }]);
      await vi.waitFor(
        () =>
          expect(announcedBackoffs(redis, baseTarget.serverId).length).toBeGreaterThanOrEqual(3),
        { timeout: 5000 },
      );
      await sleep(10);
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }

    expect(announcedBackoffs(redis, baseTarget.serverId).slice(0, 3)).toEqual([30, 30, 30]);
  }, 10_000);
});

describe('displaced server: another client keeps kicking the connection (#173)', () => {
  function diagKinds(diag: { emit: ReturnType<typeof vi.fn> }): string[] {
    return diag.emit.mock.calls.map((call) => (call[0] as DiagEvent).kind);
  }

  it('raises one rcon.displaced after three young connections and stops the per-cycle reconnect diag', async () => {
    const { server, port } = await makeAuthThenDropServer(10);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const supervisor = new RconSupervisor({
      db: {} as never,
      redis: makeRedis() as never,
      log: makeLogger(),
      diag,
      initialBackoffMs: 20,
      maxBackoffMs: 40,
      stableConnectionMs: 60_000,
      pollIntervalMs: 60_000,
    });

    try {
      await supervisor.reconcile([{ ...baseTarget, port }]);
      await vi.waitFor(
        () =>
          expect(
            diagKinds(diag).filter((k) => k === 'rcon.connected').length,
          ).toBeGreaterThanOrEqual(8),
        { timeout: 5000 },
      );
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }

    const kinds = diagKinds(diag);
    expect(kinds.filter((k) => k === 'rcon.displaced')).toHaveLength(1);
    // Only the first two cycles announced a reconnect; from the third young connection on it is silent.
    expect(kinds.filter((k) => k === 'rcon.reconnect_attempt')).toHaveLength(2);
    const [displaced] = diag.emit.mock.calls
      .map((call) => call[0] as DiagEvent)
      .filter((e) => e.kind === 'rcon.displaced');
    expect(displaced).toMatchObject({
      component: 'worker-rcon',
      severity: 'warn',
      serverId: baseTarget.serverId,
      payload: { youngConnections: 3, stableConnectionMs: 60_000 },
    });
    // The redial itself never stops: that is what keeps the panel's monitoring alive.
    expect(kinds.filter((k) => k === 'rcon.connected').length).toBeGreaterThanOrEqual(8);
  }, 10_000);

  it('does not raise rcon.displaced while connections stay up long enough', async () => {
    const { server, port } = await makeAuthThenDropServer(150);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const supervisor = new RconSupervisor({
      db: {} as never,
      redis: makeRedis() as never,
      log: makeLogger(),
      diag,
      initialBackoffMs: 20,
      maxBackoffMs: 40,
      stableConnectionMs: 100,
      pollIntervalMs: 60_000,
    });

    try {
      await supervisor.reconcile([{ ...baseTarget, port }]);
      await vi.waitFor(
        () =>
          expect(
            diagKinds(diag).filter((k) => k === 'rcon.connected').length,
          ).toBeGreaterThanOrEqual(5),
        { timeout: 5000 },
      );
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }

    expect(diagKinds(diag)).not.toContain('rcon.displaced');
  }, 10_000);

  function newSupervisor(diag: { emit: ReturnType<typeof vi.fn> }, log = makeLogger()) {
    return new RconSupervisor({
      db: {} as never,
      redis: makeRedis() as never,
      log,
      diag: diag as never,
      initialBackoffMs: 20,
      maxBackoffMs: 40,
      stableConnectionMs: 100,
      pollIntervalMs: 60_000,
    });
  }

  function disconnectWarnings(log: ReturnType<typeof makeLogger>): number {
    return (log as unknown as { warn: ReturnType<typeof vi.fn> }).warn.mock.calls.filter(
      (call) => call[1] === 'rcon client disconnected',
    ).length;
  }

  // Regression (#173 review): the episode used to end only when a stable connection died, so a
  // connection that stayed up after the episode kept it going and its first real disconnect was
  // logged at debug.
  it('ends the displaced episode once a connection has stayed up, not when it later dies', async () => {
    const { server, port, kickAll } = await makeScriptedServer(['young', 'young', 'young', 'stay']);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const log = makeLogger();
    const supervisor = newSupervisor(diag, log);

    try {
      await supervisor.reconcile([{ ...baseTarget, port }]);
      await vi.waitFor(() => expect(diagKinds(diag)).toContain('rcon.displaced'), {
        timeout: 5000,
      });
      await vi.waitFor(
        () => expect(diagKinds(diag).filter((k) => k === 'rcon.connected')).toHaveLength(4),
        { timeout: 5000 },
      );
      // The fourth connection outlives stableConnectionMs (100 ms) and is still up.
      await sleep(300);
      const warningsBeforeKick = disconnectWarnings(log);
      kickAll();
      await vi.waitFor(() => expect(disconnectWarnings(log)).toBe(warningsBeforeKick + 1), {
        timeout: 5000,
      });
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }
  }, 15_000);

  // Regression (#173 review): a failed dial did not reset the count, so three young connections
  // split by a refused dial still counted as "in a row".
  it('does not count young connections across a dial that failed in between', async () => {
    const { server, port, connections } = await makeScriptedServer([
      'young',
      'young',
      'reject',
      'young',
      'young',
      'stay',
    ]);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const supervisor = newSupervisor(diag);

    try {
      await supervisor.reconcile([{ ...baseTarget, port }]);
      await vi.waitFor(() => expect(connections()).toBeGreaterThanOrEqual(6), { timeout: 5000 });
      await vi.waitFor(
        () => expect(diagKinds(diag).filter((k) => k === 'rcon.connected')).toHaveLength(5),
        { timeout: 5000 },
      );
      await sleep(200);
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }

    expect(diagKinds(diag)).toContain('rcon.auth_failed');
    expect(diagKinds(diag)).not.toContain('rcon.displaced');
  }, 15_000);

  it('raises rcon.displaced again when three young connections follow a failed dial', async () => {
    const { server, port } = await makeScriptedServer([
      'young',
      'young',
      'reject',
      'young',
      'young',
      'young',
      'stay',
    ]);
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const supervisor = newSupervisor(diag);

    try {
      await supervisor.reconcile([{ ...baseTarget, port }]);
      await vi.waitFor(() => expect(diagKinds(diag)).toContain('rcon.displaced'), {
        timeout: 5000,
      });
    } finally {
      await supervisor.stop();
      await closeServer(server);
    }

    expect(diagKinds(diag).filter((k) => k === 'rcon.displaced')).toHaveLength(1);
  }, 15_000);
});
