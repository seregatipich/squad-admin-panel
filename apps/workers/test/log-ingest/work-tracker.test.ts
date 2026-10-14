import { describe, expect, it } from 'vitest';
import { WorkTracker } from '../../src/log-ingest/work-tracker.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('WorkTracker', () => {
  it('drains at once when nothing is in flight', async () => {
    await expect(new WorkTracker().drain(1000)).resolves.toBe(true);
  });

  it('waits for tracked work and forgets it once settled', async () => {
    const tracker = new WorkTracker();
    const work = deferred();
    tracker.track(work.promise);
    expect(tracker.size).toBe(1);

    let drained = false;
    const draining = tracker.drain(1000).then((ok) => {
      drained = ok;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(drained).toBe(false);

    work.resolve();
    await draining;
    expect(drained).toBe(true);
    expect(tracker.size).toBe(0);
  });

  it('also waits for work tracked while it is draining', async () => {
    const tracker = new WorkTracker();
    const first = deferred();
    const second = deferred();
    tracker.track(first.promise);

    const draining = tracker.drain(1000);
    tracker.track(second.promise);
    first.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    second.resolve();

    await expect(draining).resolves.toBe(true);
  });

  it('gives up after the timeout and reports it', async () => {
    const tracker = new WorkTracker();
    tracker.track(new Promise<void>(() => undefined));

    await expect(tracker.drain(30)).resolves.toBe(false);
    expect(tracker.size).toBe(1);
  });

  it('settles a rejected work item without throwing', async () => {
    const tracker = new WorkTracker();
    const work = deferred();
    const tracked = tracker.track(work.promise);
    work.reject(new Error('boom'));

    await expect(tracked).rejects.toThrow('boom');
    await expect(tracker.drain(1000)).resolves.toBe(true);
  });
});
