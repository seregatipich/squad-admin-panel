// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * garnison-backend pushes a channel (`chat`, `roster`, `alerts`, …) only to
 * sockets that subscribed to it, so the browser client must declare what its
 * mounted consumers listen to — on open, on the first consumer of a target,
 * after every reconnect — and withdraw it when the last consumer unmounts.
 */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];

  readyState = FakeSocket.CONNECTING;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onclose: ((ev?: { code: number }) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(raw: string): void {
    this.sent.push(JSON.parse(raw) as Record<string, unknown>);
  }

  close(): void {
    this.readyState = FakeSocket.CLOSED;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }

  deliver(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

async function freshBus() {
  vi.resetModules();
  const mod = await import('./live-bus');
  return mod.getLiveBus();
}

const subscriptionFrames = (socket: FakeSocket) =>
  socket.sent.filter((f) => f.type === 'subscribe' || f.type === 'unsubscribe');

describe('live bus event subscriptions (browser)', () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const SERVER = '0193f1a2-0000-7000-8000-00000000000a';

  it('declares channels of consumers mounted before the socket opens, on /api/v1/ws', async () => {
    const bus = await freshBus();
    bus.subscribeChannel({ channel: 'chat', server_id: SERVER }, () => {});
    bus.subscribeChannel({ channel: 'alerts' }, () => {});
    const socket = FakeSocket.instances[0] as FakeSocket;
    expect(socket.url).toMatch(/\/api\/v1\/ws$/);
    expect(socket.sent).toEqual([]);

    socket.open();
    expect(subscriptionFrames(socket)).toEqual([
      { type: 'subscribe', channel: 'chat', server_id: SERVER },
      { type: 'subscribe', channel: 'alerts' },
    ]);
  });

  it('subscribes on the first consumer of a target and unsubscribes after the last one leaves', async () => {
    const bus = await freshBus();
    const keepAlive = bus.subscribe(() => {});
    const socket = FakeSocket.instances[0] as FakeSocket;
    socket.open();

    const target = { channel: 'roster', server_id: SERVER } as const;
    const first = bus.subscribeChannel(target, () => {});
    const second = bus.subscribeChannel(target, () => {});
    first();
    expect(subscriptionFrames(socket)).toEqual([{ type: 'subscribe', ...target }]);
    second();
    expect(subscriptionFrames(socket)).toEqual([
      { type: 'subscribe', ...target },
      { type: 'unsubscribe', ...target },
    ]);
    keepAlive();
  });

  it('sends no frame for a legacy event type (garnison-backend has no such subscription)', async () => {
    const bus = await freshBus();
    bus.subscribe(() => {}, 'chat.message');
    const socket = FakeSocket.instances[0] as FakeSocket;
    socket.open();
    expect(socket.sent).toEqual([]);
  });

  it('re-declares channels on a reconnected socket', async () => {
    const bus = await freshBus();
    bus.subscribeChannel({ channel: 'jobs' }, () => {});
    const first = FakeSocket.instances[0] as FakeSocket;
    first.open();

    bus.forceReconnect();
    const second = FakeSocket.instances[1] as FakeSocket;
    second.open();
    expect(subscriptionFrames(second)).toEqual([{ type: 'subscribe', channel: 'jobs' }]);
  });

  it('reconnects at once on 4001 and goes to login on 4003', async () => {
    const bus = await freshBus();
    bus.subscribe(() => {});
    const failures: unknown[] = [];
    const onFailure = (event: Event) => failures.push((event as CustomEvent).detail);
    window.addEventListener('squad:auth-failure', onFailure);
    try {
      (FakeSocket.instances[0] as FakeSocket).onclose?.({ code: 4001 });
      expect(FakeSocket.instances).toHaveLength(2);
      (FakeSocket.instances[1] as FakeSocket).onclose?.({ code: 4003 });
      expect(failures).toEqual([{ kind: 'unauthenticated' }]);
      expect(bus.state()).toBe('closed');
      expect(FakeSocket.instances).toHaveLength(2);
    } finally {
      window.removeEventListener('squad:auth-failure', onFailure);
    }
  });
});

describe('live bus reconnect after an expired session (browser)', () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Fails every socket the bus opens, `rounds` times over, letting each backoff elapse. */
  const failSockets = async (rounds: number): Promise<void> => {
    for (let i = 0; i < rounds; i++) {
      FakeSocket.instances.at(-1)?.onclose?.();
      await vi.advanceTimersByTimeAsync(30_000);
    }
  };

  it('stops reconnecting and leaves for the login page once /me answers 401', async () => {
    const fetchMock = vi.fn(async () => ({ status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    const bus = await freshBus();
    bus.subscribe(() => {});

    await failSockets(3);
    const socketsBefore = FakeSocket.instances.length;
    await vi.advanceTimersByTimeAsync(120_000);

    expect(fetchMock).toHaveBeenCalledWith('/api/v1/me', expect.anything());
    expect(window.location.href).toContain('/login');
    expect(FakeSocket.instances.length).toBe(socketsBefore);
  });

  it('keeps reconnecting while /me still answers 200', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ status: 200 })),
    );
    const bus = await freshBus();
    bus.subscribe(() => {});

    await failSockets(3);
    const before = FakeSocket.instances.length;
    await failSockets(2);

    expect(FakeSocket.instances.length).toBeGreaterThan(before);
  });
  it('drops a session probe that resolves after a manual reconnect opened a socket', async () => {
    let answerProbe: (response: { status: number }) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<{ status: number }>((resolve) => {
            answerProbe = resolve;
          }),
      ),
    );
    const bus = await freshBus();
    bus.subscribeChannel({ channel: 'alerts' }, () => {});

    // The third failed reconnect starts the /me probe, which stays pending.
    await failSockets(3);
    bus.forceReconnect();
    const forced = FakeSocket.instances.at(-1) as FakeSocket;
    forced.open();
    const socketsAfterForce = FakeSocket.instances.length;

    answerProbe({ status: 200 });
    await vi.advanceTimersByTimeAsync(0);

    expect(FakeSocket.instances.length).toBe(socketsAfterForce);
    expect(forced.readyState).toBe(FakeSocket.OPEN);
    expect(subscriptionFrames(forced)).toEqual([{ type: 'subscribe', channel: 'alerts' }]);
    expect(bus.state()).toBe('open');
  });
});
