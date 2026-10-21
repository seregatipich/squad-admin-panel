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
});
