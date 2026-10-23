/**
 * Regression for postgres.js discarding the promise of its per-connection array-type fetch
 * (`fetch_types`, porsager/postgres#1192, #1223): a backend terminated right after startup
 * (`DROP DATABASE … WITH (FORCE)`, `pg_terminate_backend`, a server restart) rejected that promise
 * with nobody listening, so the process saw an unhandled `CONNECTION_CLOSED` rejection.
 */
import net from 'node:net';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

/** The ErrorResponse a backend sends when it is terminated (SQLSTATE 57P01). */
function terminationNotice(): Buffer {
  const body = Buffer.from(
    'SFATAL\0VFATAL\0C57P01\0Mterminating connection due to administrator command\0\0',
    'latin1',
  );
  const header = Buffer.alloc(5);
  header.write('E', 0, 'latin1');
  header.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([header, body]);
}

const READY_FOR_QUERY = Buffer.from([0x5a, 0, 0, 0, 5]);

let proxy: net.Server;
let proxyUrl: string;
let terminated = false;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  const target = new URL(DATABASE_URL);
  const upstreamHost = target.hostname;
  const upstreamPort = Number(target.port || 5432);
  // Forwards traffic to the real server, except that the first connection's startup
  // ReadyForQuery is followed, in the same chunk, by a termination notice and a clean close:
  // what a client sees when its backend is terminated the moment startup completes.
  proxy = net.createServer((client) => {
    const upstream = net.connect(upstreamPort, upstreamHost);
    client.on('data', (chunk: Buffer) => upstream.write(chunk));
    upstream.on('data', (chunk: Buffer) => {
      if (!terminated && chunk.includes(READY_FOR_QUERY)) {
        terminated = true;
        client.end(Buffer.concat([chunk, terminationNotice()]));
        upstream.destroy();
        return;
      }
      if (client.writable) client.write(chunk);
    });
    client.on('error', () => undefined);
    upstream.on('error', () => undefined);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.end());
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const address = proxy.address() as net.AddressInfo;
  const viaProxy = new URL(DATABASE_URL);
  viaProxy.hostname = '127.0.0.1';
  viaProxy.port = String(address.port);
  proxyUrl = viaProxy.toString();
});

afterAll(async () => {
  if (proxy) await new Promise((resolve) => proxy.close(resolve));
});

describeIfDb('postgres.js connection terminated right after startup', () => {
  it('fails only the caller query, leaks no unhandled rejection, and still parses arrays', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const sql = postgres(proxyUrl, { max: 1, onnotice: () => undefined });
    try {
      const first = await sql`select 1 as x`.then(
        () => 'resolved',
        (error: { code?: string }) => error.code,
      );
      expect(terminated).toBe(true);
      expect(first).toBe('57P01');

      const [row] = await sql<{ x: number[] }[]>`select '{1,2}'::int[] as x`;
      expect(row?.x).toEqual([1, 2]);

      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await sql.end({ timeout: 5 });
    }
  });
});
