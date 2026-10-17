import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RCON_QUEUE_COMMANDS } from '../src/rcon-commands.js';
import {
  awaitRconCommandResult,
  classifyRconReply,
  classifyRconResult,
  RCON_COMMAND_REPEAT_POLICY,
  rconRetryRequestId,
} from '../src/rcon-outcome.js';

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

describe('classifyRconResult', () => {
  const failed = (error: string) => classifyRconResult({ ok: false, error });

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
