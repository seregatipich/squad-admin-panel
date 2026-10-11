import { unlinkSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BridgeClient } from '../src/client.js';
import { encodeFrame, FrameAccumulator } from '../src/frame.js';

const NAME_A = 'squad-019dbaa5-1234-7abc-8def-0123456789ab';
const NAME_B = 'squad-019dbaa5-1234-7abc-8def-0123456789ac';

let server: Server;
let socketPath: string;
let conns: Socket[];

beforeEach(async () => {
  socketPath = join(tmpdir(), `bridge-policy-${Date.now()}-${Math.random()}.sock`);
  conns = [];
  server = await new Promise<Server>((resolve) => {
    const s = createServer((c) => conns.push(c));
    s.listen(socketPath, () => resolve(s));
  });
});

afterEach(
  () =>
    new Promise<void>((resolve) => {
      for (const c of conns) c.destroy();
      server.close(() => {
        try {
          unlinkSync(socketPath);
        } catch {}
        resolve();
      });
    }),
);

type Frame = { id: string; method: string; params?: unknown };

/**
 * A bridge whose first connection dies on the first request and whose later
 * connections answer every request with `result`; returns the requests seen.
 */
function dropFirstThenAnswer(result: unknown): Frame[] {
  const requests: Frame[] = [];
  let connections = 0;
  server.on('connection', (conn) => {
    connections++;
    const dropping = connections === 1;
    const acc = new FrameAccumulator();
    conn.on('data', (chunk: Buffer) => {
      for (const raw of acc.push(chunk)) {
        const frame = JSON.parse(raw.toString('utf-8')) as Frame;
        requests.push(frame);
        if (dropping) conn.destroy();
        else conn.write(encodeFrame({ id: frame.id, ok: true, result }));
      }
    });
  });
  return requests;
}

describe('batched docker RPCs', () => {
  it('containerStatsBatch sends the names in one request and returns the stats list', async () => {
    const requests: Frame[] = [];
    server.on('connection', (conn) => {
      const acc = new FrameAccumulator();
      conn.on('data', (chunk: Buffer) => {
        for (const raw of acc.push(chunk)) {
          const frame = JSON.parse(raw.toString('utf-8')) as Frame;
          requests.push(frame);
          conn.write(
            encodeFrame({
              id: frame.id,
              ok: true,
              result: {
                stats: [
                  { name: NAME_A, found: true },
                  { name: NAME_B, found: false },
                ],
              },
            }),
          );
        }
      });
    });
    const client = new BridgeClient({ socketPath });
    const result = await client.containerStatsBatch({ names: [NAME_A, NAME_B] });
    expect(result.stats.map((s) => s.found)).toEqual([true, false]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'container_stats_batch',
      params: { names: [NAME_A, NAME_B] },
    });
    await client.close();
  });

  it('containerInspectBatch is retried once on a transport failure', async () => {
    const requests = dropFirstThenAnswer({ containers: [] });
    const client = new BridgeClient({ socketPath });
    await expect(client.containerInspectBatch({ names: [NAME_A] })).resolves.toEqual({
      containers: [],
    });
    expect(requests.map((r) => r.method)).toEqual([
      'container_inspect_batch',
      'container_inspect_batch',
    ]);
    await client.close();
  });
});

describe('per-method policy', () => {
  it('does not retry a side-effecting call after a transport failure', async () => {
    const requests = dropFirstThenAnswer({ status: 'started' });
    const client = new BridgeClient({ socketPath });
    await expect(client.containerStart({ name: NAME_A })).rejects.toMatchObject({
      code: 'transport',
    });
    expect(requests).toHaveLength(1);
    await client.close();
  });

  it('retries a read-only call after a transport failure', async () => {
    const requests = dropFirstThenAnswer({ containers: [], sidecars: [] });
    const client = new BridgeClient({ socketPath });
    await expect(client.listSquadContainers()).resolves.toMatchObject({ containers: [] });
    expect(requests).toHaveLength(2);
    await client.close();
  });
});
