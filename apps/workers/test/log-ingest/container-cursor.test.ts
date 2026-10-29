import { describe, expect, it, vi } from 'vitest';
import { tailContainerWithCursor } from '../../src/log-ingest/container-cursor.js';

function deferred() {
  let reject: (err: Error) => void = () => undefined;
  const promise = new Promise<{ started_at: string }>((_resolve, rejectPromise) => {
    reject = rejectPromise;
  });
  return { promise, reject };
}

describe('tailContainerWithCursor', () => {
  it('does not dial when it is stopped before the cursor has been resolved', async () => {
    const inspected = deferred();
    const openBridge = vi.fn();
    const tracked: Array<Promise<unknown>> = [];
    const track = <T>(work: Promise<T>) => {
      tracked.push(work);
      return work;
    };
    const log = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };

    const stop = tailContainerWithCursor(
      {
        db: {} as never,
        log: log as never,
        diag: { emit: vi.fn() } as never,
        openBridge,
        inspect: () => inspected.promise,
        track,
      },
      { serverId: 'srv', onLine: vi.fn(), onDead: vi.fn() },
    );
    stop();
    inspected.reject(new Error('bridge down'));
    await Promise.all(tracked);

    expect(openBridge).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: 'srv', err: 'bridge down' }),
      expect.stringContaining('tail starts without since'),
    );
  });
});
