import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DiagEvent } from '@squad/diag';
import type { RconPause } from '@squad/shared-types';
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

interface FakeServer {
  server: Server;
  port: number;
  /** Authenticated connections accepted so far. */
  accepted: () => number;
  /** Connections that are open right now. */
  open: () => number;
}

/**
 * A host that allows one RCON connection: a connection that authenticates evicts the one before it,
 * like the single-connection hosts #194 is about.
 */
function makeSingleConnectionServer(): Promise<FakeServer> {
  return new Promise((resolve) => {
    const sockets: Socket[] = [];
    let accepted = 0;
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      sock.on('error', () => undefined);
      sock.on('close', () => {
        const index = sockets.indexOf(sock);
        if (index >= 0) sockets.splice(index, 1);
      });
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type !== SERVERDATA_AUTH) continue;
          for (const previous of sockets.splice(0)) previous.destroy();
          sockets.push(sock);
          accepted += 1;
          sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
          sock.write(encodePacket({ id: packet.id, type: SERVERDATA_AUTH_RESPONSE, body: '' }));
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        port: (server.address() as AddressInfo).port,
        accepted: () => accepted,
        open: () => sockets.length,
      });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function pauseFor(ms: number, overrides: Partial<RconPause> = {}): RconPause {
  const now = Date.now();
  return {
    until: now + ms,
    set_at: now,
    by_player_id: 'player-1',
    by_name: 'Operator',
    reason: null,
    ...overrides,
  };
}

/** The `state` of every `rcon:status:<id>` write, in order. */
function statusStates(redis: ReturnType<typeof makeRedis>, serverId: string): string[] {
  const states: string[] = [];
  for (const [key, value] of redis.set.mock.calls) {
    if (key !== `rcon:status:${serverId}` || typeof value !== 'string') continue;
    states.push((JSON.parse(value) as { state: string }).state);
  }
  return states;
}

function lastStatus(redis: ReturnType<typeof makeRedis>, serverId: string) {
  const writes = redis.set.mock.calls.filter(([key]) => key === `rcon:status:${serverId}`);
  return JSON.parse(writes.at(-1)?.[1] as string) as Record<string, unknown>;
}

function build(redis: ReturnType<typeof makeRedis>, diag?: { emit: ReturnType<typeof vi.fn> }) {
  return new RconSupervisor({
    db: {} as never,
    redis: redis as never,
    log: makeLogger(),
    ...(diag ? { diag: diag as never } : {}),
    initialBackoffMs: 20,
    maxBackoffMs: 40,
    stableConnectionMs: 60_000,
    pollIntervalMs: 60_000,
  });
}

function target(port: number, pause?: RconPause | null, password = 'testpass'): Target {
  return {
    serverId: 'srv-pause',
    host: '127.0.0.1',
    port,
    queryPort: 27165,
    tickrate: 50,
    password,
    ...(pause === undefined ? {} : { pause }),
  };
}

