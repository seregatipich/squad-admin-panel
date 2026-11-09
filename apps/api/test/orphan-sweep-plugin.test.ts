import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/cleanup-orphans.js', () => ({
  cleanupOrphans: vi.fn().mockResolvedValue({
    removed_configs: [],
    removed_saved: [],
    errors: [],
  }),
}));

vi.mock('../src/lib/auto-prune.js', () => ({
  fireAutoPrune: vi.fn(),
}));

import { fireAutoPrune } from '../src/lib/auto-prune.js';
import { cleanupOrphans } from '../src/lib/cleanup-orphans.js';
import orphanSweepPlugin from '../src/plugins/orphan-sweep.js';

let app: Awaited<ReturnType<typeof Fastify>>;
let ping: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.useFakeTimers();
  ping = vi.fn().mockResolvedValue(undefined);
  app = Fastify();
  app.decorate('db', {});
  app.decorate('bridge', { ping });
  await app.register(orphanSweepPlugin);
  await app.ready();
});

afterEach(async () => {
  vi.useRealTimers();
  await app.close();
  vi.clearAllMocks();
});

describe('orphan-sweep plugin', () => {
  it('cancels its boot timer on close, so nothing fires afterwards', async () => {
    expect(vi.getTimerCount()).toBe(1);

    await app.close();

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(cleanupOrphans).not.toHaveBeenCalled();
    expect(fireAutoPrune).not.toHaveBeenCalled();
  });

  it('does not prune docker at boot, only after a full prune interval', async () => {
    await vi.advanceTimersByTimeAsync(30_001);
    expect(cleanupOrphans).toHaveBeenCalledTimes(1);
    expect(fireAutoPrune).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(fireAutoPrune).toHaveBeenCalledTimes(1);
  });

  it('does not fire before boot delay', async () => {
    await vi.advanceTimersByTimeAsync(29_000);
    expect(cleanupOrphans).not.toHaveBeenCalled();
    expect(fireAutoPrune).not.toHaveBeenCalled();
  });

  it('fires orphan sweep periodically after boot', async () => {
    await vi.advanceTimersByTimeAsync(30_001);
    vi.mocked(cleanupOrphans).mockClear();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(cleanupOrphans).toHaveBeenCalledTimes(1);
  });

  it('fires docker prune again on the daily timer while the bridge answers', async () => {
    await vi.advanceTimersByTimeAsync(30_001);
    vi.mocked(fireAutoPrune).mockClear();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(fireAutoPrune).toHaveBeenCalledTimes(1);
  });

  it('skips the periodic docker prune while the bridge is unreachable', async () => {
    ping.mockRejectedValue(new Error('connect ENOENT /run/panel-host-bridge/bridge.sock'));
    const warn = vi.spyOn(app.log, 'warn').mockImplementation(() => undefined);

    await vi.advanceTimersByTimeAsync(30_001 + 24 * 60 * 60_000);

    expect(fireAutoPrune).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      { err: 'connect ENOENT /run/panel-host-bridge/bridge.sock' },
      'periodic docker prune skipped: bridge unreachable',
    );
  });

  it('resumes the periodic docker prune once the bridge answers again', async () => {
    ping.mockRejectedValueOnce(new Error('connect ENOENT'));
    vi.spyOn(app.log, 'warn').mockImplementation(() => undefined);

    await vi.advanceTimersByTimeAsync(30_001 + 24 * 60 * 60_000);
    expect(fireAutoPrune).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(fireAutoPrune).toHaveBeenCalledTimes(1);
  });

  it('clears timers on close (no lingering intervals)', async () => {
    await app.close();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(cleanupOrphans).not.toHaveBeenCalled();
  });

  it('uses the configured intervals passed as plugin options (#85)', async () => {
    const custom = Fastify();
    custom.decorate('db', {} as never);
    custom.decorate('bridge', { ping } as never);
    await custom.register(orphanSweepPlugin, {
      sweepIntervalMs: 2 * 60_000,
      dockerPruneIntervalMs: 60 * 60_000,
    });
    await custom.ready();
    try {
      await app.close();
      await vi.advanceTimersByTimeAsync(30_001);
      vi.mocked(cleanupOrphans).mockClear();
      vi.mocked(fireAutoPrune).mockClear();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(cleanupOrphans).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(58 * 60_000);
      expect(fireAutoPrune).toHaveBeenCalledTimes(1);
    } finally {
      await custom.close();
    }
  });

  it('emits one host.orphan_sweep.refused diag event while a refusal lasts (#209)', async () => {
    const refused = {
      reason: 'no_known_servers',
      known_servers: 0,
      inventoried_uuids: 2,
      orphan_uuids: 2,
    };
    const emit = vi.fn().mockResolvedValue(undefined);
    const custom = Fastify();
    custom.decorate('db', {} as never);
    custom.decorate('bridge', { ping } as never);
    custom.decorate('diag', { emit } as never);
    await custom.register(orphanSweepPlugin);
    await custom.ready();
    await app.close();
    const sweepResult = {
      removed_configs: [],
      removed_saved: [],
      removed_containers: [],
      removed_sidecar_containers: [],
      removed_sidecar_dirs: [],
      errors: [],
    };
    try {
      vi.mocked(cleanupOrphans).mockResolvedValue({ ...sweepResult, refused } as never);
      await vi.advanceTimersByTimeAsync(30_001);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(cleanupOrphans).toHaveBeenCalledTimes(2);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'host.orphan_sweep.refused',
          severity: 'warn',
          payload: refused,
        }),
      );

      // A normal sweep clears it, so the next refusal is reported again.
      vi.mocked(cleanupOrphans).mockResolvedValue({ ...sweepResult, refused: null } as never);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      vi.mocked(cleanupOrphans).mockResolvedValue({ ...sweepResult, refused } as never);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(emit).toHaveBeenCalledTimes(2);
    } finally {
      vi.mocked(cleanupOrphans).mockResolvedValue({
        removed_configs: [],
        removed_saved: [],
        errors: [],
      } as never);
      await custom.close();
    }
  });
});
