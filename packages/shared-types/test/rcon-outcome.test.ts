import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RCON_QUEUE_COMMANDS, type RconQueueCommandName } from '../src/rcon-commands.js';
import {
  assertRconDispatchDelivered,
  awaitRconCommandResult,
  classifyRconReply,
  classifyRconResult,
  dispatchRconCommand,
  isPlayerAbsentReply,
  isRconDispatchRetryable,
  isRconDispatchUndelivered,
  RCON_COMMAND_REPEAT_POLICY,
  type RconDispatchOutcome,
  RconNotDeliveredError,
  type RconOutcome,
  rconReplyOutcome,
  rconRetryRequestId,
  summarizeRconDispatch,
} from '../src/rcon-outcome.js';

describe('isPlayerAbsentReply', () => {
  it.each([
    ['ERROR: Unable to find player with name or id (zzz)', true],
    ['Error: Unable to find player with id (7)', true],
    ['Player Id is incorrect', false],
    ['Could not find player zzz', false],
    ['Forced team change for player 0. Unable to find player', false],
    ['', false],
  ])('reads %j as %s', (reply, expected) => {
    expect(isPlayerAbsentReply(reply)).toBe(expected);
  });
});

describe('classifyRconReply', () => {
  // Replies captured from game v10.6.2 servers.
  it.each([
    ['Error: Indexed Squad not found\nError: Indexed Squad not found', 'squad_not_found'],
    ['ERROR: Unable to find player with name or id (zzz)', 'player_not_found'],
    ['ERROR: Unable to find player with id (999999)', 'player_not_found'],
    ['Player Id is incorrect', 'player_not_found'],
    ['Could not find player zzz', 'player_not_found'],
    [
      'Unable to parse argument 1: (SquadIndex). Use "ShowCommandInfo AdminDisbandSquad" to get info on this command.',
      'bad_arguments',
    ],
    [
      'Missing argument 1: (SquadIndex). Use "ShowCommandInfo AdminDisbandSquad" to get info on this command.',
      'bad_arguments',
    ],
    ['ERROR: AdminRemoveFromSquad is not a valid admin command', 'unsupported_command'],
  ])('reads %j as the rejection %s', (reply, code) => {
    expect(classifyRconReply(reply)).toEqual({ verdict: 'rejected', code });
  });

  it.each([
    '',
    'Squad disbanded',
    'Error: something new went wrong',
    // An echo of operator text in the middle of a line must not flip the verdict.
    'Forced team change for player Could not find player',
    'Broadcast: Missing argument 1: read the rules',
    'Warned Unable to find player Bob',
  ])('never reads the reply %j as a rejection', (reply) => {
    expect(classifyRconReply(reply)).toEqual({ verdict: 'unknown' });
  });

  it('finds a rejection on a later line of a multi-line reply', () => {
    expect(classifyRconReply('Working...\nCould not find player 7')).toEqual({
      verdict: 'rejected',
      code: 'player_not_found',
    });
  });
});

interface CapturedReply {
  command: RconQueueCommandName;
  case: string;
  reply: string;
  verdict: 'accepted' | 'rejected';
  code?: string;
}

/** Replies captured on the Training server (game v10.6.3), one entry per command and outcome. */
const captured = (
  JSON.parse(
    readFileSync(new URL('./fixtures/rcon-operator-replies.json', import.meta.url), 'utf8'),
  ) as { replies: CapturedReply[] }
).replies;

