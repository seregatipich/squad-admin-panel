import type { EventEnvelope } from '@squad/shared-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = vi.hoisted(() => ({
  altBan: vi.fn(),
  bannedName: vi.fn(),
  bannedIp: vi.fn(),
  externalBan: vi.fn(),
  vipWarn: vi.fn(),
}));

vi.mock('../src/alt-ban/store.js', () => ({ handleAltBanConnect: handlers.altBan }));
vi.mock('../src/banname/store.js', () => ({ handleBannedNameEvent: handlers.bannedName }));
vi.mock('../src/banip/store.js', () => ({ handleBannedIpConnect: handlers.bannedIp }));
vi.mock('../src/external-ban/store.js', () => ({ handleExternalBanConnect: handlers.externalBan }));
vi.mock('../src/vip-expiry/warn.js', () => ({ handleVipExpiryWarnConnect: handlers.vipWarn }));

import { enforceOnNewEvent } from '../src/connect-enforcement.js';
import { persistIsNewEvent } from '../src/event-store.js';

const SERVER_ID = '00000000-0000-7000-8000-000000000301';

function envelope(type: string): EventEnvelope {
  return {
    event_id: '00000000-0000-7000-8000-000000000302',
    version: 1,
    type,
    server_id: SERVER_ID,
    ts: '2026-07-07T19:00:00.000Z',
    actor: { kind: 'system', id: null },
    correlation_id: null,
    payload: { name: 'Replayed', steam_id64: '76561198000000001', eos_id: null, ip: null },
  } as EventEnvelope;
}

function makeDeps() {
  return {
    db: {} as never,
    redis: {} as never,
    log: { error: vi.fn() },
    bannedNameCache: {} as never,
    bannedIpCache: {} as never,
    externalBanCache: {} as never,
  };
}

function dbInsertingRows(rows: unknown[] | Error) {
  const returning =
    rows instanceof Error ? vi.fn().mockRejectedValue(rows) : vi.fn().mockResolvedValue(rows);
  return {
    insert: () => ({ values: () => ({ onConflictDoNothing: () => ({ returning }) }) }),
  } as never;
}

beforeEach(() => {
  for (const handler of Object.values(handlers)) handler.mockReset().mockResolvedValue(undefined);
});

describe('persistIsNewEvent', () => {
  it('is true for an envelope stored now', async () => {
    const onError = vi.fn();
    const db = dbInsertingRows([{ eventId: 'x' }]);

    await expect(persistIsNewEvent(db, envelope('player.connected'), onError)).resolves.toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });

  it('is false for a replayed envelope the events table already holds', async () => {
    const db = dbInsertingRows([]);

    await expect(persistIsNewEvent(db, envelope('player.connected'), vi.fn())).resolves.toBe(false);
  });

  it('fails open and reports the error when the insert throws', async () => {
    const onError = vi.fn();
    const db = dbInsertingRows(new Error('events insert failed'));

    await expect(persistIsNewEvent(db, envelope('player.connected'), onError)).resolves.toBe(true);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'events insert failed' }),
    );
  });
});

describe('enforceOnNewEvent', () => {
  it('runs every connect handler for a new player.connected', async () => {
    await enforceOnNewEvent(
      makeDeps(),
      SERVER_ID,
      envelope('player.connected'),
      Promise.resolve(true),
    );

    for (const handler of Object.values(handlers)) expect(handler).toHaveBeenCalledTimes(1);
  });

  it('runs no handler for a replayed player.connected (kick, ledger row and counters stay untouched)', async () => {
    await enforceOnNewEvent(
      makeDeps(),
      SERVER_ID,
      envelope('player.connected'),
      Promise.resolve(false),
    );

    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
  });

  it('runs only the banned-name check for a new player.name_changed', async () => {
    await enforceOnNewEvent(
      makeDeps(),
      SERVER_ID,
      envelope('player.name_changed'),
      Promise.resolve(true),
    );

    expect(handlers.bannedName).toHaveBeenCalledTimes(1);
    expect(handlers.altBan).not.toHaveBeenCalled();
    expect(handlers.bannedIp).not.toHaveBeenCalled();
    expect(handlers.externalBan).not.toHaveBeenCalled();
    expect(handlers.vipWarn).not.toHaveBeenCalled();
  });

  it('skips a replayed player.name_changed', async () => {
    await enforceOnNewEvent(
      makeDeps(),
      SERVER_ID,
      envelope('player.name_changed'),
      Promise.resolve(false),
    );

    expect(handlers.bannedName).not.toHaveBeenCalled();
  });

  it('ignores other event kinds', async () => {
    await enforceOnNewEvent(
      makeDeps(),
      SERVER_ID,
      envelope('match.started'),
      Promise.resolve(true),
    );

    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
  });

  it('logs a failing handler without blocking the others', async () => {
    const deps = makeDeps();
    handlers.bannedIp.mockRejectedValue(new Error('banip down'));

    await enforceOnNewEvent(deps, SERVER_ID, envelope('player.connected'), Promise.resolve(true));
    await vi.waitFor(() =>
      expect(deps.log.error).toHaveBeenCalledWith({ err: 'banip down' }, 'banip handling failed'),
    );

    expect(handlers.externalBan).toHaveBeenCalledTimes(1);
    expect(handlers.vipWarn).toHaveBeenCalledTimes(1);
  });
});
