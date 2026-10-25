import { describe, expect, it, vi } from 'vitest';
import {
  PermanentTaskDispatchError,
  resolveDueOccurrence,
  runScheduledTaskTick,
  type ScheduledTaskEntry,
  type ScheduledTaskTickDeps,
  scheduledTaskRequestId,
} from '../../src/scheduler/scheduled-task-tick.js';

function makeEntry(overrides: Partial<ScheduledTaskEntry> = {}): ScheduledTaskEntry {
  return {
    id: '019f46a1-0000-7000-8000-000000000001',
    serverId: '019f46a1-0000-7000-8000-000000000099',
    scheduledAt: new Date('2026-07-11T10:00:00.000Z'),
    recurrence: null,
    lastExecutedAt: null,
    createdAt: new Date('2026-07-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ScheduledTaskTickDeps> = {}): ScheduledTaskTickDeps {
  return {
    loadEnabledTasks: vi.fn().mockResolvedValue([]),
    isDepotUpdating: vi.fn().mockResolvedValue(false),
    restartServer: vi.fn().mockResolvedValue(undefined),
    setLastExecutedAt: vi.fn().mockResolvedValue(undefined),
    recordRun: vi.fn().mockResolvedValue(undefined),
    writeAuditEntry: vi.fn().mockResolvedValue(undefined),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  };
}

describe('resolveDueOccurrence', () => {
  it('is due for a one-off task once scheduled_at <= now and never executed', () => {
    const entry = makeEntry({ scheduledAt: new Date('2026-07-11T10:00:00.000Z') });
    expect(resolveDueOccurrence(entry, new Date('2026-07-11T10:00:01.000Z'))).toEqual(
      entry.scheduledAt,
    );
  });

  it('is not due for a one-off task before scheduled_at', () => {
    const entry = makeEntry({ scheduledAt: new Date('2026-07-11T10:00:00.000Z') });
    expect(resolveDueOccurrence(entry, new Date('2026-07-11T09:59:00.000Z'))).toBeNull();
  });

  it('is never due again for a one-off task once last_executed_at is set', () => {
    const entry = makeEntry({
      scheduledAt: new Date('2026-07-11T10:00:00.000Z'),
      lastExecutedAt: new Date('2026-07-11T10:00:00.000Z'),
    });
    expect(resolveDueOccurrence(entry, new Date('2026-07-12T10:00:00.000Z'))).toBeNull();
  });

  it('fires a recurring task for a cron occurrence after last_executed_at', () => {
    const entry = makeEntry({
      scheduledAt: null,
      recurrence: '0 10 * * 6',
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      lastExecutedAt: null,
    });
    expect(resolveDueOccurrence(entry, new Date('2026-07-11T10:05:00.000Z'))).toEqual(
      new Date('2026-07-11T10:00:00.000Z'),
    );
  });

  it('does not re-fire the same recurring occurrence once the cursor is advanced past it', () => {
    const entry = makeEntry({
      scheduledAt: null,
      recurrence: '0 10 * * 6',
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      lastExecutedAt: new Date('2026-07-11T10:00:00.000Z'),
    });
    expect(resolveDueOccurrence(entry, new Date('2026-07-11T10:30:00.000Z'))).toBeNull();
  });

  it('is never due for a task with neither scheduled_at nor recurrence', () => {
    const entry = makeEntry({ scheduledAt: null, recurrence: null });
    expect(resolveDueOccurrence(entry, new Date('2030-01-01T00:00:00.000Z'))).toBeNull();
  });
});

describe('runScheduledTaskTick', () => {
  it('restarts the server for a due restart task, records an executed run, and sets last_executed_at', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 1, skippedDepotUpdate: 0, failed: 0 });
    expect(deps.restartServer).toHaveBeenCalledWith(
      entry.serverId,
      scheduledTaskRequestId(entry.id, entry.scheduledAt as Date),
    );
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(entry.id, entry.scheduledAt);
    expect(deps.recordRun).toHaveBeenCalledWith({
      taskId: entry.id,
      executedAt: new Date('2026-07-11T10:00:05.000Z'),
      status: 'executed',
      detail: {
        occurrence: '2026-07-11T10:00:00.000Z',
        task_type: 'restart',
        command: 'restart',
      },
    });
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { kind: 'system', label: 'task-scheduler' },
        actionType: 'server.scheduled_task.execute',
        targetType: 'scheduled_task',
        targetId: entry.id,
      }),
    );
  });

  it('leaves a not-yet-due task untouched', async () => {
    const entry = makeEntry({ scheduledAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T09:00:00.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0, failed: 0 });
    expect(deps.restartServer).not.toHaveBeenCalled();
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
    expect(deps.recordRun).not.toHaveBeenCalled();
    expect(deps.diag.emit).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'scheduled_task.run_ok' }),
    );
  });

  it('emits scheduled_task.run_ok when a task was executed', async () => {
    const entry = makeEntry({ scheduledAt: new Date('2026-07-11T10:00:00.000Z') });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    await runScheduledTaskTick(deps);

    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'scheduled_task.run_ok', severity: 'info' }),
    );
  });

  it('skips a due task (without advancing the cursor) and records skipped_depot_update when depot:updating is set', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      isDepotUpdating: vi.fn().mockResolvedValue(true),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 1, failed: 0 });
    expect(deps.restartServer).not.toHaveBeenCalled();
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: entry.id, status: 'skipped_depot_update' }),
    );
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: 'server.scheduled_task.skip_depot_update',
        targetId: entry.id,
      }),
    );
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'scheduled_task.skipped_depot_update', severity: 'warn' }),
    );
  });

  it('records a failed run and does not advance the cursor when the restart throws, so it retries next tick', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      restartServer: vi.fn().mockRejectedValue(new Error('bridge unavailable')),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0, failed: 1 });
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: entry.id,
        status: 'failed',
        detail: expect.objectContaining({ error: 'bridge unavailable', permanent: false }),
      }),
    );
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'scheduled_task.dispatch_failed', severity: 'error' }),
    );
  });

  it('advances the cursor past a permanent dispatch failure so it does not retry forever (#1016)', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      restartServer: vi
        .fn()
        .mockRejectedValue(new PermanentTaskDispatchError('server is external')),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0, failed: 1 });
    // Unlike a transient failure, the cursor DOES advance past a permanent one.
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(entry.id, entry.scheduledAt);
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: entry.id,
        status: 'failed',
        detail: expect.objectContaining({ permanent: true }),
      }),
    );
  });

  it('fires a recurring task across two consecutive ticks and not again on a third with no new occurrence', async () => {
    let entry = makeEntry({
      scheduledAt: null,
      recurrence: '*/2 * * * *',
      createdAt: new Date('2026-07-11T09:55:00.000Z'),
      lastExecutedAt: null,
    });
    const setLastExecutedAt = vi.fn(async (_id: string, executedAt: Date) => {
      entry = { ...entry, lastExecutedAt: executedAt };
    });

    const result1 = await runScheduledTaskTick(
      makeDeps({
        now: new Date('2026-07-11T10:00:00.000Z'),
        loadEnabledTasks: vi.fn().mockImplementation(async () => [entry]),
        setLastExecutedAt,
      }),
    );
    expect(result1.executed).toBe(1);
    expect(entry.lastExecutedAt).toEqual(new Date('2026-07-11T10:00:00.000Z'));

    const result2 = await runScheduledTaskTick(
      makeDeps({
        now: new Date('2026-07-11T10:02:00.000Z'),
        loadEnabledTasks: vi.fn().mockImplementation(async () => [entry]),
        setLastExecutedAt,
      }),
    );
    expect(result2.executed).toBe(1);
    expect(entry.lastExecutedAt).toEqual(new Date('2026-07-11T10:02:00.000Z'));

    const result3 = await runScheduledTaskTick(
      makeDeps({
        now: new Date('2026-07-11T10:02:00.000Z'),
        loadEnabledTasks: vi.fn().mockImplementation(async () => [entry]),
        setLastExecutedAt,
      }),
    );
    expect(result3.executed).toBe(0);
  });
});

