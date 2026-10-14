import dgram from 'node:dgram';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { buildA2SChallengeRequest, buildA2SInfoRequest, probeA2S } from '../../src/rcon/a2s.js';

/**
 * The A2S challenge handshake: since the 2020 Source update a server may answer
 * `A2S_INFO` with a 0x41 challenge that the client must echo back. The probe's
 * reply handler is the only place that does it.
 */
const HEADER = Buffer.from([0xff, 0xff, 0xff, 0xff]);
const CHALLENGE = Buffer.from([0xde, 0xad, 0xbe, 0xef]);

function challengeReply(challenge: Buffer = CHALLENGE): Buffer {
  return Buffer.concat([HEADER, Buffer.from([0x41]), challenge]);
}

/** A minimal valid A2S_INFO answer (visibility byte 0 = public). */
function infoReply(name: string, players: number, maxPlayers: number): Buffer {
  const text = (value: string) => Buffer.concat([Buffer.from(value, 'utf8'), Buffer.from([0])]);
  return Buffer.concat([
    HEADER,
    Buffer.from([0x49, 0x11]),
    text(name),
    text('Map'),
    text('squad'),
    text('Squad'),
    Buffer.from([0x54, 0x76]), // app id
    Buffer.from([players, maxPlayers, 0, 0x64, 0x6c, 0x00]),
  ]);
}

const sockets: dgram.Socket[] = [];
/** Source port of the most recent datagram a test server received (the probe's socket). */
let lastClientPort = 0;

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.close();
});

async function udpServer(
  onRequest: (request: Buffer, reply: (data: Buffer) => void, count: number) => void,
): Promise<{ port: number; requests: Buffer[] }> {
  const socket = dgram.createSocket('udp4');
  sockets.push(socket);
  const requests: Buffer[] = [];
  socket.on('message', (msg, rinfo) => {
    requests.push(msg);
    lastClientPort = rinfo.port;
    onRequest(msg, (data) => socket.send(data, rinfo.port, rinfo.address), requests.length);
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  return { port: socket.address().port, requests };
}

describe('probeA2S challenge handshake', () => {
  it('echoes the 4 challenge bytes and returns the info from the second answer', async () => {
    const { port, requests } = await udpServer((request, reply, count) => {
      if (count === 1) return reply(challengeReply());
      if (request.equals(buildA2SChallengeRequest(CHALLENGE))) {
        reply(infoReply('Challenged', 7, 80));
      }
    });

    const outcome = await probeA2S('127.0.0.1', port, { timeoutMs: 1000 });

    expect(outcome).toMatchObject({
      ok: true,
      info: { serverName: 'Challenged', players: 7, maxPlayers: 80, visible: true },
    });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.equals(buildA2SInfoRequest())).toBe(true);
    expect(requests[1]?.subarray(-4).equals(CHALLENGE)).toBe(true);
  });

  it('answers a second challenge with the new bytes', async () => {
    const second = Buffer.from([1, 2, 3, 4]);
    const { port, requests } = await udpServer((_request, reply, count) => {
      if (count === 1) return reply(challengeReply());
      if (count === 2) return reply(challengeReply(second));
      reply(infoReply('Twice', 1, 2));
    });

    const outcome = await probeA2S('127.0.0.1', port, { timeoutMs: 1000 });

    expect(outcome).toMatchObject({ ok: true, info: { serverName: 'Twice' } });
    expect(requests[2]?.subarray(-4).equals(second)).toBe(true);
  });

  it('ends in a timeout, not a hang, when the server answers every request with a challenge', async () => {
    const { port, requests } = await udpServer((_request, reply) => reply(challengeReply()));

    const outcome = await probeA2S('127.0.0.1', port, { timeoutMs: 150 });

    expect(outcome).toEqual({ ok: false, reason: 'timeout' });
    expect(requests.length).toBeGreaterThan(1);
  });

  it('times out when the server sends the challenge and then falls silent', async () => {
    const { port } = await udpServer((_request, reply, count) => {
      if (count === 1) reply(challengeReply());
    });

    expect(await probeA2S('127.0.0.1', port, { timeoutMs: 120 })).toEqual({
      ok: false,
      reason: 'timeout',
    });
  });

  it('treats a challenge shorter than its 4 bytes as a bad response instead of echoing garbage', async () => {
    const { port, requests } = await udpServer((_request, reply) =>
      reply(Buffer.concat([HEADER, Buffer.from([0x41, 0xde, 0xad, 0xbe])])),
    );

    expect(await probeA2S('127.0.0.1', port, { timeoutMs: 500 })).toEqual({
      ok: false,
      reason: 'bad_response',
    });
    expect(requests).toHaveLength(1);
  });

  it('ignores a challenge that arrives from another port and does not echo to the real server', async () => {
    const spoofer = dgram.createSocket('udp4');
    sockets.push(spoofer);
    const { port, requests } = await udpServer((_request, reply, count) => {
      if (count !== 1) return;
      // Aim the spoofed challenge at the probe's ephemeral port, then let the genuine answer follow.
      spoofer.send(challengeReply(), lastClientPort, '127.0.0.1', () =>
        reply(infoReply('Genuine', 2, 4)),
      );
    });

    const outcome = await probeA2S('127.0.0.1', port, { timeoutMs: 1000 });

    expect(outcome).toMatchObject({ ok: true, info: { serverName: 'Genuine' } });
    await sleep(60);
    // Had the spoofed challenge been honoured, the probe would have sent a second request.
    expect(requests).toHaveLength(1);
  });
});
