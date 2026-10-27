import { describe, expect, it, vi } from 'vitest';
import {
  enqueueRconCommand,
  RCON_COMMAND_GROUP,
  RCON_COMMAND_RESULT_PREFIX,
  RCON_COMMAND_SOURCE_FIELD,
  RCON_COMMAND_SOURCE_MAX_LENGTH,
  RCON_COMMAND_STREAM_MAXLEN,
  RCON_COMMAND_STREAM_PREFIX,
  RCON_OPERATOR_COMMANDS,
  rconCommandDoneKey,
  rconCommandRequestSchema,
  rconCommandResultKey,
  rconCommandResultSchema,
  rconCommandStream,
} from '../src/rcon-commands.js';

describe('rcon command contract', () => {
  it('defines the worker stream, group and result keys', () => {
    expect(RCON_COMMAND_STREAM_PREFIX).toBe('rcon:commands:');
    expect(RCON_COMMAND_GROUP).toBe('worker-rcon:commands:v1');
    expect(RCON_COMMAND_RESULT_PREFIX).toBe('rcon:command-result:');
    expect(rconCommandStream('srv-1')).toBe('rcon:commands:srv-1');
    expect(rconCommandResultKey('req-1')).toBe('rcon:command-result:req-1');
  });

  it('keeps the long-lived done marker apart from the short-lived result key', () => {
    expect(rconCommandDoneKey('req-1')).toBe('rcon:command-done:req-1');
    expect(rconCommandDoneKey('req-1')).not.toBe(rconCommandResultKey('req-1'));
  });

  it('allows only the whitelisted operator command names', () => {
    expect(RCON_OPERATOR_COMMANDS).toEqual([
      'AdminBan',
      'AdminBroadcast',
      'AdminChangeLayer',
      'AdminEndMatch',
      'AdminKick',
      'AdminReloadServerConfig',
      'AdminSetNextLayer',
      'AdminWarn',
    ]);
    expect(
      rconCommandRequestSchema.safeParse({
        request_id: 'req-1',
        command: 'AdminKick',
        args: ['76561198000000001', 'Banned nickname'],
      }).success,
    ).toBe(true);
    expect(
      rconCommandRequestSchema.safeParse({
        request_id: 'req-1',
        command: 'AdminChangeLayer',
        args: ['Yehorivka_RAAS_v1'],
      }).success,
    ).toBe(true);
    expect(
      rconCommandRequestSchema.safeParse({
        request_id: 'req-1',
        command: 'AdminSetNextLayer',
        args: ['Yehorivka_RAAS_v1'],
      }).success,
    ).toBe(true);
    expect(
      rconCommandRequestSchema.safeParse({
        request_id: 'req-1',
        command: 'AdminBan',
        args: ['76561198000000001', '0', 'Cheating'],
      }).success,
    ).toBe(true);
    expect(
      rconCommandRequestSchema.safeParse({
        request_id: 'req-1',
        command: 'AdminNuke',
        args: ['76561198000000001'],
      }).success,
    ).toBe(false);
  });

  it('validates request and result payloads used between API and worker', () => {
    expect(
      rconCommandRequestSchema.parse({
        request_id: 'req-1',
        command: 'AdminBroadcast',
        args: ['Server restart in 15 seconds'],
        actor_player_id: '76561198000000001',
        enqueued_at: '2026-07-07T12:00:00.000Z',
      }),
    ).toMatchObject({ command: 'AdminBroadcast' });

    expect(
      rconCommandResultSchema.parse({
        ok: true,
        server_id: 'srv-1',
        request_id: 'req-1',
        command: 'AdminBroadcast',
        response: 'sent',
        completed_at: '2026-07-07T12:00:01.000Z',
        duration_ms: 42,
      }),
    ).toMatchObject({ ok: true, response: 'sent' });
  });

  it('bounds the argument count and length of a queued request (#1184)', () => {
    const base = { request_id: 'req-1', command: 'AdminBroadcast' };
    expect(rconCommandRequestSchema.safeParse({ ...base, args: ['x'.repeat(1024)] }).success).toBe(
      true,
    );
    expect(rconCommandRequestSchema.safeParse({ ...base, args: ['x'.repeat(1025)] }).success).toBe(
      false,
    );
    expect(rconCommandRequestSchema.safeParse({ ...base, args: Array(9).fill('a') }).success).toBe(
      false,
    );
  });
});

