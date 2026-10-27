import type { EventEnvelope } from '@squad/shared-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = vi.hoisted(() => ({
  altBan: vi.fn(),
  bannedName: vi.fn(),
  bannedIp: vi.fn(),
  externalBan: vi.fn(),
  ledgerBan: vi.fn(),
  vipWarn: vi.fn(),
}));

const banObserved = vi.hoisted(() => vi.fn());

vi.mock('../../src/log-ingest/ban-observation/store.js', () => ({
  handleBanObserved: banObserved,
}));
vi.mock('../../src/log-ingest/alt-ban/store.js', () => ({ handleAltBanConnect: handlers.altBan }));
vi.mock('../../src/log-ingest/banname/store.js', () => ({
  handleBannedNameEvent: handlers.bannedName,
}));
vi.mock('../../src/log-ingest/banip/store.js', () => ({
  handleBannedIpConnect: handlers.bannedIp,
}));
vi.mock('../../src/log-ingest/external-ban/store.js', () => ({
  handleExternalBanConnect: handlers.externalBan,
}));
vi.mock('../../src/log-ingest/ledger-ban/store.js', () => ({
  handleLedgerBanConnect: handlers.ledgerBan,
}));
vi.mock('../../src/log-ingest/vip-expiry/warn.js', () => ({
  handleVipExpiryWarnConnect: handlers.vipWarn,
}));

import { enforceOnNewEvent } from '../../src/log-ingest/connect-enforcement.js';
import { persistIsNewEvent } from '../../src/log-ingest/event-store.js';
import { WorkTracker } from '../../src/log-ingest/work-tracker.js';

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
  for (const handler of [...Object.values(handlers), banObserved])
    handler.mockReset().mockResolvedValue(undefined);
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

  it('registers every handler it starts with the work tracker, so shutdown can wait for them', async () => {
    const tracker = new WorkTracker();
    let finish: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      finish = resolve;
    });
    for (const handler of Object.values(handlers)) handler.mockReturnValue(slow);

    await enforceOnNewEvent(
      { ...makeDeps(), track: (work) => tracker.track(work) },
      SERVER_ID,
      envelope('player.connected'),
      Promise.resolve(true),
    );

    expect(tracker.size).toBe(Object.keys(handlers).length);
    finish();
    await expect(tracker.drain(1_000)).resolves.toBe(true);
  });

  it('registers a ban observation with the work tracker', async () => {
    const tracker = new WorkTracker();
    banObserved.mockReturnValue(new Promise(() => undefined));

    await enforceOnNewEvent(
      { ...makeDeps(), track: (work) => tracker.track(work) },
      SERVER_ID,
      envelope('ban.observed'),
      Promise.resolve(true),
    );

    expect(tracker.size).toBe(1);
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

  it('links a new ban.observed to the ledger and runs no connect handler', async () => {
    const event = envelope('ban.observed');
    await enforceOnNewEvent(makeDeps(), SERVER_ID, event, Promise.resolve(true));

    expect(banObserved).toHaveBeenCalledWith(expect.anything(), { serverId: SERVER_ID, event });
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
  });

  it('does not link a replayed ban.observed again', async () => {
    await enforceOnNewEvent(
      makeDeps(),
      SERVER_ID,
      envelope('ban.observed'),
      Promise.resolve(false),
    );

    expect(banObserved).not.toHaveBeenCalled();
  });

  it('runs no handler for a ban.join_refused: the refused player never connects', async () => {
    await enforceOnNewEvent(
      makeDeps(),
      SERVER_ID,
      envelope('ban.join_refused'),
      Promise.resolve(true),
    );

    expect(banObserved).not.toHaveBeenCalled();
    for (const handler of Object.values(handlers)) expect(handler).not.toHaveBeenCalled();
  });

  it('logs a failing ban observation handler', async () => {
    const deps = makeDeps();
    banObserved.mockRejectedValue(new Error('ledger down'));

    await enforceOnNewEvent(deps, SERVER_ID, envelope('ban.observed'), Promise.resolve(true));

    await vi.waitFor(() =>
      expect(deps.log.error).toHaveBeenCalledWith(
        { err: 'ledger down' },
        'ban observation handling failed',
      ),
    );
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

  it('logs a failing ledger-ban handler without blocking the others', async () => {
    const deps = makeDeps();
    handlers.ledgerBan.mockRejectedValue(new Error('ledger down'));

    await enforceOnNewEvent(deps, SERVER_ID, envelope('player.connected'), Promise.resolve(true));
    await vi.waitFor(() =>
      expect(deps.log.error).toHaveBeenCalledWith(
        { err: 'ledger down' },
        'ledger-ban handling failed',
      ),
    );

    expect(handlers.externalBan).toHaveBeenCalledTimes(1);
    expect(handlers.vipWarn).toHaveBeenCalledTimes(1);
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
