import type { EventEnvelope } from '@squad/shared-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findConfirmedAltLinks: vi.fn(),
  raiseAltBanAlert: vi.fn(),
  persistEventEnvelope: vi.fn(),
  publish: vi.fn(),
}));

vi.mock('@squad/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/db')>()),
  findConfirmedAltLinks: mocks.findConfirmedAltLinks,
  raiseAltBanAlert: mocks.raiseAltBanAlert,
}));
vi.mock('../../src/log-ingest/event-store.js', () => ({
  persistEventEnvelope: mocks.persistEventEnvelope,
}));
vi.mock('../../src/log-ingest/publish.js', () => ({ publish: mocks.publish }));

import { handleAltBanConnect } from '../../src/log-ingest/alt-ban/store.js';

const SERVER_ID = '00000000-0000-7000-8000-000000002501';
const CONNECTING_ID = '00000000-0000-7000-8000-000000002502';
const BANNED_ID = '00000000-0000-7000-8000-000000002503';

/** A query builder whose every step returns itself and which resolves to `rows` when awaited. */
function query(rows: unknown[]) {
  const builder = Promise.resolve(rows) as Promise<unknown[]> & Record<string, unknown>;
  for (const step of ['from', 'where', 'limit']) builder[step] = () => builder;
  return builder;
}

function makeDb() {
  const answers = [[{ id: CONNECTING_ID }], [{ playerId: BANNED_ID }]];
  return { select: () => query(answers.shift() ?? []) } as never;
}

function makeRedis() {
  const keys = new Map<string, string>();
  return {
    keys,
    set: vi.fn(async (key: string) => {
      if (keys.has(key)) return null;
      keys.set(key, '1');
      return 'OK';
    }),
    del: vi.fn(async (key: string) => (keys.delete(key) ? 1 : 0)),
  };
}

function connectEvent(): EventEnvelope {
  return {
    event_id: '00000000-0000-7000-8000-000000002504',
    version: 1,
    type: 'player.connected',
    server_id: SERVER_ID,
    ts: new Date().toISOString(),
    actor: null,
    correlation_id: null,
    payload: { steam_id64: '76561198125000002', eos_id: null, name: 'Alt', ip: null },
  };
}

beforeEach(() => {
  mocks.findConfirmedAltLinks.mockReset().mockResolvedValue([{ linkedPlayerId: BANNED_ID }]);
  mocks.raiseAltBanAlert.mockReset().mockResolvedValue(1);
  mocks.persistEventEnvelope.mockReset().mockResolvedValue({ inserted: true });
  mocks.publish.mockReset().mockResolvedValue(undefined);
});

describe('handleAltBanConnect cooldown', () => {
  // Regression: the cooldown used to be claimed before the signal was stored,
  // so a failure while raising it silenced the player's next connects for the
  // whole 10-minute window.
  it('releases the cooldown when the signal could not be raised, so the next connect retries', async () => {
    const redis = makeRedis();
    mocks.raiseAltBanAlert.mockRejectedValueOnce(new Error('alert insert failed'));

    await expect(handleAltBanConnect(makeDb(), redis as never, connectEvent())).rejects.toThrow(
      'alert insert failed',
    );
    expect(redis.del).toHaveBeenCalledWith(`altban:cooldown:${CONNECTING_ID}`);

    const retry = await handleAltBanConnect(makeDb(), redis as never, connectEvent());
    expect(retry).toMatchObject({ outcome: 'detected', connectingPlayerId: CONNECTING_ID });
  });

  it('keeps the cooldown after a signal that went out', async () => {
    const redis = makeRedis();

    const first = await handleAltBanConnect(makeDb(), redis as never, connectEvent());
    const second = await handleAltBanConnect(makeDb(), redis as never, connectEvent());

    expect(first).toMatchObject({ outcome: 'detected' });
    expect(second).toEqual({ outcome: 'cooldown', connectingPlayerId: CONNECTING_ID });
    expect(redis.del).not.toHaveBeenCalled();
  });

  it('still reports the original failure when releasing the cooldown fails too', async () => {
    const redis = makeRedis();
    redis.del.mockRejectedValue(new Error('redis down'));
    mocks.persistEventEnvelope.mockRejectedValueOnce(new Error('events insert failed'));

    await expect(handleAltBanConnect(makeDb(), redis as never, connectEvent())).rejects.toThrow(
      'events insert failed',
    );
  });
});
