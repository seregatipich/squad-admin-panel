import { describe, expect, it, vi } from 'vitest';
import {
  resolveDueOccurrence,
  resolveNotificationOccurrence,
  runSeedScheduleTick,
  type SeedScheduleEntry,
  type SeedScheduleTickDeps,
  seedScheduleRequestId,
} from '../src/seed-schedule-tick.js';

function makeEntry(overrides: Partial<SeedScheduleEntry> = {}): SeedScheduleEntry {
  return {
    id: '019f46a1-0000-7000-8000-000000000001',
    serverId: '019f46a1-0000-7000-8000-000000000099',
    startsAt: new Date('2026-07-11T10:00:00.000Z'),
    seedLayer: 'Sumari Seed v1',
    broadcastText: null,
    notifyMinutesBefore: 0,
    recurrence: null,
    lastExecutedAt: null,
    createdAt: new Date('2026-07-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeDeps(overrides: Partial<SeedScheduleTickDeps> = {}): SeedScheduleTickDeps {
  return {
    loadEnabledEntries: vi.fn().mockResolvedValue([]),
    isDepotUpdating: vi.fn().mockResolvedValue(false),
    getSeedingLiveness: vi.fn().mockResolvedValue('unknown'),
    sendRconCommand: vi.fn().mockResolvedValue(undefined),
    setLastExecutedAt: vi.fn().mockResolvedValue(undefined),
    writeAuditEntry: vi.fn().mockResolvedValue(undefined),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  };
}

describe('resolveDueOccurrence', () => {
  it('is due for a one-off entry once starts_at <= now and never executed', () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    expect(resolveDueOccurrence(entry, new Date('2026-07-11T10:00:01.000Z'))).toEqual(
      entry.startsAt,
    );
  });

  it('is not due for a one-off entry before starts_at', () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    expect(resolveDueOccurrence(entry, new Date('2026-07-11T09:59:00.000Z'))).toBeNull();
  });

  it('is never due again for a one-off entry once last_executed_at is set', () => {
    const entry = makeEntry({
      startsAt: new Date('2026-07-11T10:00:00.000Z'),
      lastExecutedAt: new Date('2026-07-11T10:00:00.000Z'),
    });
    expect(resolveDueOccurrence(entry, new Date('2026-07-12T10:00:00.000Z'))).toBeNull();
  });

  it('is not due for a disabled/not-yet-due recurring entry outside its window', () => {
    const entry = makeEntry({
      recurrence: '0 10 * * 6', // every Saturday 10:00 UTC
      createdAt: new Date('2026-07-10T00:00:00.000Z'),
    });
    // 2026-07-11 10:00 UTC is a Saturday, but "now" is before it.
    expect(resolveDueOccurrence(entry, new Date('2026-07-11T09:00:00.000Z'))).toBeNull();
  });

  it('fires a recurring entry for a cron occurrence after last_executed_at', () => {
    const entry = makeEntry({
      recurrence: '0 10 * * 6',
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      lastExecutedAt: null,
    });
    const occurrence = resolveDueOccurrence(entry, new Date('2026-07-11T10:05:00.000Z'));
    expect(occurrence).toEqual(new Date('2026-07-11T10:00:00.000Z'));
  });

  it('does not re-fire the same recurring occurrence once last_executed_at is advanced past it', () => {
    const entry = makeEntry({
      recurrence: '0 10 * * 6',
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      lastExecutedAt: new Date('2026-07-11T10:00:00.000Z'),
    });
    expect(resolveDueOccurrence(entry, new Date('2026-07-11T10:30:00.000Z'))).toBeNull();
  });

  it('resolves a one-off occurrence inside its notification lead-time window', () => {
    const entry = makeEntry({
      startsAt: new Date('2026-07-11T10:00:00.000Z'),
      notifyMinutesBefore: 30,
    });
    expect(resolveNotificationOccurrence(entry, new Date('2026-07-11T09:30:00.000Z'))).toEqual(
      entry.startsAt,
    );
    expect(resolveNotificationOccurrence(entry, new Date('2026-07-11T09:29:00.000Z'))).toBeNull();
  });
});

