import { describe, expect, it, vi } from 'vitest';
import { BoundedChain } from '../src/bounded-chain.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('BoundedChain', () => {
  it('runs enqueued work serially, in order', async () => {
    const chain = new BoundedChain(10, vi.fn());
    const gate = deferred();
    const order: string[] = [];
    chain.enqueue(async () => {
      order.push('first starts');
      await gate.promise;
      order.push('first ends');
    }, vi.fn());
    chain.enqueue(async () => {
      order.push('second');
    }, vi.fn());
    chain.enqueue(async () => {
      order.push('third');
    }, vi.fn());

    await vi.waitFor(() => expect(order).toEqual(['first starts']));
    gate.resolve();

    await vi.waitFor(() =>
      expect(order).toEqual(['first starts', 'first ends', 'second', 'third']),
    );
  });

  it('drops new work instead of growing the backlog once maxDepth is reached', async () => {
    const onDrop = vi.fn();
    const chain = new BoundedChain(2, onDrop);
    const gate = deferred();
    const onError = vi.fn();
    const dropped = vi.fn();

    // The one in flight plus one waiting fills a depth-2 chain.
    chain.enqueue(() => gate.promise, onError);
    chain.enqueue(async () => undefined, onError);
    expect(chain.queued).toBe(2);
    chain.enqueue(async () => dropped(), onError);

    expect(onDrop).toHaveBeenCalledExactlyOnceWith(2);
    expect(chain.queued).toBe(2);
    gate.resolve();
    await vi.waitFor(() => expect(chain.queued).toBe(0));
    expect(dropped).not.toHaveBeenCalled();
  });

  it('accepts work again once the backlog has drained', async () => {
    const chain = new BoundedChain(1, vi.fn());
    const ran = vi.fn();

    chain.enqueue(async () => undefined, vi.fn());
    await vi.waitFor(() => expect(chain.queued).toBe(0));
    chain.enqueue(async () => ran(), vi.fn());

    await vi.waitFor(() => expect(ran).toHaveBeenCalledTimes(1));
  });

  it('reports a failing item to onError and carries on with the next', async () => {
    const chain = new BoundedChain(10, vi.fn());
    const onError = vi.fn();
    const boom = new Error('boom');
    const after = vi.fn();

    chain.enqueue(async () => {
      throw boom;
    }, onError);
    chain.enqueue(async () => after(), onError);

    await vi.waitFor(() => expect(after).toHaveBeenCalled());
    expect(onError).toHaveBeenCalledExactlyOnceWith(boom);
    await vi.waitFor(() => expect(chain.queued).toBe(0));
  });
});
