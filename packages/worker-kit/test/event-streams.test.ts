import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';
import {
  discoverEventStreams,
  ensureConsumerGroup,
  parseStreamEnvelope,
  scanStreams,
} from '../src/event-streams.js';

const ENVELOPE = {
  event_id: '11111111-1111-1111-1111-111111111111',
  version: 1,
  type: 'server.crashed',
  server_id: null,
  ts: '2026-07-14T00:00:00.000Z',
  actor: null,
  correlation_id: null,
  payload: { pid: null, reason: 'test', exit_code: 1 },
};

describe('parseStreamEnvelope', () => {
  it('parses a valid envelope field pair', () => {
    const parsed = parseStreamEnvelope(['envelope', JSON.stringify(ENVELOPE)]);
    expect(parsed?.event_id).toBe(ENVELOPE.event_id);
  });

  it('returns null when the envelope field is missing', () => {
    expect(parseStreamEnvelope(['other', 'value'])).toBeNull();
  });

  it('returns null on invalid JSON', () => {
    expect(parseStreamEnvelope(['envelope', '{not json'])).toBeNull();
  });

  it('returns null when the JSON does not match the envelope schema', () => {
    expect(parseStreamEnvelope(['envelope', JSON.stringify({ foo: 'bar' })])).toBeNull();
  });
});

describe('ensureConsumerGroup', () => {
  function redisWith(xgroup: ReturnType<typeof vi.fn>): Redis {
    return { xgroup } as unknown as Redis;
  }

  it('creates the group at the tail by default', async () => {
    const xgroup = vi.fn().mockResolvedValue('OK');
    await ensureConsumerGroup(redisWith(xgroup), 'events:global', 'discord:v1');
    expect(xgroup).toHaveBeenCalledWith('CREATE', 'events:global', 'discord:v1', '$', 'MKSTREAM');
  });

  it('creates the group at the head when asked to', async () => {
    const xgroup = vi.fn().mockResolvedValue('OK');
    await ensureConsumerGroup(redisWith(xgroup), 'events:global', 'discord:v1', '0');
    expect(xgroup).toHaveBeenCalledWith('CREATE', 'events:global', 'discord:v1', '0', 'MKSTREAM');
  });

  it('treats an existing group as success', async () => {
    const xgroup = vi
      .fn()
      .mockRejectedValue(new Error('BUSYGROUP Consumer Group name already exists'));
    await expect(
      ensureConsumerGroup(redisWith(xgroup), 'events:global', 'discord:v1'),
    ).resolves.toBeUndefined();
  });

  it('rethrows any other Redis error', async () => {
    const xgroup = vi.fn().mockRejectedValue(new Error('NOAUTH Authentication required'));
    await expect(
      ensureConsumerGroup(redisWith(xgroup), 'events:global', 'discord:v1'),
    ).rejects.toThrow('NOAUTH');
  });
});

describe('discoverEventStreams', () => {
  it('always lists the global stream, even when no server stream exists', async () => {
    const scan = vi.fn().mockResolvedValue(['0', []]);
    await expect(discoverEventStreams({ scan } as unknown as Redis)).resolves.toEqual([
      'events:global',
    ]);
  });

  it('follows the SCAN cursor and keeps only live per-server streams', async () => {
    const scan = vi
      .fn()
      .mockResolvedValueOnce(['17', ['events:server:aaa', 'events:server:aaa:shadow']])
      .mockResolvedValueOnce(['0', ['events:server:bbb', 'events:server:']]);
    const streams = await discoverEventStreams({ scan } as unknown as Redis);
    expect(streams).toEqual(['events:global', 'events:server:aaa', 'events:server:bbb']);
    expect(scan).toHaveBeenNthCalledWith(1, '0', 'MATCH', 'events:server:*', 'COUNT', 100);
    expect(scan).toHaveBeenNthCalledWith(2, '17', 'MATCH', 'events:server:*', 'COUNT', 100);
  });
});

describe('scanStreams', () => {
  it('returns every key of every SCAN page by default', async () => {
    const scan = vi
      .fn()
      .mockResolvedValueOnce(['9', ['rcon:chat:a']])
      .mockResolvedValueOnce(['0', ['rcon:chat:b']]);
    await expect(scanStreams({ scan } as unknown as Redis, 'rcon:chat:*')).resolves.toEqual([
      'rcon:chat:a',
      'rcon:chat:b',
    ]);
  });

  it('keeps only the keys the filter accepts', async () => {
    const scan = vi.fn().mockResolvedValue(['0', ['rcon:chat:a', 'rcon:chat:a:shadow']]);
    await expect(
      scanStreams({ scan } as unknown as Redis, 'rcon:chat:*', (key) => !key.endsWith(':shadow')),
    ).resolves.toEqual(['rcon:chat:a']);
  });
});