describe('runSeedScheduleTick', () => {
  it('fires AdminSetNextLayer for a due one-off entry when the server is live, and sets last_executed_at', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      getSeedingLiveness: vi.fn().mockResolvedValue('live'),
    });

    const result = await runSeedScheduleTick(deps);

    expect(result).toEqual({ executed: 1, skippedDepotUpdate: 0 });
    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      { serverId: entry.serverId, command: 'AdminSetNextLayer', args: [entry.seedLayer] },
      `seed-schedule:${entry.id}:2026-07-11T10:00:00.000Z:layer`,
    );
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(entry.id, entry.startsAt);
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { kind: 'system', label: 'seed-scheduler' },
        actionType: 'server.seed_schedule.execute',
        targetType: 'seed_schedule',
        targetId: entry.id,
      }),
    );
  });

  it('fires AdminChangeLayer when the server state is seeding', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      getSeedingLiveness: vi.fn().mockResolvedValue('seeding'),
    });

    await runSeedScheduleTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminChangeLayer' }),
      expect.any(String),
    );
  });

  it('fires AdminChangeLayer when the server state is unknown (no SEED-1 redis key yet)', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      getSeedingLiveness: vi.fn().mockResolvedValue('unknown'),
    });

    await runSeedScheduleTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminChangeLayer' }),
      expect.any(String),
    );
  });

  it('also sends AdminBroadcast when broadcast_text is set', async () => {
    const entry = makeEntry({
      startsAt: new Date('2026-07-11T10:00:00.000Z'),
      broadcastText: 'Заходим сидить!',
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      getSeedingLiveness: vi.fn().mockResolvedValue('live'),
    });

    await runSeedScheduleTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledTimes(2);
    expect(deps.sendRconCommand).toHaveBeenNthCalledWith(
      2,
      { serverId: entry.serverId, command: 'AdminBroadcast', args: [entry.broadcastText] },
      `seed-schedule:${entry.id}:2026-07-11T10:00:00.000Z:broadcast`,
    );
  });

  it('fires a recurring entry across two consecutive ticks for two consecutive matching cron occurrences, and not again on a third tick with no new occurrence', async () => {
    let entry = makeEntry({
      recurrence: '*/2 * * * *',
      createdAt: new Date('2026-07-11T09:55:00.000Z'),
      lastExecutedAt: null,
    });
    const setLastExecutedAt = vi.fn(async (_id: string, executedAt: Date) => {
      entry = { ...entry, lastExecutedAt: executedAt };
    });

    const tick1Deps = makeDeps({
      now: new Date('2026-07-11T10:00:00.000Z'),
      loadEnabledEntries: vi.fn().mockImplementation(async () => [entry]),
      setLastExecutedAt,
    });
    const result1 = await runSeedScheduleTick(tick1Deps);
    expect(result1.executed).toBe(1);
    expect(entry.lastExecutedAt).toEqual(new Date('2026-07-11T10:00:00.000Z'));

    const tick2Deps = makeDeps({
      now: new Date('2026-07-11T10:02:00.000Z'),
      loadEnabledEntries: vi.fn().mockImplementation(async () => [entry]),
      setLastExecutedAt,
    });
    const result2 = await runSeedScheduleTick(tick2Deps);
    expect(result2.executed).toBe(1);
    expect(entry.lastExecutedAt).toEqual(new Date('2026-07-11T10:02:00.000Z'));

    // Third tick at the same "now" as tick2 — no new occurrence in the window.
    const tick3Deps = makeDeps({
      now: new Date('2026-07-11T10:02:00.000Z'),
      loadEnabledEntries: vi.fn().mockImplementation(async () => [entry]),
      setLastExecutedAt,
    });
    const result3 = await runSeedScheduleTick(tick3Deps);
    expect(result3.executed).toBe(0);
  });

  it('leaves a not-yet-due entry untouched', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T09:00:00.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
    });

    const result = await runSeedScheduleTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0 });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
    expect(deps.diag.emit).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'seed_schedule.run_ok' }),
    );
  });

  it('emits seed_schedule.run_ok when an entry was executed', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
    });

    await runSeedScheduleTick(deps);

    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'seed_schedule.run_ok', severity: 'info' }),
    );
  });

  it('skips a due entry (without advancing last_executed_at) and audits the skip when depot:updating is set', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      isDepotUpdating: vi.fn().mockResolvedValue(true),
    });

    const result = await runSeedScheduleTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 1 });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { kind: 'system', label: 'seed-scheduler' },
        actionType: 'server.seed_schedule.skip_depot_update',
        targetId: entry.id,
      }),
    );
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'seed_schedule.skipped_depot_update', severity: 'warn' }),
    );
  });

  it('does not set last_executed_at when the RCON enqueue fails, so the occurrence retries next tick', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      sendRconCommand: vi.fn().mockRejectedValue(new Error('redis unavailable')),
    });

    const result = await runSeedScheduleTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0 });
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
    expect(deps.writeAuditEntry).not.toHaveBeenCalled();
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'seed_schedule.rcon_failed', severity: 'error' }),
    );
  });

  it('consumes the occurrence when only the broadcast fails, so the layer change is not re-sent', async () => {
    const entry = makeEntry({
      startsAt: new Date('2026-07-11T10:00:00.000Z'),
      broadcastText: 'Заходим сидить!',
    });
    const sendRconCommand = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('redis unavailable'));
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      sendRconCommand,
    });

    const result = await runSeedScheduleTick(deps);

    expect(result).toEqual({ executed: 1, skippedDepotUpdate: 0 });
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(entry.id, entry.startsAt);
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'seed_schedule.broadcast_failed', severity: 'error' }),
    );
  });

  it('skips one entry without aborting the tick when the liveness read fails', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      getSeedingLiveness: vi.fn().mockRejectedValue(new Error('redis down')),
    });

    await expect(runSeedScheduleTick(deps)).resolves.toEqual({
      executed: 0,
      skippedDepotUpdate: 0,
    });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
  });

  it('notifies before the scheduled occurrence without executing RCON early', async () => {
    const entry = makeEntry({
      startsAt: new Date('2026-07-11T10:00:00.000Z'),
      notifyMinutesBefore: 30,
    });
    const notifySeeders = vi.fn().mockResolvedValue(undefined);
    const deps = makeDeps({
      now: new Date('2026-07-11T09:45:00.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      notifySeeders,
    });

    const result = await runSeedScheduleTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0 });
    expect(notifySeeders).toHaveBeenCalledWith(entry, entry.startsAt);
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
  });

  it('re-sends an occurrence whose cursor write failed under the same request ids', async () => {
    const entry = makeEntry({
      startsAt: new Date('2026-07-11T10:00:00.000Z'),
      broadcastText: 'Сид!',
    });
    const other = makeEntry({
      id: '019f46a1-0000-7000-8000-000000000009',
      startsAt: new Date('2026-07-11T10:00:00.000Z'),
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry, other]),
      getSeedingLiveness: vi.fn().mockResolvedValue('seeding'),
      setLastExecutedAt: vi
        .fn()
        .mockRejectedValueOnce(new Error('connection reset'))
        .mockResolvedValue(undefined),
    });

    const first = await runSeedScheduleTick(deps);
    expect(first.executed).toBe(1);
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(other.id, other.startsAt);
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'seed_schedule.entry_failed' }),
    );

    vi.mocked(deps.loadEnabledEntries).mockResolvedValue([entry]);
    await runSeedScheduleTick(deps);

    const entryRequestIds = vi
      .mocked(deps.sendRconCommand)
      .mock.calls.map(([, requestId]) => requestId)
      .filter((requestId) => requestId.includes(entry.id));
    const layerId = seedScheduleRequestId(entry.id, entry.startsAt, 'layer');
    const broadcastId = seedScheduleRequestId(entry.id, entry.startsAt, 'broadcast');
    expect(entryRequestIds).toEqual([layerId, layerId, broadcastId]);
  });

  it('audits a depot-update skip once per occurrence across ticks', async () => {
    const entry = makeEntry({ startsAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      isDepotUpdating: vi.fn().mockResolvedValue(true),
      auditedDepotSkips: new Set<string>(),
    });

    await runSeedScheduleTick(deps);
    const second = await runSeedScheduleTick(deps);

    expect(second.skippedDepotUpdate).toBe(1);
    expect(deps.writeAuditEntry).toHaveBeenCalledTimes(1);
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
  });
});
