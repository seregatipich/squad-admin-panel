import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import type { RconJournalEvent } from '@squad/shared-types';
import type Redis from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import { rconSendOnce } from '../src/lib/rcon-send.js';
import { sendRconCommandViaWorker } from '../src/lib/rcon-worker-command.js';

/**
 * The API's two ways to send an RCON command and what each leaves for the command journal (#185):
 * the queue path names its source on the stream entry, the direct connection (`rconSendOnce`,
 * which bypasses worker-rcon) reports its own events.
 */

const AUTH = 3;
const AUTH_RESPONSE = 2;
const EXEC = 2;
const RESPONSE = 0;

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

function* decode(buffer: Buffer): Generator<{ id: number; type: number; body: string }> {
  let rest = buffer;
  while (rest.byteLength >= 4) {
    const size = rest.readInt32LE(0);
    if (rest.byteLength - 4 < size) return;
    yield {
      id: rest.readInt32LE(4),
      type: rest.readInt32LE(8),
      body: rest.subarray(12, 4 + size - 2).toString('utf-8'),
    };
    rest = rest.subarray(4 + size);
  }
}

type Mode = 'reply' | 'reject-auth' | 'drop-after-command';

function startGame(mode: Mode): Promise<{ server: Server; port: number; received: string[] }> {
  return new Promise((resolve) => {
    const received: string[] = [];
    const server = createServer((sock: Socket) => {
      sock.on('error', () => undefined);
      sock.on('data', (chunk: Buffer) => {
        for (const p of decode(chunk)) {
          if (p.type === AUTH) {
            sock.write(packet(p.id, RESPONSE, ''));
            sock.write(packet(mode === 'reject-auth' ? -1 : p.id, AUTH_RESPONSE, ''));
          } else if (p.type === EXEC && p.body !== '') {
            received.push(p.body);
            if (mode === 'drop-after-command') {
              sock.destroy();
              return;
            }
            sock.write(packet(p.id, RESPONSE, `ack ${p.body}`));
          } else if (p.type === EXEC) {
            sock.write(packet(p.id, RESPONSE, ''));
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port, received });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function collector() {
  const events: RconJournalEvent[] = [];
  return {
    events,
    journal: async (event: RconJournalEvent) => {
      events.push(event);
    },
  };
}

describe('rconSendOnce journal', () => {
  it('records a sent event before the command is written, then the reply', async () => {
    const game = await startGame('reply');
    let receivedAtSent = -1;
    const events: RconJournalEvent[] = [];

    try {
      const reply = await rconSendOnce({
        host: '127.0.0.1',
        port: game.port,
        password: 'pw',
        command: 'AdminEndMatch',
        source: 'api:direct:server.stop.end-match',
        journal: async (event) => {
          events.push(event);
          if (event.phase === 'sent') {
            await new Promise((resolve) => setTimeout(resolve, 40));
            receivedAtSent = game.received.length;
          }
        },
      });
      expect(reply).toBe('ack AdminEndMatch');
    } finally {
      await closeServer(game.server);
    }

    expect(receivedAtSent).toBe(0);
    expect(game.received).toEqual(['AdminEndMatch']);
    expect(events.map((e) => e.phase)).toEqual(['sent', 'replied']);
    expect(events[1]).toMatchObject({
      source: 'api:direct:server.stop.end-match',
      reply: 'ack AdminEndMatch',
      command: 'AdminEndMatch',
    });
  });

  it('leaves sent and socket_closed when the connection dies after the command', async () => {
    const game = await startGame('drop-after-command');
    const { events, journal } = collector();

    try {
      // The socket closes after auth, so the helper settles with the empty reply it has.
      await rconSendOnce({
        host: '127.0.0.1',
        port: game.port,
        password: 'pw',
        command: 'AdminKick 1 x',
        journal,
      }).catch(() => undefined);
      await vi.waitFor(() => expect(events.length).toBeGreaterThanOrEqual(2));
    } finally {
      await closeServer(game.server);
    }

    expect(events.map((e) => e.phase)).toEqual(['sent', 'socket_closed']);
    expect(game.received).toEqual(['AdminKick 1 x']);
  });

  it('records one refused event and no sent one when auth fails or nothing listens', async () => {
    const game = await startGame('reject-auth');
    const rejected = collector();
    try {
      await expect(
        rconSendOnce({
          host: '127.0.0.1',
          port: game.port,
          password: 'wrong',
          command: 'AdminEndMatch',
          journal: rejected.journal,
        }),
      ).rejects.toThrow('rcon auth failed');
    } finally {
      await closeServer(game.server);
    }
    const refused = collector();
    await expect(
      rconSendOnce({
        host: '127.0.0.1',
        port: game.port,
        password: 'pw',
        command: 'AdminEndMatch',
        connectTimeoutMs: 300,
        journal: refused.journal,
      }),
    ).rejects.toThrow();

    expect(rejected.events.map((e) => [e.phase, e.reason])).toEqual([['refused', 'auth_failed']]);
    expect(refused.events.map((e) => [e.phase, e.reason])).toEqual([['refused', 'connect_failed']]);
  });

  it('still sends when the journal is slow or throws, and without one behaves as before', async () => {
    const game = await startGame('reply');
    try {
      await expect(
        rconSendOnce({
          host: '127.0.0.1',
          port: game.port,
          password: 'pw',
          command: 'A',
          journal: () => new Promise<void>(() => undefined),
        }),
      ).resolves.toBe('ack A');
      await expect(
        rconSendOnce({
          host: '127.0.0.1',
          port: game.port,
          password: 'pw',
          command: 'B',
          journal: async () => {
            throw new Error('db down');
          },
        }),
      ).resolves.toBe('ack B');
      await expect(
        rconSendOnce({ host: '127.0.0.1', port: game.port, password: 'pw', command: 'C' }),
      ).resolves.toBe('ack C');
    } finally {
      await closeServer(game.server);
    }
  });
});

describe('sendRconCommandViaWorker source', () => {
  function redisFor(): Redis & { xadd: ReturnType<typeof vi.fn> } {
    return {
      get: vi.fn(async (key: string) =>
        key === 'rcon:status:srv-1' ? JSON.stringify({ state: 'connected' }) : null,
      ),
      xadd: vi.fn().mockResolvedValue('1700-0'),
      del: vi.fn().mockResolvedValue(1),
    } as unknown as Redis & { xadd: ReturnType<typeof vi.fn> };
  }

  function sourceOf(redis: { xadd: ReturnType<typeof vi.fn> }): string | undefined {
    const args = redis.xadd.mock.calls[0] as string[];
    return args[args.indexOf('source') + 1];
  }

  it('writes the named source next to the request, outside the strict request JSON', async () => {
    const redis = redisFor();

    await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminEndMatch',
      source: 'api:server.map.end-match',
      timeoutMs: 1,
      pollIntervalMs: 0,
    });

    expect(sourceOf(redis)).toBe('api:server.map.end-match');
    const args = redis.xadd.mock.calls[0] as string[];
    expect(JSON.parse(args[args.indexOf('request') + 1] as string)).not.toHaveProperty('source');
  });

  it('names a caller without a source api', async () => {
    const redis = redisFor();

    await sendRconCommandViaWorker(redis, {
      serverId: 'srv-1',
      command: 'AdminEndMatch',
      timeoutMs: 1,
      pollIntervalMs: 0,
    });

    expect(sourceOf(redis)).toBe('api');
  });
});
