import { describe, expect, it, vi } from 'vitest';
import {
  runStaleListFetchTick,
  STALE_LIST_FETCH_EVENT_KIND,
  type StaleListFetchServer,
  type StaleListFetchTickDeps,
} from '../../src/scheduler/stale-list-fetch-tick.js';

const NOW = new Date('2026-10-21T12:00:00.000Z');

function makeServer(overrides: Partial<StaleListFetchServer> = {}): StaleListFetchServer {
  return {
    serverId: '019f46a1-0000-7000-8000-000000000001',
    serverName: 'Training',
    lastFetchedAt: new Date('2026-10-21T08:00:00.000Z'),
    ageMs: 4 * 3_600_000,
    latestMatchStartedAt: new Date('2026-10-21T11:40:00.000Z'),
    listOnlyBans: 3,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<StaleListFetchTickDeps> = {}): StaleListFetchTickDeps {
  return {
    now: NOW,
    loadStaleServers: vi.fn().mockResolvedValue([]),
    raiseAlert: vi.fn().mockResolvedValue(1),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  };
}

describe('runStaleListFetchTick', () => {
  it('uses the remotelist.stale_fetch event kind for the alert rule', () => {
    expect(STALE_LIST_FETCH_EVENT_KIND).toBe('remotelist.stale_fetch');
  });

  it('does nothing and stays quiet when no server is stale', async () => {
    const deps = makeDeps();

    expect(await runStaleListFetchTick(deps)).toEqual({ stale: 0, alerted: 0, failed: 0 });
    expect(deps.loadStaleServers).toHaveBeenCalledWith(NOW);
    expect(deps.raiseAlert).not.toHaveBeenCalled();
    expect(deps.diag.emit).not.toHaveBeenCalled();
  });

  it('raises the alert for every stale server and reports how many rows were written', async () => {
    const first = makeServer();
    const second = makeServer({ serverId: '019f46a1-0000-7000-8000-000000000002' });
    const deps = makeDeps({
      loadStaleServers: vi.fn().mockResolvedValue([first, second]),
      raiseAlert: vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(0),
    });

    expect(await runStaleListFetchTick(deps)).toEqual({ stale: 2, alerted: 2, failed: 0 });
    expect(deps.raiseAlert).toHaveBeenNthCalledWith(1, first);
    expect(deps.raiseAlert).toHaveBeenNthCalledWith(2, second);
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'stale_list_fetch.run_ok', severity: 'warn' }),
    );
  });

  it('emits nothing when the alert was already raised for the episode', async () => {
    const deps = makeDeps({
      loadStaleServers: vi.fn().mockResolvedValue([makeServer()]),
      raiseAlert: vi.fn().mockResolvedValue(0),
    });

    expect(await runStaleListFetchTick(deps)).toEqual({ stale: 1, alerted: 0, failed: 0 });
    expect(deps.diag.emit).not.toHaveBeenCalled();
  });

  it('isolates a failing server and still alerts the others', async () => {
    const broken = makeServer({ serverId: '019f46a1-0000-7000-8000-00000000000b' });
    const healthy = makeServer();
    const deps = makeDeps({
      loadStaleServers: vi.fn().mockResolvedValue([broken, healthy]),
      raiseAlert: vi.fn().mockRejectedValueOnce(new Error('insert failed')).mockResolvedValue(1),
    });

    expect(await runStaleListFetchTick(deps)).toEqual({ stale: 2, alerted: 1, failed: 1 });
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'stale_list_fetch.alert_failed',
        severity: 'error',
        payload: expect.objectContaining({ server_id: broken.serverId }),
      }),
    );
  });

  it('rethrows a failure to load the stale servers after reporting it', async () => {
    const deps = makeDeps({ loadStaleServers: vi.fn().mockRejectedValue(new Error('db down')) });

    await expect(runStaleListFetchTick(deps)).rejects.toThrow('db down');
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'stale_list_fetch.run_failed', severity: 'error' }),
    );
  });
});
