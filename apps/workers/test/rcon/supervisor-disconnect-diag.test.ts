import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import type { DiagEvent } from '@squad/diag';
import { describe, expect, it, vi } from 'vitest';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from '../../src/rcon/protocol.js';
import { RconSupervisor } from '../../src/rcon/supervisor.js';

/**
 * The `rcon.disconnected` diagnostic names the socket that died and the commands that were on it
 * (#185): a connection the game drops mid-command is attributable from the diagnostic row alone.
 */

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

/** Authenticates every client, then drops the connection as soon as it receives a command. */
function startDroppingGame(): Promise<{ server: Server; port: number; received: string[] }> {
  return new Promise((resolve) => {
    const received: string[] = [];
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      sock.on('error', () => undefined);
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type === SERVERDATA_AUTH) {
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_AUTH_RESPONSE, body: '' }));
          } else if (packet.type === SERVERDATA_EXECCOMMAND && packet.body !== '') {
            received.push(packet.body);
            sock.destroy();
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port, received });
    });
  });
}

describe('rcon.disconnected diagnostic (#185)', () => {
  it('carries the id of the dropped socket and the commands that were on it', async () => {
    const game = await startDroppingGame();
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const supervisor = new RconSupervisor({
      db: {} as never,
      redis: makeRedis() as never,
      log: makeLogger(),
      diag: diag as never,
      journal: { sinkFor: () => vi.fn().mockResolvedValue(undefined) } as never,
      initialBackoffMs: 60_000,
      maxBackoffMs: 60_000,
      pollIntervalMs: 60_000,
    });

    try {
      await supervisor.reconcile([
        {
          serverId: 'srv-disconnect-diag',
          host: '127.0.0.1',
          port: game.port,
          queryPort: 27165,
          password: 'testpass',
        },
      ]);
      await vi.waitFor(
        () => {
          const disconnected = diag.emit.mock.calls
            .map((call) => call[0] as DiagEvent)
            .find((event) => event.kind === 'rcon.disconnected');
          expect(disconnected).toBeDefined();
        },
        { timeout: 5_000 },
      );
    } finally {
      await supervisor.stop();
      await new Promise<void>((resolve) => game.server.close(() => resolve()));
    }

    const disconnected = diag.emit.mock.calls
      .map((call) => call[0] as DiagEvent)
      .find((event) => event.kind === 'rcon.disconnected');
    expect(game.received).toContain('ListPlayers');
    expect(disconnected?.payload).toMatchObject({
      connection_id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-/),
      last_commands: [
        expect.objectContaining({
          verb: 'ListPlayers',
          source: 'poll',
          phase: 'socket_closed',
        }),
      ],
    });
  }, 15_000);

  it('names no socket when the dial itself failed', async () => {
    const diag = { emit: vi.fn().mockResolvedValue(undefined) };
    const supervisor = new RconSupervisor({
      db: {} as never,
      redis: makeRedis() as never,
      log: makeLogger(),
      diag: diag as never,
      initialBackoffMs: 60_000,
      maxBackoffMs: 60_000,
      pollIntervalMs: 60_000,
    });

    try {
      await supervisor.reconcile([
        {
          serverId: 'srv-disconnect-nodial',
          host: '127.0.0.1',
          port: 1,
          queryPort: 27165,
          password: 'testpass',
        },
      ]);
      await vi.waitFor(
        () =>
          expect(
            diag.emit.mock.calls.some(
              (call) => (call[0] as DiagEvent).kind === 'rcon.disconnected',
            ),
          ).toBe(true),
        { timeout: 5_000 },
      );
    } finally {
      await supervisor.stop();
    }

    const disconnected = diag.emit.mock.calls
      .map((call) => call[0] as DiagEvent)
      .find((event) => event.kind === 'rcon.disconnected');
    expect(disconnected?.payload).toMatchObject({ last_commands: [] });
  }, 15_000);
});
