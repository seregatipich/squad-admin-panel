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
    serverName: 'Alpha',
    name: 'Nightly restart',
    taskType: 'restart',
    params: {},
    scheduledAt: new Date('2026-07-11T10:00:00.000Z'),
    recurrence: null,
    lastExecutedAt: null,
    rotationIndex: 0,
    createdBy: null,
    createdAt: new Date('2026-07-01T00:00:00.000Z'),
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ScheduledTaskTickDeps> = {}): ScheduledTaskTickDeps {
  return {
    loadEnabledTasks: vi.fn().mockResolvedValue([]),
    isDepotUpdating: vi.fn().mockResolvedValue(false),
    sendRconCommand: vi.fn().mockResolvedValue(undefined),
    restartServer: vi.fn().mockResolvedValue(undefined),
    setLastExecutedAt: vi.fn().mockResolvedValue(undefined),
    advanceRotationIndex: vi.fn().mockResolvedValue(undefined),
    echoBroadcastToChat: vi.fn().mockResolvedValue(undefined),
    recordRun: vi.fn().mockResolvedValue(undefined),
    writeAuditEntry: vi.fn().mockResolvedValue(undefined),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  };
}

const AUTHOR_ID = '019f46a1-0000-7000-8000-0000000000aa';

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
      taskType: 'broadcast',
      params: { message: 'hi' },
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
      taskType: 'broadcast',
      params: { message: 'hi' },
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
    const entry = makeEntry({ taskType: 'restart', params: {} });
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
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith(entry.id, entry.scheduledAt);
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: entry.id, status: 'executed' }),
    );
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { kind: 'system', label: 'task-scheduler' },
        actionType: 'server.scheduled_task.execute',
        targetType: 'scheduled_task',
        targetId: entry.id,
      }),
    );
  });

  it('enqueues AdminSetNextLayer for a due set_next_layer task', async () => {
    const entry = makeEntry({ taskType: 'set_next_layer', params: { layer: 'Narva RAAS v1' } });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    await runScheduledTaskTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      { serverId: entry.serverId, command: 'AdminSetNextLayer', args: ['Narva RAAS v1'] },
      `scheduled-task:${entry.id}:2026-07-11T10:00:00.000Z`,
    );
    expect(deps.restartServer).not.toHaveBeenCalled();
  });

  it('enqueues AdminChangeLayer for a due change_layer task', async () => {
    const entry = makeEntry({ taskType: 'change_layer', params: { layer: 'Yehorivka RAAS v1' } });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    await runScheduledTaskTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      {
        serverId: entry.serverId,
        command: 'AdminChangeLayer',
        args: ['Yehorivka RAAS v1'],
      },
      expect.any(String),
    );
  });

  it('enqueues AdminBroadcast for a due broadcast task', async () => {
    const entry = makeEntry({
      taskType: 'broadcast',
      params: { message: 'Server restarting soon' },
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    await runScheduledTaskTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      {
        serverId: entry.serverId,
        command: 'AdminBroadcast',
        args: ['Server restarting soon'],
      },
      expect.any(String),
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
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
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
    const entry = makeEntry({ taskType: 'restart' });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      isDepotUpdating: vi.fn().mockResolvedValue(true),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 1, failed: 0 });
    expect(deps.restartServer).not.toHaveBeenCalled();
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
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

  it('records a failed run and does not advance the cursor when dispatch throws, so it retries next tick', async () => {
    const entry = makeEntry({ taskType: 'set_next_layer', params: { layer: 'Narva RAAS v1' } });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      sendRconCommand: vi.fn().mockRejectedValue(new Error('redis unavailable')),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0, failed: 1 });
    expect(deps.setLastExecutedAt).not.toHaveBeenCalled();
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: entry.id, status: 'failed' }),
    );
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'scheduled_task.dispatch_failed', severity: 'error' }),
    );
  });

  it('advances the cursor past a permanent dispatch failure so it does not retry forever (#1016)', async () => {
    const entry = makeEntry({ taskType: 'restart' });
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

  it('records a failed run for a layer task missing its layer param', async () => {
    const entry = makeEntry({ taskType: 'change_layer', params: {} });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0, failed: 1 });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: entry.id, status: 'failed' }),
    );
  });

  it('fires a recurring task across two consecutive ticks and not again on a third with no new occurrence', async () => {
    let entry = makeEntry({
      taskType: 'broadcast',
      params: { message: 'tick' },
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

  it('rotates a multi-message broadcast across occurrences, dispatching [0],[1],[2] and advancing 1→2→0', async () => {
    const messages = ['first', 'second', 'third'];
    async function tickAt(rotationIndex: number) {
      const entry = makeEntry({
        taskType: 'broadcast',
        params: { messages },
        scheduledAt: null,
        recurrence: '0 10 * * 6',
        rotationIndex,
        createdBy: AUTHOR_ID,
        lastExecutedAt: null,
      });
      const deps = makeDeps({
        now: new Date('2026-07-11T10:05:00.000Z'),
        loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      });
      const result = await runScheduledTaskTick(deps);
      expect(result.executed).toBe(1);
      return deps;
    }

    const d0 = await tickAt(0);
    expect(d0.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminBroadcast', args: ['first'] }),
      expect.any(String),
    );
    expect(d0.advanceRotationIndex).toHaveBeenCalledWith(expect.any(String), 1);

    const d1 = await tickAt(1);
    expect(d1.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ args: ['second'] }),
      expect.any(String),
    );
    expect(d1.advanceRotationIndex).toHaveBeenCalledWith(expect.any(String), 2);

    const d2 = await tickAt(2);
    expect(d2.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ args: ['third'] }),
      expect.any(String),
    );
    expect(d2.advanceRotationIndex).toHaveBeenCalledWith(expect.any(String), 0);
  });

  it('substitutes {server} with the name of the server the task runs on (#640)', async () => {
    const entry = makeEntry({
      taskType: 'broadcast',
      serverName: 'Bravo',
      params: { messages: ['Welcome to {server}! Rules: {server}'] },
      createdBy: AUTHOR_ID,
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    await runScheduledTaskTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ args: ['Welcome to Bravo! Rules: Bravo'] }),
      expect.any(String),
    );
  });

  it('dispatches a legacy single-message broadcast but never advances the rotation cursor', async () => {
    const entry = makeEntry({
      taskType: 'broadcast',
      params: { message: 'only one' },
      createdBy: AUTHOR_ID,
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    await runScheduledTaskTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminBroadcast', args: ['only one'] }),
      expect.any(String),
    );
    expect(deps.advanceRotationIndex).not.toHaveBeenCalled();
  });

  it('echoes a successful broadcast to chat exactly once with the resolved text', async () => {
    const entry = makeEntry({
      taskType: 'broadcast',
      params: { messages: ['alpha', 'beta'] },
      rotationIndex: 1,
      createdBy: AUTHOR_ID,
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    await runScheduledTaskTick(deps);

    expect(deps.echoBroadcastToChat).toHaveBeenCalledTimes(1);
    expect(deps.echoBroadcastToChat).toHaveBeenCalledWith({
      serverId: entry.serverId,
      authorPlayerId: AUTHOR_ID,
      message: 'beta',
      sentAt: new Date('2026-07-11T10:00:05.000Z'),
    });
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'executed',
        detail: expect.objectContaining({ message: 'beta', echo: 'sent' }),
      }),
    );
  });

  it('does not echo to chat for restart or layer tasks', async () => {
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([
        makeEntry({ taskType: 'restart', createdBy: AUTHOR_ID }),
        makeEntry({
          taskType: 'set_next_layer',
          params: { layer: 'Narva RAAS v1' },
          createdBy: AUTHOR_ID,
        }),
      ]),
    });

    await runScheduledTaskTick(deps);

    expect(deps.echoBroadcastToChat).not.toHaveBeenCalled();
  });

  it('skips the chat echo and records skipped_no_author when the task has no creator', async () => {
    const entry = makeEntry({
      taskType: 'broadcast',
      params: { messages: ['x', 'y'] },
      createdBy: null,
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result.executed).toBe(1);
    expect(deps.echoBroadcastToChat).not.toHaveBeenCalled();
    // The rotation still advances even without an echo.
    expect(deps.advanceRotationIndex).toHaveBeenCalledWith(expect.any(String), 1);
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'executed',
        detail: expect.objectContaining({ echo: 'skipped_no_author' }),
      }),
    );
  });

  it('records a failed run and does not advance the cursor for an empty message list', async () => {
    const emptyList = makeEntry({
      taskType: 'broadcast',
      params: { messages: [] },
      createdBy: AUTHOR_ID,
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([emptyList]),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 0, skippedDepotUpdate: 0, failed: 1 });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.advanceRotationIndex).not.toHaveBeenCalled();
    expect(deps.echoBroadcastToChat).not.toHaveBeenCalled();
    expect(deps.recordRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
  });

  it('substitutes {server} per target and refuses a broadcast that still contains {player}', async () => {
    const withServer = makeEntry({
      taskType: 'broadcast',
      createdBy: AUTHOR_ID,
      params: { message: 'Welcome to {server}' },
      serverName: 'Deadline Training',
    });
    const withPlayer = makeEntry({
      id: '019f46a1-0000-7000-8000-000000000002',
      taskType: 'broadcast',
      params: { messages: ['{player}, do not claim vehicles on {server}'] },
      createdBy: AUTHOR_ID,
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([withServer, withPlayer]),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result.failed).toBe(1);
    expect(deps.sendRconCommand).toHaveBeenCalledTimes(1);
    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      {
        serverId: withServer.serverId,
        command: 'AdminBroadcast',
        args: ['Welcome to Deadline Training'],
      },
      expect.any(String),
    );
    expect(deps.advanceRotationIndex).not.toHaveBeenCalled();
    expect(deps.echoBroadcastToChat).toHaveBeenCalledTimes(1);
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', taskId: withPlayer.id }),
    );
  });

  it('records a failed run for a broadcast task with empty params', async () => {
    const entry = makeEntry({ taskType: 'broadcast', params: {}, createdBy: AUTHOR_ID });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result.failed).toBe(1);
    expect(deps.advanceRotationIndex).not.toHaveBeenCalled();
  });

  it('keeps a broadcast run executed even when the chat echo rejects after the RCON enqueue', async () => {
    const entry = makeEntry({
      taskType: 'broadcast',
      params: { messages: ['one', 'two'] },
      rotationIndex: 0,
      createdBy: AUTHOR_ID,
    });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
      echoBroadcastToChat: vi.fn().mockRejectedValue(new Error('chat insert failed')),
    });

    const result = await runScheduledTaskTick(deps);

    expect(result).toEqual({ executed: 1, skippedDepotUpdate: 0, failed: 0 });
    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ args: ['one'] }),
      expect.any(String),
    );
    expect(deps.setLastExecutedAt).toHaveBeenCalled();
    expect(deps.advanceRotationIndex).toHaveBeenCalledWith(expect.any(String), 1);
    expect(deps.recordRun).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'executed',
        detail: expect.objectContaining({ echo: 'failed' }),
      }),
    );
  });
});

