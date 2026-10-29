import { randomUUID } from 'node:crypto';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { expect, it, vi } from 'vitest';
import { createDatabaseClient, LONG_JOB_SESSION_TIMEOUTS } from '../src/client.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL ?? '';

/** Active backends running the statement tagged with `marker`, seen from another session. */
async function activeBackends(observer: postgres.Sql, marker: string): Promise<number> {
  const [row] = await observer<{ n: number }[]>`
    SELECT count(*)::int AS n FROM pg_stat_activity
     WHERE state = 'active' AND query LIKE ${`%${marker}%`} AND pid <> pg_backend_pid()`;
  return row?.n ?? 0;
}

/**
 * A TCP relay to the test database whose upstream sockets can be cut, which is what the server
 * sees when a worker container is killed mid-query: the client is gone and nothing is read.
 */
async function startRelay(
  target: URL,
): Promise<{ url: string; cut: () => void; close: () => void }> {
  const upstreams = new Set<Socket>();
  const server: Server = createServer((client) => {
    const upstream = connect(Number(target.port || 5432), target.hostname);
    upstreams.add(upstream);
    client.pipe(upstream).pipe(client);
    const drop = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', drop);
    upstream.on('error', drop);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String(port);
  return {
    url: url.toString(),
    cut: () => {
      for (const socket of upstreams) socket.destroy();
    },
    close: () => server.close(),
  };
}

// D-025: a worker killed mid-query (every deploy recreates the containers) left its backend
// running a long statement for hours; the long-job timeouts disable statement_timeout, so only
// Postgres noticing the vanished client ends it.
describeIfDb('createDatabaseClient and a client that vanishes mid-query', () => {
  it('ends the statement of a client whose connection is gone', async () => {
    const marker = `d025-${randomUUID()}`;
    const relay = await startRelay(new URL(DATABASE_URL));
    const db = createDatabaseClient(relay.url, {
      timeouts: LONG_JOB_SESSION_TIMEOUTS,
      warn: () => undefined,
    });
    const observer = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
    const running = db.execute(sql.raw(`SELECT pg_sleep(120) /* ${marker} */`)).catch(() => null);
    try {
      await vi.waitFor(async () => expect(await activeBackends(observer, marker)).toBe(1), {
        timeout: 20_000,
        interval: 200,
      });
      relay.cut();
      await vi.waitFor(async () => expect(await activeBackends(observer, marker)).toBe(0), {
        timeout: 25_000,
        interval: 500,
      });
    } finally {
      await observer`
        SELECT pg_cancel_backend(pid) FROM pg_stat_activity
         WHERE query LIKE ${`%${marker}%`} AND pid <> pg_backend_pid()`;
      await observer.end({ timeout: 5 });
      await db.$client.end({ timeout: 1 }).catch(() => undefined);
      await running;
      relay.close();
    }
  }, 60_000);
});
