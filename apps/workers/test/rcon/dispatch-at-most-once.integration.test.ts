import {
  dispatchRconCommand,
  enqueueRconCommand,
  RCON_COMMAND_GROUP,
  type RconDispatchOutcome,
  rconCommandDoneKey,
  rconCommandResultKey,
  rconCommandStream,
} from '@squad/shared-types';
import type Redis from 'ioredis';
import IoRedis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { RconCommandQueue } from '../../src/rcon/commands.js';

/**
 * #192 criteria 2 and 8: a producer (`dispatchRconCommand`) wired to the real worker-rcon queue on
 * a real Redis, with the number of commands the "game" received as the oracle. A command that was
 * dropped before the game is re-sent once under a derived id and runs once; a command that may
 * have reached the game, was answered, or must not be repeated is never sent a second time; a
 * redelivered entry with a request id that already ran is not executed again.
 */
describeIfRedis('dispatchRconCommand against the real RconCommandQueue (#192)', () => {
  const TARGET = '76561198000000123';
  let redis: Redis;
  let serverId: string;
  let queue: RconCommandQueue | undefined;
  const received: string[] = [];
  const keys: string[] = [];

  beforeAll(() => {
    redis = new IoRedis(process.env.TEST_REDIS_URL ?? (process.env.REDIS_URL as string));
  });

  beforeEach(() => {
    serverId = `dispatch-once-${crypto.randomUUID()}`;
    received.length = 0;
  });

  afterEach(async () => {
    await queue?.stop();
    queue = undefined;
    await redis.del(rconCommandStream(serverId), ...keys.splice(0));
  });

  afterAll(async () => {
    await redis.quit().catch(() => undefined);
  });

  /** Starts worker-rcon's queue; `game` answers each command that reaches the socket. */
  async function startQueue(game: (nth: number, command: string) => string) {
    queue = new RconCommandQueue({
      redis,
      serverId,
      blockMs: 50,
      log: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
        child: vi.fn().mockReturnThis(),
      } as never,
      execute: async (command) => {
        received.push(command);
        return game(received.length, command);
      },
    });
    await queue.start();
  }

  async function dispatch(
    command: 'AdminKick' | 'AdminBan',
    args: string[],
    requestId: string,
  ): Promise<RconDispatchOutcome> {
    for (const id of [requestId, `${requestId}#1`]) {
      keys.push(rconCommandDoneKey(id), rconCommandResultKey(id));
    }
    return dispatchRconCommand(
      redis,
      serverId,
      { command, args },
      {
        requestId,
        waitMs: 2_000,
        pollIntervalMs: 20,
      },
    );
  }

  it('re-sends a command dropped before the game once, under a derived id, and runs it once', async () => {
    await startQueue((nth) => {
      if (nth === 1) throw new Error('rcon not connected');
      return `Kicked player 3. [Online IDs= EOSID: 0002abcdef] ${TARGET}`;
    });

    const dispatched = await dispatch('AdminKick', [TARGET, 'Cheating'], 'once-retry');

    expect(dispatched).toMatchObject({ status: 'done', attempts: 2, requestId: 'once-retry#1' });
    expect(received).toEqual([`AdminKick ${TARGET} Cheating`, `AdminKick ${TARGET} Cheating`]);
    expect(await redis.exists(rconCommandDoneKey('once-retry'))).toBe(1);
    expect(await redis.exists(rconCommandDoneKey('once-retry#1'))).toBe(1);
  });

  it('does not run an entry again when the same request id is delivered a second time', async () => {
    await startQueue(() => 'Kicked player 3.');
    await dispatch('AdminKick', [TARGET, 'Cheating'], 'once-redelivered');
    expect(received).toHaveLength(1);
    // The API deletes the result key as soon as it reads it; only the done marker is left.
    await redis.del(rconCommandResultKey('once-redelivered'));

    await enqueueRconCommand(
      redis,
      serverId,
      { command: 'AdminKick', args: [TARGET, 'Cheating'] },
      'once-redelivered',
    );
    await vi.waitFor(async () => {
      const [group] = (await redis.xinfo('GROUPS', rconCommandStream(serverId))) as unknown[][];
      const info = Object.fromEntries(
        Array.from({ length: (group?.length ?? 0) / 2 }, (_, i) => [
          group?.[2 * i],
          group?.[2 * i + 1],
        ]),
      );
      expect(info).toMatchObject({ name: RCON_COMMAND_GROUP, pending: 0, lag: 0 });
    });

    expect(received).toHaveLength(1);
  });

  it('sends a command that may have reached the game once, even a repeatable one', async () => {
    await startQueue(() => {
      throw new Error('rcon exec timeout: AdminKick');
    });

    const dispatched = await dispatch('AdminKick', [TARGET, 'Cheating'], 'once-indeterminate');

    expect(dispatched).toMatchObject({ status: 'done', attempts: 1 });
    expect(received).toHaveLength(1);
  });

  it('sends a command that must not be repeated once, even when it was dropped before the game', async () => {
    await startQueue(() => {
      throw new Error('rcon not connected');
    });

    const dispatched = await dispatch('AdminBan', [TARGET, '0', 'Cheating'], 'once-ban');

    expect(dispatched).toMatchObject({ status: 'done', attempts: 1 });
    expect(received).toHaveLength(1);
  });

  it('sends an answered command once', async () => {
    await startQueue(() => 'ERROR: Unable to find player with name or id (x)');

    const dispatched = await dispatch('AdminKick', [TARGET, 'Cheating'], 'once-answered');

    expect(dispatched).toMatchObject({ status: 'done', attempts: 1 });
    expect(received).toHaveLength(1);
  });
});
