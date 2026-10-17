import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CombatBatcher } from '../../src/log-ingest/combat/batcher.js';
import { summarizeDrops } from '../../src/log-ingest/combat/drop-summary.js';
import type { CombatLine } from '../../src/log-ingest/combat/store.js';

function line(tick: number): CombatLine {
  return { type: 'combat', command: { tick } as never };
}

const ticks = (lines: CombatLine[]) =>
  lines.map((l) => (l.command as unknown as { tick: number }).tick);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('CombatBatcher', () => {
  it('flushes once maxWaitMs after the first line, with everything that arrived meanwhile', async () => {
    const flush = vi.fn(async (_lines: CombatLine[]) => undefined);
    const batcher = new CombatBatcher({
      flush,
      onDrop: vi.fn(),
      onFlushError: vi.fn(),
      maxWaitMs: 200,
    });

    batcher.add(line(1));
    await vi.advanceTimersByTimeAsync(150);
    batcher.add(line(2));
    await vi.advanceTimersByTimeAsync(49);
    expect(flush).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(flush).toHaveBeenCalledTimes(1);
    expect(ticks(flush.mock.calls[0]?.[0] ?? [])).toEqual([1, 2]);
  });

  it('flushes at once when maxBatch lines are waiting', async () => {
    const flush = vi.fn(async (_lines: CombatLine[]) => undefined);
    const batcher = new CombatBatcher({
      flush,
      onDrop: vi.fn(),
      onFlushError: vi.fn(),
      maxBatch: 3,
      maxWaitMs: 10_000,
    });

    batcher.add(line(1));
    batcher.add(line(2));
    expect(flush).not.toHaveBeenCalled();
    batcher.add(line(3));
    await vi.advanceTimersByTimeAsync(0);

    expect(flush).toHaveBeenCalledTimes(1);
    expect(ticks(flush.mock.calls[0]?.[0] ?? [])).toEqual([1, 2, 3]);
  });

  it('writes batches one at a time, in arrival order', async () => {
    const order: string[] = [];
    let releaseFirst: () => void = () => undefined;
    const flush = vi.fn(async (lines: CombatLine[]) => {
      order.push(`start ${ticks(lines).join(',')}`);
      if (ticks(lines)[0] === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      order.push(`end ${ticks(lines).join(',')}`);
    });
    const batcher = new CombatBatcher({
      flush,
      onDrop: vi.fn(),
      onFlushError: vi.fn(),
      maxBatch: 2,
    });

    batcher.add(line(1));
    batcher.add(line(2));
    batcher.add(line(3));
    batcher.add(line(4));
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['start 1,2']);
    releaseFirst();
    await vi.advanceTimersByTimeAsync(0);

    expect(order).toEqual(['start 1,2', 'end 1,2', 'start 3,4', 'end 3,4']);
  });

  it('resolves the promise of a line once its batch is written', async () => {
    let finish: () => void = () => undefined;
    const flush = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const batcher = new CombatBatcher({ flush, onDrop: vi.fn(), onFlushError: vi.fn() });
    const settled = vi.fn();

    batcher.add(line(1)).then(settled);
    await vi.advanceTimersByTimeAsync(200);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    finish();
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('drops lines beyond maxQueued, reports each drop and does not queue them', async () => {
    const onDrop = vi.fn();
    const flush = vi.fn(async (_lines: CombatLine[]) => undefined);
    const batcher = new CombatBatcher({
      flush,
      onDrop,
      onFlushError: vi.fn(),
      maxQueued: 3,
      maxBatch: 100,
    });

    for (let tick = 1; tick <= 5; tick++) batcher.add(line(tick));
    await vi.advanceTimersByTimeAsync(200);

    expect(onDrop).toHaveBeenCalledTimes(2);
    expect(onDrop).toHaveBeenCalledWith(3);
    expect(ticks(flush.mock.calls[0]?.[0] ?? [])).toEqual([1, 2, 3]);
    expect(batcher.queuedLines).toBe(0);
  });

  it('sheds damage lines first and keeps wound and death lines until maxQueued (#190)', async () => {
    const onDrop = vi.fn();
    const flush = vi.fn(async (_lines: CombatLine[]) => undefined);
    const batcher = new CombatBatcher({
      flush,
      onDrop,
      onFlushError: vi.fn(),
      maxQueued: 4,
      maxQueuedDamage: 2,
      maxBatch: 100,
    });
    const of = (kind: string, tick: number): CombatLine => ({
      type: 'combat',
      command: { kind, tick } as never,
    });

    batcher.add(of('combat_damage', 1));
    batcher.add(of('combat_damage', 2));
    batcher.add(of('combat_damage', 3));
    batcher.add(of('combat_wound', 4));
    batcher.add(of('combat_death', 5));
    batcher.add(of('combat_death', 6));
    batcher.add(of('combat_death', 7));
    await vi.advanceTimersByTimeAsync(200);

    expect(ticks(flush.mock.calls[0]?.[0] ?? [])).toEqual([1, 2, 4, 5]);
    expect(onDrop).toHaveBeenCalledTimes(3);
  });

  it('accepts new lines again once a queued batch has started its write', async () => {
    const flush = vi.fn(() => new Promise<void>(() => undefined));
    const onDrop = vi.fn();
    const batcher = new CombatBatcher({ flush, onDrop, onFlushError: vi.fn(), maxQueued: 2 });

    batcher.add(line(1));
    batcher.add(line(2));
    await vi.advanceTimersByTimeAsync(200);
    expect(batcher.queuedLines).toBe(0);
    batcher.add(line(3));

    expect(onDrop).not.toHaveBeenCalled();
    expect(batcher.queuedLines).toBe(1);
  });

  it('reports a failing flush and carries on with the next batch', async () => {
    const onFlushError = vi.fn();
    const flush = vi
      .fn<(lines: CombatLine[]) => Promise<void>>()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValue(undefined);
    const batcher = new CombatBatcher({ flush, onDrop: vi.fn(), onFlushError, maxBatch: 1 });
    const settled = vi.fn();

    batcher.add(line(1)).then(settled);
    batcher.add(line(2));
    await vi.advanceTimersByTimeAsync(0);

    expect(onFlushError).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(settled).toHaveBeenCalledTimes(1);
  });
});

describe('summarizeDrops', () => {
  it('reports one summary per window, however many items were dropped', async () => {
    const report = vi.fn();
    const onDrop = summarizeDrops(report, 10_000);

    for (let queued = 500; queued < 1500; queued++) onDrop(500);
    expect(report).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith({ dropped: 1000, queued: 500 });
  });

  it('starts a new window with its own count after reporting', async () => {
    const report = vi.fn();
    const onDrop = summarizeDrops(report, 1000);

    onDrop(500);
    onDrop(500);
    await vi.advanceTimersByTimeAsync(1000);
    onDrop(400);
    await vi.advanceTimersByTimeAsync(1000);

    expect(report.mock.calls).toEqual([
      [{ dropped: 2, queued: 500 }],
      [{ dropped: 1, queued: 400 }],
    ]);
  });

  it('reports nothing when nothing was dropped', async () => {
    const report = vi.fn();
    summarizeDrops(report, 1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(report).not.toHaveBeenCalled();
  });
});
