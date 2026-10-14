import { describe, expect, it, vi } from 'vitest';
import {
  type RotationScheduleEntry,
  type RotationScheduleTickDeps,
  resolveDueRotationSchedule,
  rotationScheduleRequestId,
  runRotationScheduleTick,
} from '../../src/scheduler/rotation-schedule-tick.js';

function makeEntry(overrides: Partial<RotationScheduleEntry> = {}): RotationScheduleEntry {
  return {
    id: '019f7800-0000-7000-8000-000000000001',
    serverId: '019f7800-0000-7000-8000-000000000002',
    scheduledAt: new Date('2026-07-13T10:00:00.000Z'),
    layer: 'Yehorivka RAAS v11',
    mode: 'set_next',
    lastExecutedAt: null,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<RotationScheduleTickDeps> = {}): RotationScheduleTickDeps {
  return {
    loadEnabledEntries: vi.fn().mockResolvedValue([]),
    isDepotUpdating: vi.fn().mockResolvedValue(false),
    sendRconCommand: vi.fn().mockResolvedValue(undefined),
    setLastExecutedAt: vi.fn().mockResolvedValue(undefined),
    writeAuditEntry: vi.fn().mockResolvedValue(undefined),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  };
}

describe('resolveDueRotationSchedule', () => {
  it('returns a due one-off occurrence once the scheduled time has passed', () => {
    const entry = makeEntry();
    expect(resolveDueRotationSchedule(entry, new Date('2026-07-13T10:01:00.000Z'))).toEqual(
      entry.scheduledAt,
    );
  });

  it('does not repeat an executed entry or fire one early', () => {
    const entry = makeEntry();
    expect(resolveDueRotationSchedule(entry, new Date('2026-07-13T09:59:00.000Z'))).toBeNull();
    expect(
      resolveDueRotationSchedule(
        { ...entry, lastExecutedAt: entry.scheduledAt },
        new Date('2026-07-13T12:00:00.000Z'),
      ),
    ).toBeNull();
  });
});

describe('runRotationScheduleTick', () => {
  it('queues AdminSetNextLayer and audits successful execution', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
    });

    await expect(runRotationScheduleTick(deps)).resolves.toEqual({
      executed: 1,
      skippedDepotUpdate: 0,
    });
    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      { serverId: entry.serverId, command: 'AdminSetNextLayer', args: [entry.layer] },
      `rotation-schedule:${entry.id}:2026-07-13T10:00:00.000Z`,
    );
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(entry.id, entry.scheduledAt);
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'server.rotation_schedule.execute' }),
    );
  });

  it('uses AdminChangeLayer for force_change entries', async () => {
    const entry = makeEntry({ mode: 'force_change' });
    const deps = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
    });

    await runRotationScheduleTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminChangeLayer' }),
      expect.any(String),
    );
  });

  it('skips a one-off entry more than 15 minutes late instead of firing it (#1004)', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      // 20 minutes after scheduledAt — as if the worker was down and just recovered.
      now: new Date('2026-07-13T10:20:00.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
    });

    await expect(runRotationScheduleTick(deps)).resolves.toEqual({
      executed: 0,
      skippedDepotUpdate: 0,
    });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    // The cursor still advances, so the entry does not retry forever.
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(entry.id, entry.scheduledAt);
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'server.rotation_schedule.skip_expired' }),
    );
  });

  it('still fires an entry inside the 15-minute lateness window', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-13T10:14:00.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
    });

    await expect(runRotationScheduleTick(deps)).resolves.toEqual({
      executed: 1,
      skippedDepotUpdate: 0,
    });
    expect(deps.sendRconCommand).toHaveBeenCalled();
  });

  it('emits rotation_schedule.run_ok only when an entry was executed or skipped', async () => {
    const idle = makeDeps({ loadEnabledEntries: vi.fn().mockResolvedValue([]) });
    await runRotationScheduleTick(idle);
    expect(idle.diag.emit).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'rotation_schedule.run_ok' }),
    );

    const busy = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([makeEntry()]),
    });
    await runRotationScheduleTick(busy);
    expect(busy.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'rotation_schedule.run_ok', severity: 'info' }),
    );
  });

  it('does not advance a schedule while a depot update is active', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      isDepotUpdating: vi.fn().mockResolvedValue(true),
    });

    await expect(runRotationScheduleTick(deps)).resolves.toEqual({
      executed: 0,
      skippedDepotUpdate: 1,
    });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'server.rotation_schedule.skip_depot_update' }),
    );
  });

  it('audits a depot-update skip once per occurrence across ticks', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      isDepotUpdating: vi.fn().mockResolvedValue(true),
      auditedDepotSkips: new Set<string>(),
    });

    await runRotationScheduleTick(deps);
    const second = await runRotationScheduleTick(deps);

    expect(second.skippedDepotUpdate).toBe(1);
    expect(deps.writeAuditEntry).toHaveBeenCalledTimes(1);
  });

  it('reads the depot flag once per tick however many entries are due', async () => {
    const entries = [makeEntry(), makeEntry({ id: '019f7800-0000-7000-8000-000000000003' })];
    const deps = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue(entries),
    });

    await runRotationScheduleTick(deps);

    expect(deps.isDepotUpdating).toHaveBeenCalledTimes(1);
    expect(deps.sendRconCommand).toHaveBeenCalledTimes(2);
  });

  it('re-sends an occurrence whose cursor write failed under the same request id, without stopping later entries', async () => {
    const first = makeEntry({ mode: 'force_change' });
    const second = makeEntry({ id: '019f7800-0000-7000-8000-000000000003' });
    const deps = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([first, second]),
      setLastExecutedAt: vi
        .fn()
        .mockRejectedValueOnce(new Error('connection reset'))
        .mockResolvedValue(undefined),
    });

    await expect(runRotationScheduleTick(deps)).resolves.toEqual({
      executed: 1,
      skippedDepotUpdate: 0,
    });
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(second.id, second.scheduledAt);
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'rotation_schedule.entry_failed' }),
    );

    vi.mocked(deps.loadEnabledEntries).mockResolvedValue([first]);
    await runRotationScheduleTick(deps);

    const firstRequestIds = vi
      .mocked(deps.sendRconCommand)
      .mock.calls.filter(([input]) => input.command === 'AdminChangeLayer')
      .map(([, requestId]) => requestId);
    expect(firstRequestIds).toEqual([
      rotationScheduleRequestId(first.id, first.scheduledAt),
      rotationScheduleRequestId(first.id, first.scheduledAt),
    ]);
  });

  // regression: failures were rendered with String(error), which gave
  // 'Error: connection reset' in the message and the err payload.
  it('reports a failure with its message alone, not prefixed by the error name', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      setLastExecutedAt: vi.fn().mockRejectedValue(new Error('connection reset')),
    });

    await runRotationScheduleTick(deps);

    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'rotation_schedule.entry_failed',
        message: `rotation_schedule ${entry.id} failed: connection reset`,
        payload: expect.objectContaining({ err: 'connection reset' }),
      }),
    );
  });

  it('reports an enqueue failure and a failing entry load with their messages alone', async () => {
    const entry = makeEntry();
    const enqueueFailure = makeDeps({
      now: new Date('2026-07-13T10:00:05.000Z'),
      loadEnabledEntries: vi.fn().mockResolvedValue([entry]),
      sendRconCommand: vi.fn().mockRejectedValue(new Error('redis down')),
    });
    await runRotationScheduleTick(enqueueFailure);
    expect(enqueueFailure.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'rotation_schedule.rcon_failed',
        message: `rotation_schedule ${entry.id} rcon enqueue failed: redis down`,
      }),
    );

    const loadFailure = makeDeps({
      loadEnabledEntries: vi.fn().mockRejectedValue(new Error('db down')),
    });
    await expect(runRotationScheduleTick(loadFailure)).rejects.toThrow('db down');
    expect(loadFailure.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'rotation_schedule.run_failed',
        message: 'rotation schedule tick failed: db down',
        payload: { err: 'db down' },
      }),
    );
  });
});
