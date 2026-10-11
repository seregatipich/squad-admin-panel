import { afterEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  close: vi.fn<() => Promise<void>>(),
  log: { info: vi.fn(), error: vi.fn() },
}));

vi.mock('../src/config.js', () => ({
  loadConfig: () => ({ API_HOST: '127.0.0.1', API_PORT: 3001 }),
}));
vi.mock('../src/server.js', () => ({
  buildServer: async () => ({
    log: harness.log,
    close: harness.close,
    listen: vi.fn().mockResolvedValue(undefined),
  }),
}));

async function bootAndSignal(): Promise<ReturnType<typeof vi.spyOn>> {
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  await import('../src/index.js');
  await vi.waitFor(() => expect(process.listenerCount('SIGTERM')).toBeGreaterThan(0));
  process.emit('SIGTERM');
  await vi.waitFor(() => expect(exit).toHaveBeenCalled());
  return exit;
}

describe('api entrypoint shutdown', () => {
  const sigtermBefore = process.listeners('SIGTERM');
  const sigintBefore = process.listeners('SIGINT');

  afterEach(() => {
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
      const before = signal === 'SIGTERM' ? sigtermBefore : sigintBefore;
      for (const listener of process.listeners(signal)) {
        if (!before.includes(listener)) process.off(signal, listener);
      }
    }
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('closes the app and exits 0 on SIGTERM', async () => {
    harness.close.mockResolvedValue(undefined);

    const exit = await bootAndSignal();

    expect(harness.close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
    expect(harness.log.error).not.toHaveBeenCalled();
  });

  it('logs a failed close through the app logger and exits non-zero', async () => {
    harness.close.mockRejectedValue(new Error('close boom'));

    const exit = await bootAndSignal();

    expect(harness.log.error).toHaveBeenCalledWith({ err: 'close boom' }, 'shutdown failed');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