describe('classifyRconReply on the replies captured on Training', () => {
  it.each(captured.map((entry) => [entry.command, entry.case, entry] as const))(
    '%s: %s',
    (_command, _case, entry) => {
      const expected =
        entry.verdict === 'rejected'
          ? { verdict: 'rejected', code: entry.code }
          : { verdict: 'accepted' };

      expect(classifyRconReply(entry.reply, entry.command)).toEqual(expected);
    },
  );

  it('captured every command of issue #285 at least once as accepted or rejected, except kick, warn and ban acceptance', () => {
    const accepted = new Set(
      captured.filter((e) => e.verdict === 'accepted').map((e) => e.command),
    );
    const rejected = new Set(
      captured.filter((e) => e.verdict === 'rejected').map((e) => e.command),
    );

    expect([...accepted].sort()).toEqual([
      'AdminBroadcast',
      'AdminChangeLayer',
      'AdminEndMatch',
      'AdminReloadServerConfig',
      'AdminSetNextLayer',
    ]);
    expect([...rejected].sort()).toEqual([
      'AdminBan',
      'AdminBroadcast',
      'AdminChangeLayer',
      'AdminKick',
      'AdminSetNextLayer',
      'AdminWarn',
    ]);
  });

  it('reads a rejection without the command, as before', () => {
    expect(
      classifyRconReply('ERROR: Unable to change layer : layer Not Found : Nowhere_RAAS_v1'),
    ).toEqual({ verdict: 'rejected', code: 'layer_not_found' });
  });

  it('never accepts a success wording for another command or without the command', () => {
    for (const entry of captured.filter((e) => e.verdict === 'accepted')) {
      expect(classifyRconReply(entry.reply)).toEqual({ verdict: 'unknown' });
      const others = RCON_QUEUE_COMMANDS.filter((command) => command !== entry.command);
      for (const other of others) {
        expect(classifyRconReply(entry.reply, other)).toEqual({ verdict: 'unknown' });
      }
    }
    expect(classifyRconReply('Match ended', 'AdminBroadcast')).toEqual({ verdict: 'unknown' });
    expect(classifyRconReply('Message broadcasted <x>', 'AdminEndMatch')).toEqual({
      verdict: 'unknown',
    });
  });

  it.each(['AdminKick', 'AdminWarn', 'AdminBan'] as const)(
    'never accepts a reply to %s: no success wording of it was captured',
    (command) => {
      for (const reply of ['', 'Done.', 'Kicked player 3', 'Banned player 3', 'Match ended']) {
        expect(classifyRconReply(reply, command)).toEqual({ verdict: 'unknown' });
      }
    },
  );

  it('lets operator text echoed in a broadcast neither reject nor spoof an acceptance', () => {
    expect(
      classifyRconReply('Message broadcasted <Could not find player Bob>', 'AdminBroadcast'),
    ).toEqual({ verdict: 'accepted' });
    expect(
      classifyRconReply(
        'ERROR: Unable to set next layer : layer Not Found : Set next layer to X',
        'AdminSetNextLayer',
      ),
    ).toEqual({ verdict: 'rejected', code: 'layer_not_found' });
    expect(classifyRconReply('Error: Match ended', 'AdminEndMatch')).toEqual({
      verdict: 'unknown',
    });
  });

  it('lets a rejection win over a success wording on another line', () => {
    expect(
      classifyRconReply('Match ended\nError: Indexed Squad not found', 'AdminEndMatch'),
    ).toEqual({ verdict: 'rejected', code: 'squad_not_found' });
  });
});

describe('rconReplyOutcome', () => {
  it('reads a known rejection as rejected', () => {
    expect(rconReplyOutcome({ verdict: 'rejected', code: 'player_not_found' })).toBe('rejected');
  });

  it.each(['', 'Kicked player 3', 'Error: something new went wrong'])(
    'reads the unrecognised reply %j as unconfirmed, not as success and not as failure',
    (reply) => {
      expect(rconReplyOutcome(classifyRconReply(reply))).toBe('unconfirmed');
    },
  );

  it('reads the captured success wording of a command as confirmed', () => {
    expect(rconReplyOutcome(classifyRconReply('Match ended', 'AdminEndMatch'))).toBe('confirmed');
  });
});

