import { rconCommandStream } from '@squad/shared-types';
import type Redis from 'ioredis';
import IoRedis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import type { RconClient } from '../../src/rcon/client.js';
import { AdminCommandQueue } from '../../src/rcon/supervisor/admin-command-queue.js';
import type { SupervisorOptions, Target } from '../../src/rcon/supervisor/types.js';

/**
 * #192 criterion 10: every command that never reaches the game leaves a `rcon.command_not_sent`
 * diag event with its reason, so the drop rate is measurable. The queue runs on a real Redis stream
 * and a stand-in RCON client; a clean run emits nothing.
 */
describeIfRedis('worker-rcon reports commands that never reached the game (#192)', () => {
  const TARGET_ID = '76561198000000123';
  let redis: Redis;
  let serverId: string;
  /** Request ids outlive a test (the done marker lasts 24 h), so a rerun must not reuse them. */
  let runId: string;
  let queue: AdminCommandQueue | undefined;
  const emit = vi.fn().mockResolvedValue(undefined);

  beforeAll(() => {
    redis = new IoRedis(process.env.TEST_REDIS_URL ?? (process.env.REDIS_URL as string));
  });

  beforeEach(() => {
    runId = crypto.randomUUID().slice(0, 8);
    serverId = `not-sent-diag-${crypto.randomUUID()}`;
    emit.mockClear();
  });

  afterEach(async () => {
    await queue?.stop();
    queue = undefined;
    await redis.del(rconCommandStream(serverId));
  });

  afterAll(async () => {
    await redis.quit().catch(() => undefined);
  });

  /** Queues one request on the server's stream; `ageMs` and `deadlineAt` shape its age and deadline. */
  async function queueCommand(
    requestId: string,
    extra: { ageMs?: number; deadlineAt?: Date } = {},
  ) {
    const request = JSON.stringify({
      request_id: `${requestId}-${runId}`,
      command: 'AdminKick',
      args: [TARGET_ID, 'Cheating'],
      actor_player_id: null,
      enqueued_at: new Date(Date.now() - (extra.ageMs ?? 0)).toISOString(),
    });
    await redis.xadd(
      rconCommandStream(serverId),
      '*',
      'request',
      request,
      ...(extra.deadlineAt ? ['deadline_at', extra.deadlineAt.toISOString()] : []),
    );
  }

  async function startQueue(exec: RconClient['exec']) {
    const target: Target = { serverId, host: '127.0.0.1', port: 1, queryPort: 1, password: 'x' };
    const log = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: vi.fn().mockReturnThis(),
    };
    const opts = { db: {}, redis, log, diag: { emit } } as unknown as SupervisorOptions;
    queue = new AdminCommandQueue(target, opts, () => ({ exec }) as unknown as RconClient);
    await queue.start();
  }

  function reasons(): string[] {
    return emit.mock.calls.map(([event]) => `${event.kind}:${event.payload.reason}`).sort();
  }

  it('emits one event per stale, expired and not-connected command, each with its reason', async () => {
    await queueCommand('diag-stale', { ageMs: 120_000 });
    await queueCommand('diag-expired', { deadlineAt: new Date(Date.now() - 5_000) });
    await queueCommand('diag-not-connected');

    await startQueue(async () => {
      throw new Error('rcon not connected');
    });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(3));

    expect(reasons()).toEqual([
      'rcon.command_not_sent:expired',
      'rcon.command_not_sent:not_connected',
      'rcon.command_not_sent:stale',
    ]);
    expect(emit.mock.calls.map(([event]) => event.payload.request_id).sort()).toEqual([
      `diag-expired-${runId}`,
      `diag-not-connected-${runId}`,
      `diag-stale-${runId}`,
    ]);
    expect(emit.mock.calls[0]?.[0]).toMatchObject({
      component: 'worker-rcon',
      severity: 'warn',
      serverId,
    });
  });

  it('emits nothing for a command the game answered, or one that may have reached it', async () => {
    await queueCommand('diag-answered');
    await queueCommand('diag-timeout');
    let calls = 0;

    await startQueue(async () => {
      calls++;
      if (calls === 2) throw new Error('rcon exec timeout: AdminKick');
      return 'Kicked player 3.';
    });
    await vi.waitFor(() => expect(calls).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(emit).not.toHaveBeenCalled();
  });
});
