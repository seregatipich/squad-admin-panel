import { vi } from 'vitest';

/** What the fake worker-rcon stores for one queued command: the `ok`/`response`/`error` fields. */
export type FakeRconAnswer = { ok: true; response?: string } | { ok: false; error: string } | null;

/**
 * A Redis stand-in for a producer that queues RCON commands and then reads their results: `xadd`
 * records the request and stores the answer worker-rcon would, `get` returns it. `null` answers
 * nothing, like a worker that has not picked the command up yet.
 *
 * @param answer - Decides the result of the n-th queued command (0-based).
 */
export function fakeRconRedis(answer: (index: number) => FakeRconAnswer = () => ({ ok: true })) {
  const results = new Map<string, string>();
  const requests: Array<{ request_id: string; command: string; args: string[] }> = [];
  return {
    requests,
    xadd: vi.fn(async (_key: string, ...args: string[]) => {
      const request = JSON.parse(args[args.indexOf('request') + 1] ?? '{}');
      const reply = answer(requests.length);
      requests.push(request);
      if (reply) {
        results.set(
          `rcon:command-result:${request.request_id}`,
          JSON.stringify({
            server_id: 'fake-server',
            request_id: request.request_id,
            completed_at: '2026-10-17T10:00:00.000Z',
            duration_ms: 1,
            ...reply,
          }),
        );
      }
      return '1-0';
    }),
    get: vi.fn(async (key: string) => results.get(key) ?? null),
  };
}