describe('classifyRconResult', () => {
  const failed = (error: string) => classifyRconResult({ ok: false, error });

  it('reads a failure with no error text as an invalid request', () => {
    expect(classifyRconResult({ ok: false })).toMatchObject({ stage: 'not_sent' });
  });

  it.each([
    ['stale', 'stale'],
    ['expired', 'expired'],
    ['rcon not connected', 'not_connected'],
    ['rcon client closed', 'not_connected'],
    ['AdminKick expects exactly two arguments: target id and reason', 'invalid_request'],
    ['unsupported or invalid rcon operator command: bad', 'invalid_request'],
  ])('reads the error %j as not sent (%s)', (error, reason) => {
    expect(failed(error)).toEqual({ stage: 'not_sent', reason });
  });

  it.each([
    ['rcon exec timeout: AdminKick 1 reason', 'exec_timeout'],
    ['rcon socket closed', 'socket_closed'],
    ['rcon closed', 'client_closed'],
  ])('reads the error %j as indeterminate (%s)', (error, reason) => {
    expect(failed(error)).toEqual({ stage: 'indeterminate', reason });
  });

  it('classifies a delivered reply by its text', () => {
    expect(classifyRconResult({ ok: true, response: 'Could not find player 7' })).toEqual({
      stage: 'replied',
      reply: 'Could not find player 7',
      verdict: 'rejected',
      code: 'player_not_found',
    });
    expect(classifyRconResult({ ok: true })).toEqual({
      stage: 'replied',
      reply: '',
      verdict: 'unknown',
    });
  });

  // Fails when RconClient gains an error string nobody mapped: the new text would be read as
  // "validation failed before the write", which lets a producer retry a command the game saw.
  it('maps every error the RCON client raises on the command path to the intended stage', () => {
    const source = readFileSync(
      new URL('../../../apps/workers/src/rcon/client.ts', import.meta.url),
      'utf8',
    );
    const commandPathErrors = [...source.matchAll(/new Error\(\s*[`'](rcon [^`'$]*)/g)]
      .map((match) => match[1]?.trim() ?? '')
      .filter(
        (error) =>
          !/^rcon (host|password|connect|auth)/.test(error) && !error.startsWith('rcon host'),
      );
    const expected: Record<string, string> = {
      'rcon closed': 'indeterminate',
      'rcon client closed': 'not_sent',
      'rcon not connected': 'not_sent',
      'rcon exec timeout:': 'indeterminate',
      'rcon socket closed': 'indeterminate',
    };
    expect(commandPathErrors.length).toBeGreaterThan(0);
    for (const error of commandPathErrors) {
      expect(expected, `unmapped rcon client error: ${error}`).toHaveProperty(error);
      expect(failed(error).stage).toBe(expected[error]);
    }
  });
});

describe('RCON_COMMAND_REPEAT_POLICY', () => {
  it('classifies every queue command and never repeats a state-changing one', () => {
    expect(Object.keys(RCON_COMMAND_REPEAT_POLICY).sort()).toEqual([...RCON_QUEUE_COMMANDS].sort());
    for (const command of ['AdminBan', 'AdminChangeLayer', 'AdminEndMatch'] as const) {
      expect(RCON_COMMAND_REPEAT_POLICY[command]).toBe('never_repeat');
    }
  });
});

describe('rconRetryRequestId', () => {
  it('derives a new id and keeps the original claimed', () => {
    expect(rconRetryRequestId('abc', 1)).toBe('abc#1');
  });
});

describe('awaitRconCommandResult', () => {
  const stored = JSON.stringify({
    ok: true,
    server_id: 's1',
    request_id: 'r1',
    response: 'done',
    completed_at: '2026-10-17T10:00:00.000Z',
    duration_ms: 5,
  });

  it('returns the parsed result once it appears', async () => {
    let polls = 0;
    const redis = { get: async () => (++polls < 3 ? null : stored) };
    const awaited = await awaitRconCommandResult(redis, 'r1', {
      timeoutMs: 1_000,
      pollIntervalMs: 1,
    });
    expect(awaited).toMatchObject({ status: 'result', result: { ok: true, response: 'done' } });
  });

  it('times out when no result is stored', async () => {
    const redis = { get: async () => null };
    expect(await awaitRconCommandResult(redis, 'r1', { timeoutMs: 20, pollIntervalMs: 5 })).toEqual(
      { status: 'timeout' },
    );
  });

  it('reports a malformed payload as unreadable', async () => {
    expect(await awaitRconCommandResult({ get: async () => '{' }, 'r1', { timeoutMs: 20 })).toEqual(
      { status: 'unreadable' },
    );
    expect(
      await awaitRconCommandResult({ get: async () => '{"ok":true}' }, 'r1', { timeoutMs: 20 }),
    ).toEqual({ status: 'unreadable' });
  });

  it('treats a Redis fault as "not there yet"', async () => {
    const redis = {
      get: async () => {
        throw new Error('down');
      },
    };
    expect(await awaitRconCommandResult(redis, 'r1', { timeoutMs: 20, pollIntervalMs: 5 })).toEqual(
      { status: 'timeout' },
    );
  });
});

describe('dispatchRconCommand', () => {
  const resultJson = (requestId: string, fields: Record<string, unknown>) =>
    JSON.stringify({
      server_id: 's1',
      request_id: requestId,
      completed_at: '2026-10-17T10:00:00.000Z',
      duration_ms: 1,
      ...fields,
    });

  /** A fake worker: `answers[n]` is the result of the n-th queued command. */
  function fakeRedis(answers: Array<Record<string, unknown> | null>) {
    const stored = new Map<string, string>();
    const queued: Array<{ request_id: string; command: string }> = [];
    return {
      queued,
      async xadd(_key: string, ...args: string[]) {
        const request = JSON.parse(args[args.indexOf('request') + 1] ?? '{}');
        queued.push(request);
        const answer = answers[queued.length - 1];
        if (answer) {
          stored.set(
            `rcon:command-result:${request.request_id}`,
            resultJson(request.request_id, answer),
          );
        }
        return '1-0';
      },
      async get(key: string) {
        return stored.get(key) ?? null;
      },
    };
  }
  const kick = { command: 'AdminKick', args: ['76561198000000001', 'reason'] } as const;
  const fast = { requestId: 'req-1', waitMs: 20, pollIntervalMs: 2 };

  it('returns the classified outcome of an answered command without retrying', async () => {
    const redis = fakeRedis([{ ok: true, response: 'Could not find player 7' }]);

    const dispatch = await dispatchRconCommand(redis, 's1', kick, fast);

    expect(dispatch).toMatchObject({
      status: 'done',
      requestId: 'req-1',
      attempts: 1,
      outcome: { stage: 'replied', verdict: 'rejected', code: 'player_not_found' },
    });
    expect(summarizeRconDispatch(dispatch)).toBe('rejected');
    expect(redis.queued).toHaveLength(1);
  });

  it('retries a command dropped before the game under a derived id and reports the retry', async () => {
    const redis = fakeRedis([
      { ok: false, error: 'stale' },
      { ok: true, response: '' },
    ]);

    const dispatch = await dispatchRconCommand(redis, 's1', kick, fast);

    expect(redis.queued.map((request) => request.request_id)).toEqual(['req-1', 'req-1#1']);
    expect(dispatch).toMatchObject({ status: 'done', requestId: 'req-1#1', attempts: 2 });
    expect(summarizeRconDispatch(dispatch)).toBe('replied');
  });

  it('gives up after the retry budget and reports not_sent', async () => {
    const redis = fakeRedis([
      { ok: false, error: 'rcon not connected' },
      { ok: false, error: 'rcon not connected' },
    ]);

    const dispatch = await dispatchRconCommand(redis, 's1', kick, fast);

    expect(redis.queued).toHaveLength(2);
    expect(summarizeRconDispatch(dispatch)).toBe('not_sent');
  });

  it('never re-sends a command that may have reached the game', async () => {
    const redis = fakeRedis([{ ok: false, error: 'rcon exec timeout: AdminKick 1 x' }]);

    const dispatch = await dispatchRconCommand(redis, 's1', kick, fast);

    expect(redis.queued).toHaveLength(1);
    expect(summarizeRconDispatch(dispatch)).toBe('indeterminate');
  });

  it('never retries a command that must not be repeated, even when it was dropped', async () => {
    const redis = fakeRedis([{ ok: false, error: 'stale' }]);

    const dispatch = await dispatchRconCommand(
      redis,
      's1',
      { command: 'AdminChangeLayer', args: ['Narva_RAAS_v1'] },
      fast,
    );

    expect(redis.queued).toHaveLength(1);
    expect(summarizeRconDispatch(dispatch)).toBe('not_sent');
  });

  it('does not retry a request the worker refused as invalid', async () => {
    const redis = fakeRedis([{ ok: false, error: 'AdminKick expects exactly two arguments' }]);

    await dispatchRconCommand(redis, 's1', kick, fast);

    expect(redis.queued).toHaveLength(1);
  });

  it('reports pending when no result appears in time, and enqueue_failed when Redis refuses', async () => {
    expect(
      summarizeRconDispatch(await dispatchRconCommand(fakeRedis([null]), 's1', kick, fast)),
    ).toBe('pending');
    const down = {
      xadd: async () => {
        throw new Error('redis down');
      },
      get: async () => null,
    };
    expect(await dispatchRconCommand(down, 's1', kick, fast)).toEqual({
      status: 'enqueue_failed',
      error: 'redis down',
    });
  });

  it('degrades to pending when the client cannot read results', async () => {
    const writeOnly = { xadd: async () => '1-0' };

    const dispatch = await dispatchRconCommand(writeOnly as never, 's1', kick, fast);

    expect(summarizeRconDispatch(dispatch)).toBe('pending');
  });

  it('uses a generated request id and the default wait when no options are given', async () => {
    const redis = fakeRedis([{ ok: true, response: '' }]);

    const dispatch = await dispatchRconCommand(redis, 's1', kick);

    expect(dispatch).toMatchObject({ status: 'done', attempts: 1 });
    expect(redis.queued[0]?.request_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('does not retry when the retry budget is zero', async () => {
    const redis = fakeRedis([{ ok: false, error: 'stale' }]);

    const dispatch = await dispatchRconCommand(redis, 's1', kick, { ...fast, maxRetries: 0 });

    expect(redis.queued).toHaveLength(1);
    expect(summarizeRconDispatch(dispatch)).toBe('not_sent');
  });

  it('reports enqueue_failed when the stream write throws', async () => {
    const redis = {
      async xadd(): Promise<string> {
        throw new Error('redis down');
      },
      async get(): Promise<string | null> {
        return null;
      },
    };

    const dispatch = await dispatchRconCommand(redis, 's1', kick, fast);

    expect(dispatch).toEqual({ status: 'enqueue_failed', error: 'redis down' });
    expect(summarizeRconDispatch(dispatch)).toBe('enqueue_failed');
  });

  it('reports pending when reading the result throws', async () => {
    const redis = {
      async xadd(): Promise<string> {
        return '1-0';
      },
      async get(): Promise<string | null> {
        throw new Error('redis read failed');
      },
    };

    const dispatch = await dispatchRconCommand(redis, 's1', kick, fast);

    expect(dispatch).toMatchObject({ status: 'pending', attempts: 1 });
    expect(summarizeRconDispatch(dispatch)).toBe('pending');
  });
});

describe('isRconDispatchUndelivered', () => {
  it.each([
    ['not_sent', true],
    ['rejected', true],
    ['enqueue_failed', true],
    ['replied', false],
    ['indeterminate', false],
    ['pending', false],
  ] as const)('reads a %s dispatch as undelivered: %s', (label, expected) => {
    expect(isRconDispatchUndelivered(label)).toBe(expected);
  });
});

describe('retryability of an undelivered dispatch', () => {
  const done = (outcome: RconOutcome): RconDispatchOutcome => ({
    status: 'done',
    requestId: 'r',
    attempts: 1,
    outcome,
  });

  it.each([
    ['a queue fault', { status: 'enqueue_failed', error: 'redis down' } as const, true],
    [
      'a command still waiting for its result',
      { status: 'pending', requestId: 'r', attempts: 1 } as const,
      false,
    ],
    ['a stale drop', done({ stage: 'not_sent', reason: 'stale' }), true],
    ['an expired drop', done({ stage: 'not_sent', reason: 'expired' }), true],
    ['an RCON client not connected', done({ stage: 'not_sent', reason: 'not_connected' }), true],
    ['an invalid request', done({ stage: 'not_sent', reason: 'invalid_request' }), false],
    [
      'a game rejection',
      done({
        stage: 'replied',
        reply: 'Unable to parse argument',
        verdict: 'rejected',
        code: 'bad_arguments',
      }),
      false,
    ],
  ])('reads %s as retryable: %s', (_name, dispatch, expected) => {
    expect(isRconDispatchRetryable(dispatch)).toBe(expected);
  });

  it('throws RconNotDeliveredError with the label and retryability for an undelivered command', () => {
    const dropped = done({ stage: 'not_sent', reason: 'not_connected' });

    expect(() => assertRconDispatchDelivered(dropped)).toThrow(RconNotDeliveredError);
    expect(() => assertRconDispatchDelivered(dropped)).toThrow(
      'rcon command not delivered: not_sent',
    );
    try {
      assertRconDispatchDelivered(done({ stage: 'not_sent', reason: 'invalid_request' }));
    } catch (err) {
      expect(err).toMatchObject({ label: 'not_sent', retryable: false });
    }
  });

  it.each([
    ['an unconfirmed reply', done({ stage: 'replied', reply: 'Warned', verdict: 'unknown' })],
    ['an indeterminate command', done({ stage: 'indeterminate', reason: 'exec_timeout' })],
    ['a pending command', { status: 'pending', requestId: 'r', attempts: 1 } as const],
  ])('does not throw for %s', (_name, dispatch) => {
    expect(() => assertRconDispatchDelivered(dispatch)).not.toThrow();
  });
});
