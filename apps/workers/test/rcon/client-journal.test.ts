import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import type { RconJournalEvent } from '@squad/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { RconClient } from '../../src/rcon/client.js';
import {
  encodePacket,
  RconPacketStream,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE,
} from '../../src/rcon/protocol.js';

/**
 * The RCON command journal at the socket (#185): the property under test is a socket-level one,
 * so it runs against a real TCP server. The fake server counts what it received, which is the
 * oracle for "exactly one `sent` event per command that reached the wire".
 */

type Behaviour = 'reply' | 'silent' | 'drop';

interface FakeServer {
  server: Server;
  port: number;
  /** Commands (not probes) the server received. */
  received: string[];
}

function makeServer(
  behaviour: Behaviour,
  replyFor: (command: string) => string = () => 'ok',
): Promise<FakeServer> {
  return new Promise((resolve) => {
    const received: string[] = [];
    const server = createServer((sock: Socket) => {
      const stream = new RconPacketStream();
      sock.on('error', () => undefined);
      let commandId: number | null = null;
      sock.on('data', (chunk) => {
        for (const packet of stream.push(chunk as Buffer)) {
          if (packet.type === SERVERDATA_AUTH) {
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_AUTH_RESPONSE, body: '' }));
            continue;
          }
          if (packet.type !== SERVERDATA_EXECCOMMAND) continue;
          if (packet.body !== '') {
            received.push(packet.body);
            commandId = packet.id;
            if (behaviour === 'drop') sock.destroy();
            if (behaviour === 'reply') {
              sock.write(
                encodePacket({
                  id: packet.id,
                  type: SERVERDATA_RESPONSE_VALUE,
                  body: replyFor(packet.body),
                }),
              );
            }
          } else if (behaviour === 'reply' && commandId !== null) {
            sock.write(encodePacket({ id: packet.id, type: SERVERDATA_RESPONSE_VALUE, body: '' }));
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
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

function makeClient(
  port: number,
  journal: (event: RconJournalEvent) => Promise<void>,
  overrides: Record<string, unknown> = {},
) {
  return new RconClient({
    host: '127.0.0.1',
    port,
    password: 'testpass',
    log: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: vi.fn().mockReturnThis(),
    } as never,
    connectTimeoutMs: 500,
    commandTimeoutMs: 300,
    journal,
    ...overrides,
  });
}

function collector() {
  const events: RconJournalEvent[] = [];
  const journal = vi.fn(async (event: RconJournalEvent) => {
    events.push(event);
  });
  return { events, journal };
}

const META = { requestId: 'req-1', source: 'api:server.broadcast', actorPlayerId: 'player-1' };

describe('RconClient command journal', () => {
  it('records one sent and one replied event per command, with who sent it and the reply', async () => {
    const fake = await makeServer('reply', () => 'Broadcast sent');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      await client.connect();
      await expect(client.exec('AdminBroadcast hello', META)).resolves.toBe('Broadcast sent');
      await vi.waitFor(() => expect(events.map((e) => e.phase)).toEqual(['sent', 'replied']));
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    expect(fake.received).toEqual(['AdminBroadcast hello']);
    expect(events[0]).toMatchObject({ command: 'AdminBroadcast hello', ...META });
    expect(events[1]).toMatchObject({ reply: 'Broadcast sent', ...META });
    expect(events[1]?.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('writes the sent event before the command reaches the socket', async () => {
    const fake = await makeServer('reply');
    let receivedWhenSentRecorded = -1;
    const events: RconJournalEvent[] = [];
    const client = makeClient(fake.port, async (event) => {
      events.push(event);
      if (event.phase === 'sent') {
        await sleep(40);
        receivedWhenSentRecorded = fake.received.length;
      }
    });

    try {
      await client.connect();
      await client.exec('AdminEndMatch', META);
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    expect(receivedWhenSentRecorded).toBe(0);
    expect(fake.received).toEqual(['AdminEndMatch']);
  });

  it('leaves a sent event and a socket_closed one when the connection dies before the reply', async () => {
    const fake = await makeServer('drop');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      await client.connect();
      await expect(client.exec('AdminKick 76561198000000001 x', META)).rejects.toThrow(
        'rcon socket closed',
      );
      await vi.waitFor(() => expect(events.map((e) => e.phase)).toEqual(['sent', 'socket_closed']));
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    expect(fake.received).toHaveLength(1);
  });

  it('records a timeout without copying the command into the event', async () => {
    const fake = await makeServer('silent');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      await client.connect();
      await expect(client.exec('AdminWarn 1 secret words', META)).rejects.toThrow(/exec timeout/);
      await vi.waitFor(() => expect(events.map((e) => e.phase)).toEqual(['sent', 'timeout']));
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    expect(events[1]?.reason ?? null).toBeNull();
  });

  it('names only the verb in the timeout error, never the target or the free text (#182)', async () => {
    const fake = await makeServer('silent');
    const client = makeClient(fake.port, collector().journal);

    try {
      await client.connect();
      await expect(client.exec('AdminBan 76561198000000001 1d secret words', META)).rejects.toThrow(
        new Error('rcon exec timeout: AdminBan'),
      );
    } finally {
      await client.close();
      await closeServer(fake.server);
    }
  });

  it('tells a close() after the write (client_closed) from a lost socket', async () => {
    const fake = await makeServer('silent');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal, { commandTimeoutMs: 5_000 });

    try {
      await client.connect();
      const pending = client.exec('AdminEndMatch', META).catch((err: Error) => err.message);
      await vi.waitFor(() => expect(events.map((e) => e.phase)).toEqual(['sent']));
      await vi.waitFor(() => expect(fake.received).toHaveLength(1));
      await client.close();
      await expect(pending).resolves.toBe('rcon closed');
      await vi.waitFor(() => expect(events.map((e) => e.phase)).toEqual(['sent', 'client_closed']));
    } finally {
      await closeServer(fake.server);
    }
  });

  it('records a single refused event, and no sent one, for a command that cannot be written', async () => {
    const { events, journal } = collector();
    const client = makeClient(1, journal);

    await expect(client.exec('AdminKick 1 x', META)).rejects.toThrow('rcon not connected');
    await client.close();
    await expect(client.exec('AdminKick 1 x', META)).rejects.toThrow('rcon client closed');

    expect(events.map((e) => [e.phase, e.reason])).toEqual([
      ['refused', 'not_connected'],
      ['refused', 'client_closed'],
    ]);
  });

  it('journals no row per poll or keepalive, but a full row for the first poll and for the same verb from anyone else', async () => {
    const fake = await makeServer('reply', () => 'list');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      await client.connect();
      await client.exec('ListPlayers', { source: 'poll' });
      await client.exec('ListPlayers', { source: 'poll' });
      await client.exec('ShowServerInfo', { source: 'keepalive' });
      await vi.waitFor(() => expect(events.map((e) => e.phase)).toEqual(['replied']));
      expect(events[0]).toMatchObject({ source: 'poll', command: 'ListPlayers' });

      await client.exec('ListPlayers');
      await vi.waitFor(() =>
        expect(events.map((e) => e.phase)).toEqual(['replied', 'sent', 'replied']),
      );
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    expect(events[1]?.source).toBe('unknown');
    expect(fake.received).toEqual(['ListPlayers', 'ListPlayers', 'ShowServerInfo', 'ListPlayers']);
  });

  it('counts the polls per verb and source and writes the rollup rows when the connection ends', async () => {
    const fake = await makeServer('reply', () => 'list');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      await client.connect();
      for (let i = 0; i < 3; i++) await client.exec('ListPlayers', { source: 'poll' });
      await client.exec('ListSquads', { source: 'poll' });
      await client.exec('ShowServerInfo', { source: 'keepalive' });
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    const rollups = events.filter((e) => e.phase === 'rollup');
    const byVerb = Object.fromEntries(rollups.map((e) => [`${e.source}:${e.command}`, e.rollup]));
    expect(byVerb).toEqual({
      'poll:ListPlayers': { count: 3, errors: 0, maxDurationMs: expect.any(Number) },
      'poll:ListSquads': { count: 1, errors: 0, maxDurationMs: expect.any(Number) },
      'keepalive:ShowServerInfo': { count: 1, errors: 0, maxDurationMs: expect.any(Number) },
    });
    // The fake server's own count is the oracle: every poll it received is in exactly one rollup.
    const counted = rollups.reduce((sum, e) => sum + (e.rollup?.count ?? 0), 0);
    expect(counted).toBe(fake.received.length);
    for (const rollup of rollups) {
      expect(rollup.at).toBe(Math.floor((rollup.at as number) / 60_000) * 60_000);
      expect(rollup.connectionId).toBe(client.connectionId);
    }
  });

  it('writes a rollup of an earlier minute as soon as a poll of a later minute arrives', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fake = await makeServer('reply', () => 'list');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      vi.setSystemTime(new Date('2026-10-28T10:00:20.000Z'));
      await client.connect();
      await client.exec('ListPlayers', { source: 'poll' });
      await client.exec('ListPlayers', { source: 'poll' });
      expect(events.filter((e) => e.phase === 'rollup')).toEqual([]);

      vi.setSystemTime(new Date('2026-10-28T10:01:05.000Z'));
      await client.exec('ListPlayers', { source: 'poll' });
      await vi.waitFor(() =>
        expect(events.filter((e) => e.phase === 'rollup')).toEqual([
          expect.objectContaining({
            command: 'ListPlayers',
            at: Date.parse('2026-10-28T10:00:00.000Z'),
            rollup: expect.objectContaining({ count: 2, errors: 0 }),
          }),
        ]),
      );
    } finally {
      vi.useRealTimers();
      await client.close();
      await closeServer(fake.server);
    }
  });

  it('journals a failed poll in full and counts it as an error', async () => {
    const fake = await makeServer('silent');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      await client.connect();
      await expect(client.exec('ListPlayers', { source: 'poll' })).rejects.toThrow(/timeout/);
      await vi.waitFor(() => expect(events.map((e) => e.phase)).toEqual(['timeout']));
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    const rollup = events.find((e) => e.phase === 'rollup');
    expect(rollup?.rollup).toMatchObject({ count: 1, errors: 1 });
  });

  it('names the socket in every row and keeps the last commands for the disconnect diagnostic', async () => {
    const fake = await makeServer('reply', () => 'ok');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      await client.connect();
      await client.exec('ListPlayers', { source: 'poll' });
      await client.exec('AdminBroadcast hello there', META);
      await client.exec('AdminKick 3 reason text', {
        requestId: 'req-2',
        source: 'worker:automation',
      });
      expect(
        client
          .recentCommands()
          .map(({ verb, source, phase, requestId }) => ({ verb, source, phase, requestId })),
      ).toEqual([
        {
          verb: 'AdminBroadcast',
          source: 'api:server.broadcast',
          phase: 'replied',
          requestId: 'req-1',
        },
        { verb: 'AdminKick', source: 'worker:automation', phase: 'replied', requestId: 'req-2' },
      ]);
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    expect(events.length).toBeGreaterThan(0);
    expect(new Set(events.map((e) => e.connectionId))).toEqual(new Set([client.connectionId]));
    expect(JSON.stringify(client.recentCommands())).not.toContain('hello there');
  });

  it('shows a command that was in flight when the socket dropped, and keeps only the last ten', async () => {
    const fake = await makeServer('drop');
    const { events, journal } = collector();
    const client = makeClient(fake.port, journal);

    try {
      await client.connect();
      await expect(client.exec('AdminKick 3 x', META)).rejects.toThrow();
      await vi.waitFor(() => expect(events.map((e) => e.phase)).toEqual(['sent', 'socket_closed']));
      expect(client.recentCommands()).toEqual([
        expect.objectContaining({ verb: 'AdminKick', phase: 'socket_closed', requestId: 'req-1' }),
      ]);
    } finally {
      await client.close();
      await closeServer(fake.server);
    }

    const busy = await makeServer('reply');
    const crowded = makeClient(busy.port, collector().journal);
    try {
      await crowded.connect();
      for (let i = 0; i < 12; i++) await crowded.exec(`AdminBroadcast m${i}`, META);
      expect(crowded.recentCommands()).toHaveLength(10);
    } finally {
      await crowded.close();
      await closeServer(busy.server);
    }
  });

  it('keeps sending commands when the journal fails or hangs', async () => {
    const fake = await makeServer('reply', () => 'fine');
    const failing = makeClient(fake.port, async () => {
      throw new Error('redis down');
    });
    const hanging = makeClient(fake.port, () => new Promise<void>(() => undefined));

    try {
      await failing.connect();
      await expect(failing.exec('AdminEndMatch', META)).resolves.toBe('fine');

      await hanging.connect();
      const startedAt = Date.now();
      await expect(hanging.exec('AdminEndMatch', META)).resolves.toBe('fine');
      expect(Date.now() - startedAt).toBeLessThan(1_500);
    } finally {
      await failing.close();
      await hanging.close();
      await closeServer(fake.server);
    }

    expect(fake.received).toEqual(['AdminEndMatch', 'AdminEndMatch']);
  });

  it('runs without a journal exactly as before', async () => {
    const fake = await makeServer('reply', () => 'plain');
    const client = makeClient(fake.port, undefined as never, { journal: undefined });

    try {
      await client.connect();
      await expect(client.exec('AdminEndMatch', META)).resolves.toBe('plain');
    } finally {
      await client.close();
      await closeServer(fake.server);
    }
  });
});