describe('runScheduledTaskTick failure isolation and retry limits (#1015, #1016)', () => {
  it('keeps processing later tasks when bookkeeping after a successful dispatch throws (#1015)', async () => {
    const first = makeEntry({ id: 'task-a', taskType: 'set_next_layer', params: { layer: 'A' } });
    const second = makeEntry({ id: 'task-b', taskType: 'set_next_layer', params: { layer: 'B' } });
    const deps = makeDeps({
      now: new Date('2026-07-11T10:00:05.000Z'),
      loadEnabledTasks: vi.fn().mockResolvedValue([first, second]),
      recordRun: vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined),
    });

    const result = await runScheduledTaskTick(deps);

    expect(deps.sendRconCommand).toHaveBeenCalledTimes(2);
    expect(deps.setLastExecutedAt).toHaveBeenCalledWith('task-b', second.scheduledAt);
    expect(result.executed).toBe(1);
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'scheduled_task.bookkeeping_failed', severity: 'error' }),
    );
  });

  it('backs off a transiently failing task instead of retrying on every tick (#1016)', async () => {
    const entry = makeEntry({ taskType: 'set_next_layer', params: { layer: 'A' } });
    const retries = new Map();
    const sendRconCommand = vi.fn().mockRejectedValue(new Error('redis unavailable'));
    const base = new Date('2026-07-11T10:00:05.000Z').getTime();
    const tickAt = (offsetMs: number) =>
      runScheduledTaskTick(
        makeDeps({
          now: new Date(base + offsetMs),
          loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
          sendRconCommand,
          retries,
        }),
      );

    await tickAt(0);
    await tickAt(30_000);
    expect(sendRconCommand).toHaveBeenCalledTimes(1);
    await tickAt(65_000);
    expect(sendRconCommand).toHaveBeenCalledTimes(2);
  });

  it('gives up on an occurrence after the attempt cap and advances the cursor (#1016)', async () => {
    const entry = makeEntry({ taskType: 'set_next_layer', params: { layer: 'A' } });
    const retries = new Map();
    const base = new Date('2026-07-11T10:00:05.000Z').getTime();
    let setLast = vi.fn();
    for (let attempt = 0; attempt < 5; attempt++) {
      setLast = vi.fn().mockResolvedValue(undefined);
      await runScheduledTaskTick(
        makeDeps({
          now: new Date(base + attempt * 3_600_000),
          loadEnabledTasks: vi.fn().mockResolvedValue([entry]),
          sendRconCommand: vi.fn().mockRejectedValue(new Error('boom')),
          setLastExecutedAt: setLast,
          retries,
        }),
      );
    }
    expect(setLast).toHaveBeenCalledWith(entry.id, entry.scheduledAt);
  });

  it('re-dispatches an occurrence whose cursor write failed under the same request id', async () => {
    const entry = makeEntry({ taskType: 'change_layer', params: { layer: 'Narva RAAS v1' } });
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
    expect(vi.mocked(deps.sendRconCommand).mock.calls.map(([, id]) => id)).toEqual([
      requestId,
      requestId,
    ]);
  });

  it('re-dispatches a restart whose cursor write failed under the same request id', async () => {
    const entry = makeEntry({ taskType: 'restart' });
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
      taskType: 'restart',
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
