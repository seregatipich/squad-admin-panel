import { describe, expect, it, vi } from 'vitest';

const chat = vi.hoisted(() => ({ handleChat: vi.fn() }));

vi.mock('@squad/chat-ingest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@squad/chat-ingest')>()),
  handleChat: chat.handleChat,
}));

import { BoundedChain } from '../src/supervisor/bounded-chain.js';
import { PerServerSupervisor } from '../src/supervisor/per-server.js';
import type { Target } from '../src/supervisor.js';

const EOS = 'abcdef0123456789abcdef0123456789';
const STEAM = '76561198012345678';

const target: Target = {
  serverId: 'srv-chat-bound',
  host: '127.0.0.1',
  port: 1,
  queryPort: 27165,
  tickrate: 50,
  password: 'testpass',
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function chatBody(n: number): string {
  return `[ChatAll] [Online IDs:EOS: ${EOS} steam: ${STEAM}] PanelAlpha : message ${n}`;
}

function makeSupervisor() {
  const log = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  };
  const redis = { xadd: vi.fn().mockResolvedValue('0-0') };
  const supervisor = new PerServerSupervisor(target, {
    db: {} as never,
    redis: redis as never,
    log: log as never,
  });
  const ingest = (body: string) =>
    (supervisor as unknown as { ingestBroadcast(body: string): void }).ingestBroadcast(body);
  return { ingest, log };
}

describe('BoundedChain', () => {
  it('runs items in order and drops the ones past maxDepth', async () => {
    const onDrop = vi.fn();
    const chain = new BoundedChain(2, onDrop);
    const gate = deferred();
    const order: number[] = [];
    chain.enqueue(async () => {
      await gate.promise;
      order.push(1);
    }, vi.fn());
    chain.enqueue(async () => {
      order.push(2);
    }, vi.fn());
    chain.enqueue(async () => {
      order.push(3);
    }, vi.fn());

    expect(onDrop).toHaveBeenCalledExactlyOnceWith(2);
    gate.resolve();
    await vi.waitFor(() => expect(chain.queued).toBe(0));
    expect(order).toEqual([1, 2]);
  });

  it('reports a failing item and carries on with the next', async () => {
    const chain = new BoundedChain(5, vi.fn());
    const onError = vi.fn();
    const after = vi.fn();
    chain.enqueue(async () => {
      throw new Error('boom');
    }, onError);
    chain.enqueue(async () => after(), onError);

    await vi.waitFor(() => expect(after).toHaveBeenCalled());
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'boom' }));
  });
});

describe('PerServerSupervisor chat ingestion queue', () => {
  // Regression: the per-server chat queue was an unbounded promise chain, so a
  // database slower than the chat rate grew it (and every closure it held)
  // without limit.
  it('drops chat lines beyond the queue bound instead of buffering them forever', async () => {
    const gate = deferred();
    chat.handleChat.mockReset().mockImplementation(() => gate.promise);
    const { ingest, log } = makeSupervisor();

    for (let n = 0; n < 520; n++) ingest(chatBody(n));

    const drops = log.warn.mock.calls.filter(([, message]) => /chat queue full/.test(message));
    expect(drops).toHaveLength(20);
    expect(drops[0]?.[0]).toMatchObject({ serverId: target.serverId, queued: 500 });

    gate.resolve();
    await vi.waitFor(() => expect(chat.handleChat).toHaveBeenCalledTimes(500));
  });

  it('keeps ingesting in order and survives a failing line', async () => {
    const seen: string[] = [];
    chat.handleChat.mockReset().mockImplementation(async (_db, _redis, params) => {
      seen.push(params.chat.message);
      if (params.chat.message === 'message 1') throw new Error('archive down');
    });
    const { ingest, log } = makeSupervisor();

    for (let n = 0; n < 3; n++) ingest(chatBody(n));

    await vi.waitFor(() => expect(seen).toEqual(['message 0', 'message 1', 'message 2']));
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'archive down' }),
      'rcon chat ingest failed',
    );
  });
});