describe('runScheduledTaskTick failure isolation and retry limits (#1015, #1016)', () => {
  it('keeps processing later tasks when bookkeeping after a successful dispatch throws (#1015)', async () => {
    const first = makeEntry({ id: 'task-a' });
    const second = makeEntry({ id: 'task-b' });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([first, second]),
      recordRun: vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined),
    });

    const result = await runScheduledTaskTick(deps);

    expect(deps.restartServer).toHaveBeenCalledTimes(2);
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith('task-b', second.scheduledAt);
    expect(result.executed).toBe(1);
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'scheduled_task.bookkeeping_failed', severity: 'error' }),
    );
  });

  it('backs off a transiently failing task instead of retrying on every tick (#1016)', async () => {
    const entry = makeEntry();
    const retries = new Map();
    const restartServer = vi.fn().mockRejectedValue(new Error('bridge unavailable'));
    const base = new Date('2026-07-11T10:00:05.000Z').getTime();
    const tickAt = (offsetMs: number) =>
      runScheduledTaskTick(
        makeDeps({
          now: new Date(base + offsetMs),
          loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
          restartServer,
          retries,
        }),
      );

    await tickAt(0);
    await tickAt(30_000);
    expect(restartServer).toHaveBeenCalledTimes(1);
    await tickAt(65_000);
    expect(restartServer).toHaveBeenCalledTimes(2);
  });

  it('gives up on an occurrence after the attempt cap and advances the cursor (#1016)', async () => {
    const entry = makeEntry();
    const retries = new Map();
    const base = new Date('2026-07-11T10:00:05.000Z').getTime();
    let setLast = vi.fn();
    for (let attempt = 0; attempt < 5; attempt++) {
      setLast = vi.fn().mockResolvedValue(undefined);
      await runScheduledTaskTick(
        makeDeps({
          now: new Date(base + attempt * 3_600_000),
          loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
          restartServer: vi.fn().mockRejectedValue(new Error('boom')),
          setLastExecutedAt: setLast,
          retries,
        }),
      );
    }
    expect(setLast).toHaveBeenCalledWith(entry.id, entry.scheduledAt);
  });

  it('re-dispatches a restart whose cursor write failed under the same request id', async () => {
    const entry = makeEntry();
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      setLastExecutedAt: vi
        .fn()
        .mockRejectedValueOnce(new Error('connection reset'))
        .mockResolvedValue(undefined),
    });

    await runScheduledTaskTick(deps);
    await runScheduledTaskTick(deps);

    const requestId = scheduledTaskRequestId(entry.id, new Date('2026-07-11T10:00:00.000Z'));
    expect(vi.mocked(deps.restartServer).mock.calls).toEqual([
      [entry.serverId, requestId],
      [entry.serverId, requestId],
    ]);
  });

  it('gives each cron occurrence of a restart task its own request id', async () => {
    const entry = makeEntry({
      scheduledAt: null,
      recurrence: '0 * * * *',
      createdAt: new Date('2026-07-11T08:30:00.000Z'),
    });
    const deps = makeDeps({
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      setLastExecutedAt: vi.fn().mockRejectedValue(new Error('cursor down')),
    });

    await runScheduledTaskTick({ ...deps, now: new Date('2026-07-11T10:00:05.000Z') });
    await runScheduledTaskTick({ ...deps, now: new Date('2026-07-11T11:00:05.000Z') });

    const ids = vi.mocked(deps.restartServer).mock.calls.map(([, id]) => id);
    expect(ids).toEqual([
      scheduledTaskRequestId(entry.id, new Date('2026-07-11T10:00:00.000Z')),
      scheduledTaskRequestId(entry.id, new Date('2026-07-11T11:00:00.000Z')),
    ]);
  });
});