describe('enqueueRconCommand', () => {
  const xadd = vi.fn().mockResolvedValue('1-0');

  it('writes the validated request to the server stream with the capped XADD form', async () => {
    xadd.mockClear();

    await enqueueRconCommand(
      { xadd },
      'srv-1',
      { command: 'AdminKick', args: ['76561198000000001', 'Banned'], actorPlayerId: 'player-1' },
      'req-fixed',
    );

    expect(xadd).toHaveBeenCalledTimes(1);
    const [stream, maxlen, approximate, cap, id, field, payload] = xadd.mock.calls[0] ?? [];
    expect([stream, maxlen, approximate, cap, id, field]).toEqual([
      'rcon:commands:srv-1',
      'MAXLEN',
      '~',
      String(RCON_COMMAND_STREAM_MAXLEN),
      '*',
      'request',
    ]);
    expect(RCON_COMMAND_STREAM_MAXLEN).toBe(500);
    expect(JSON.parse(payload)).toEqual({
      request_id: 'req-fixed',
      command: 'AdminKick',
      args: ['76561198000000001', 'Banned'],
      actor_player_id: 'player-1',
      enqueued_at: expect.any(String),
    });
    expect(rconCommandRequestSchema.safeParse(JSON.parse(payload)).success).toBe(true);
  });

  it('writes the source next to the request, outside the strict request JSON (#185)', async () => {
    xadd.mockClear();

    await enqueueRconCommand(
      { xadd },
      'srv-1',
      { command: 'AdminEndMatch', args: [], source: 'worker:clan-guard' },
      'req-fixed',
    );

    const args = xadd.mock.calls[0] ?? [];
    expect(args.slice(-2)).toEqual([RCON_COMMAND_SOURCE_FIELD, 'worker:clan-guard']);
    expect(JSON.parse(args[6])).not.toHaveProperty('source');
  });

  it('cuts an overlong source and leaves the field out when none is named', async () => {
    xadd.mockClear();

    await enqueueRconCommand(
      { xadd },
      'srv-1',
      { command: 'AdminEndMatch', args: [], source: 'x'.repeat(500) },
      'req-a',
    );
    await enqueueRconCommand({ xadd }, 'srv-1', { command: 'AdminEndMatch', args: [] }, 'req-b');

    expect((xadd.mock.calls[0] ?? []).at(-1)).toHaveLength(RCON_COMMAND_SOURCE_MAX_LENGTH);
    expect(xadd.mock.calls[1]).not.toContain(RCON_COMMAND_SOURCE_FIELD);
  });

  it('attributes an automated command to nobody and generates a request id', async () => {
    xadd.mockClear();

    await enqueueRconCommand({ xadd }, 'srv-1', { command: 'AdminReloadServerConfig', args: [] });

    const request = JSON.parse(xadd.mock.calls[0]?.[6]);
    expect(request.actor_player_id).toBeNull();
    expect(request.request_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('refuses arguments that exceed the schema bounds without touching Redis', async () => {
    xadd.mockClear();

    await expect(
      enqueueRconCommand({ xadd }, 'srv-1', { command: 'AdminWarn', args: ['x'.repeat(1025)] }),
    ).rejects.toThrow();
    expect(xadd).not.toHaveBeenCalled();
  });

  it('propagates a Redis failure to the caller', async () => {
    xadd.mockRejectedValueOnce(new Error('redis down'));

    await expect(
      enqueueRconCommand({ xadd }, 'srv-1', { command: 'AdminEndMatch', args: [] }),
    ).rejects.toThrow('redis down');
  });
});