describe('operator pause of worker-rcon (#194)', () => {
  it('never dials a server that starts out paused and publishes paused instead of connecting', async () => {
    const fake = await makeSingleConnectionServer();
    const redis = makeRedis();
    const supervisor = build(redis);

    try {
      await supervisor.reconcile([target(fake.port, pauseFor(60_000))]);
      await vi.waitFor(() => expect(statusStates(redis, 'srv-pause')).toContain('paused'), {
        timeout: 3000,
      });
      await sleep(300);
    } finally {
      await supervisor.stop();
      await closeServer(fake.server);
    }

    expect(fake.accepted()).toBe(0);
    expect(statusStates(redis, 'srv-pause')).not.toContain('connecting');
    expect(statusStates(redis, 'srv-pause')).not.toContain('connected');
  });

  it('publishes who paused it, until when and why', async () => {
    const fake = await makeSingleConnectionServer();
    const redis = makeRedis();
    const supervisor = build(redis);
    const pause = pauseFor(60_000, { reason: 'maintenance' });

    try {
      await supervisor.reconcile([target(fake.port, pause)]);
      await vi.waitFor(() => expect(statusStates(redis, 'srv-pause')).toContain('paused'), {
        timeout: 3000,
      });
    } finally {
      await supervisor.stop();
      await closeServer(fake.server);
    }

    const written = redis.set.mock.calls
      .filter(([key]) => key === 'rcon:status:srv-pause')
      .map(([, value]) => JSON.parse(value as string) as Record<string, unknown>)
      .find((status) => status.state === 'paused');
    expect(written).toMatchObject({
      state: 'paused',
      until: new Date(pause.until).toISOString(),
      by_name: 'Operator',
      reason: 'maintenance',
    });
  });

  it('lets a second client hold a single-connection host without being displaced in turn', async () => {
    const fake = await makeSingleConnectionServer();
    const redis = makeRedis();
    const supervisor = build(redis);

    try {
      await supervisor.reconcile([target(fake.port)]);
      await vi.waitFor(() => expect(fake.open()).toBe(1), { timeout: 3000 });
      const workerAccepted = fake.accepted();

      await supervisor.reconcile([target(fake.port, pauseFor(60_000))]);
      await vi.waitFor(() => expect(fake.open()).toBe(0), { timeout: 3000 });
      await sleep(400);

      expect(fake.accepted()).toBe(workerAccepted);
      expect(fake.open()).toBe(0);
      expect(lastStatus(redis, 'srv-pause').state).toBe('paused');
    } finally {
      await supervisor.stop();
      await closeServer(fake.server);
    }
  }, 10_000);

  it('applies a pause announced for one server at once, and refuses a server it does not manage', async () => {
    const fake = await makeSingleConnectionServer();
    const redis = makeRedis();
    const supervisor = build(redis);

    try {
      await supervisor.reconcile([target(fake.port)]);
      await vi.waitFor(() => expect(fake.open()).toBe(1), { timeout: 3000 });

      expect(supervisor.setPause('srv-pause', pauseFor(60_000))).toBe(true);
      expect(supervisor.setPause('unknown-server', pauseFor(60_000))).toBe(false);
      await vi.waitFor(() => expect(lastStatus(redis, 'srv-pause').state).toBe('paused'), {
        timeout: 3000,
      });
      expect(fake.open()).toBe(0);

      supervisor.setPause('srv-pause', null);
      await vi.waitFor(() => expect(fake.open()).toBe(1), { timeout: 3000 });
    } finally {
      await supervisor.stop();
      await closeServer(fake.server);
    }
  }, 10_000);

  it('dials again once the pause is lifted, from the initial backoff', async () => {
    const fake = await makeSingleConnectionServer();
    const redis = makeRedis();
    const supervisor = build(redis);

    try {
      await supervisor.reconcile([target(fake.port, pauseFor(60_000))]);
      await vi.waitFor(() => expect(statusStates(redis, 'srv-pause')).toContain('paused'), {
        timeout: 3000,
      });
      expect(fake.accepted()).toBe(0);

      await supervisor.reconcile([target(fake.port, null)]);
      await vi.waitFor(() => expect(fake.accepted()).toBe(1), { timeout: 3000 });
      await vi.waitFor(() => expect(lastStatus(redis, 'srv-pause').state).toBe('connected'), {
        timeout: 3000,
      });
    } finally {
      await supervisor.stop();
      await closeServer(fake.server);
    }
  }, 10_000);

  it('resumes by itself when the deadline passes, with no reconcile pass', async () => {
    const fake = await makeSingleConnectionServer();
    const redis = makeRedis();
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const supervisor = build(redis, diag);

    try {
      await supervisor.reconcile([target(fake.port, pauseFor(500))]);
      await sleep(200);
      expect(fake.accepted()).toBe(0);

      await vi.waitFor(() => expect(fake.accepted()).toBe(1), { timeout: 3000 });
    } finally {
      await supervisor.stop();
      await closeServer(fake.server);
    }

    const kinds = diag.emit.mock.calls.map((call) => (call[0] as DiagEvent).kind);
    expect(kinds).toContain('rcon.paused');
    expect(kinds).toContain('rcon.resumed');
  }, 10_000);

  it('keeps a replacement supervisor paused when the credentials change during a pause', async () => {
    const fake = await makeSingleConnectionServer();
    const redis = makeRedis();
    const supervisor = build(redis);
    const pause = pauseFor(60_000);

    try {
      await supervisor.reconcile([target(fake.port, pause)]);
      await vi.waitFor(() => expect(statusStates(redis, 'srv-pause')).toContain('paused'), {
        timeout: 3000,
      });

      await supervisor.reconcile([target(fake.port, pause, 'rotated-secret')]);
      await sleep(300);

      expect(fake.accepted()).toBe(0);
      expect(statusStates(redis, 'srv-pause')).not.toContain('connecting');
    } finally {
      await supervisor.stop();
      await closeServer(fake.server);
    }
  }, 10_000);

  it('does not redial the old supervisor when the same pause is handed over again', async () => {
    const fake = await makeSingleConnectionServer();
    const redis = makeRedis();
    const supervisor = build(redis);
    const pause = pauseFor(60_000);

    try {
      await supervisor.reconcile([target(fake.port, pause)]);
      await vi.waitFor(() => expect(statusStates(redis, 'srv-pause')).toContain('paused'), {
        timeout: 3000,
      });
      const writes = redis.set.mock.calls.length;

      await supervisor.reconcile([target(fake.port, { ...pause })]);
      await sleep(100);

      expect(redis.set.mock.calls.length).toBe(writes);
    } finally {
      await supervisor.stop();
      await closeServer(fake.server);
    }
  }, 10_000);
});
