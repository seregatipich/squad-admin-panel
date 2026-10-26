import { rconCommandResultKey, rconCommandStream } from '@squad/shared-types';
import type Redis from 'ioredis';
import type { FakeRconAnswer } from './fake-rcon-redis.js';

const POLL_INTERVAL_MS = 20;

/**
 * A stand-in for worker-rcon on a real Redis: it reads the entries queued on a server's command
 * stream and stores the result the worker would, so a producer that waits for the result
 * (`dispatchRconCommand`) gets an answer without a game server.
 *
 * @param redis - A connected client; the polling reads the stream with `XRANGE`.
 * @param serverId - The server whose stream is served.
 * @param answer - Decides the result of the n-th queued command (0-based, retries included);
 *   `null` leaves it unanswered.
 * @returns `stop`, which ends the polling.
 */
export function startFakeRconWorker(
  redis: Redis,
  serverId: string,
  answer: (index: number) => FakeRconAnswer = () => ({ ok: true }),
): { stop: () => Promise<void> } {
  let handled = 0;
  let lastId = '-';
  let stopped = false;
  let running: Promise<void> = Promise.resolve();

  const serveNewEntries = async () => {
    const start = lastId === '-' ? '-' : `(${lastId}`;
    const entries = (await redis.xrange(rconCommandStream(serverId), start, '+')) as [
      string,
      string[],
    ][];
    for (const [id, fields] of entries) {
      lastId = id;
      const request = JSON.parse(fields[fields.indexOf('request') + 1] ?? '{}');
      const reply = answer(handled++);
      if (!reply) continue;
      await redis.set(
        rconCommandResultKey(request.request_id),
        JSON.stringify({
          server_id: serverId,
          request_id: request.request_id,
          completed_at: new Date().toISOString(),
          duration_ms: 1,
          ...reply,
        }),
        'EX',
        120,
      );
    }
  };

  const loop = async () => {
    while (!stopped) {
      await serveNewEntries().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  };
  running = loop();

  return {
    stop: async () => {
      stopped = true;
      await running;
    },
  };
}
