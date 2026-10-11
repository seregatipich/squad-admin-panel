import {
  type RconCommandRequest,
  type RconCommandResult,
  rconCommandResultKey,
  rconCommandStream,
} from '@squad/shared-types';
import type Redis from 'ioredis';

/** What the fake worker does with one queued command. */
export type FakeRconWorkerReply =
  | { kind: 'ok'; response: string }
  | { kind: 'error'; error: string }
  | { kind: 'raw'; payload: string }
  | { kind: 'silence' };

export interface FakeRconWorker {
  /** Requests the fake worker has taken off the stream, in order. */
  requests: RconCommandRequest[];
  stop: () => Promise<void>;
}

/**
 * Stands in for worker-rcon on Redis: marks the server `connected`, reads the
 * server's command stream and answers each request through the result key, the
 * way the real worker does (`@squad/shared-types` rcon-commands). The API's
 * `sendRconCommandViaWorker` therefore runs unmodified against it.
 *
 * @param redis - The harness Redis client (duplicated for the blocking read).
 * @param serverId - Server whose commands the worker consumes.
 * @param reply - Decides the answer to each request.
 */
export async function startFakeRconWorker(
  redis: Redis,
  serverId: string,
  reply: (request: RconCommandRequest) => FakeRconWorkerReply,
): Promise<FakeRconWorker> {
  await redis.set(`rcon:status:${serverId}`, JSON.stringify({ state: 'connected' }), 'EX', 120);
  const reader = redis.duplicate({ commandTimeout: undefined });
  const requests: RconCommandRequest[] = [];
  let running = true;
  let lastId = '0-0';

  const loop = (async () => {
    while (running) {
      const batch = await reader
        .xread('BLOCK', 100, 'STREAMS', rconCommandStream(serverId), lastId)
        .catch(() => null);
      for (const [, entries] of batch ?? []) {
        for (const [entryId, fields] of entries) {
          lastId = entryId;
          const raw = fields[fields.indexOf('request') + 1];
          if (raw === undefined) continue;
          const request = JSON.parse(raw) as RconCommandRequest;
          requests.push(request);
          const answer = reply(request);
          if (answer.kind === 'silence') continue;
          const payload =
            answer.kind === 'raw'
              ? answer.payload
              : JSON.stringify({
                  ok: answer.kind === 'ok',
                  server_id: serverId,
                  request_id: request.request_id,
                  command: request.command,
                  ...(answer.kind === 'ok'
                    ? { response: answer.response }
                    : { error: answer.error }),
                  completed_at: new Date().toISOString(),
                  duration_ms: 1,
                } satisfies RconCommandResult);
          await redis.set(rconCommandResultKey(request.request_id), payload, 'EX', 30);
        }
      }
    }
  })();

  return {
    requests,
    async stop() {
      running = false;
      await loop;
      reader.disconnect();
      await redis.del(`rcon:status:${serverId}`, rconCommandStream(serverId));
    },
  };
}
