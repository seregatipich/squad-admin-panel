// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const liveHandlers = new Map<string, (event: unknown) => void>();
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: (type: string, handler: (event: unknown) => void) => {
    liveHandlers.set(type, handler);
  },
}));

import type { ServerRow } from './types';
import { useDashboardData } from './use-dashboard-data';

const SERVER: ServerRow = {
  id: 's1',
  display_name: 'Первый',
  slug: 'first',
  status: 'running',
  player_count: 42,
  rcon_state: 'connected',
  last_poll_at: null,
};

type Routes = Record<string, { status?: number; body?: unknown }>;

function stubApi(overrides: Routes = {}) {
  const calls: string[] = [];
  const routes: Routes = {
    '/api/v1/host/bridge-status': { body: { connected: true } },
    '/api/v1/host/metrics': { body: { cpu_percent: 12 } },
    '/api/v1/host/info': { body: { hostname: 'host' } },
    '/api/v1/servers': { body: { items: [SERVER] } },
    '/api/v1/audit': { body: { items: [{ id: 'a1' }] } },
    '/api/v1/health/dependencies': { body: { status: 'ok', checks: {} } },
    '/api/v1/health/workers': { body: { items: [{ name: 'rcon' }] } },
    ...overrides,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      const route = Object.entries(routes).find(([prefix]) => url.startsWith(prefix))?.[1];
      const status = route?.status ?? (route ? 200 : 404);
      return { ok: status < 300, status, json: async () => route?.body } as Response;
    }),
  );
  return {
    count: (prefix: string) => calls.filter((url) => url.startsWith(prefix)).length,
  };
}

async function mount() {
  const view = renderHook(() => useDashboardData());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return view;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  liveHandlers.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useDashboardData cadence', () => {
  it('polls the hot sources every 4 s, the server list every 15 s and the rest every 20 s', async () => {
    const api = stubApi();
    await mount();
    await advance(60_000);

    expect(api.count('/api/v1/host/bridge-status')).toBe(16);
    expect(api.count('/api/v1/host/metrics')).toBe(16);
    expect(api.count('/api/v1/servers')).toBe(5);
    expect(api.count('/api/v1/audit')).toBe(4);
    expect(api.count('/api/v1/health/dependencies')).toBe(4);
    expect(api.count('/api/v1/health/workers')).toBe(4);
    expect(api.count('/api/v1/host/info')).toBe(1);
  });

  it('does not re-render when a poll brings the same data', async () => {
    stubApi();
    let renders = 0;
    renderHook(() => {
      renders += 1;
      return useDashboardData();
    });
    await advance(0);
    const afterLoad = renders;

    await advance(20_000);

    expect(renders).toBe(afterLoad);
  });
});

describe('useDashboardData live events', () => {
  it('applies server.status to the matching server without a request', async () => {
    const api = stubApi();
    const { result } = await mount();
    const before = api.count('/api/v1/servers');

    await act(async () => {
      liveHandlers.get('server.status')?.({ data: { server_id: 's1', status: 'stopped' } });
      liveHandlers.get('server.status')?.({ data: { server_id: 'other', status: 'failed' } });
    });

    expect(result.current.servers.map((server) => server.status)).toEqual(['stopped']);
    expect(api.count('/api/v1/servers')).toBe(before);
  });

  it('refetches the list on rcon.status, at most once per 3 s with a trailing refetch', async () => {
    const api = stubApi();
    await mount();
    await advance(3000);
    const before = api.count('/api/v1/servers');

    await act(async () => {
      liveHandlers.get('rcon.status')?.({});
    });
    expect(api.count('/api/v1/servers')).toBe(before + 1);

    await act(async () => {
      liveHandlers.get('rcon.status')?.({});
      liveHandlers.get('rcon.status')?.({});
    });
    expect(api.count('/api/v1/servers')).toBe(before + 1);

    await advance(3000);
    expect(api.count('/api/v1/servers')).toBe(before + 2);
  });

  it('drops a pending trailing refetch on unmount', async () => {
    const api = stubApi();
    const { unmount } = await mount();
    await advance(3000);
    await act(async () => {
      liveHandlers.get('rcon.status')?.({});
      liveHandlers.get('rcon.status')?.({});
    });
    const before = api.count('/api/v1/servers');

    unmount();
    await advance(3000);

    expect(api.count('/api/v1/servers')).toBe(before);
  });
});

describe('useDashboardData failures', () => {
  it('turns a failing bridge answer into an offline status with the cause', async () => {
    stubApi({ '/api/v1/host/bridge-status': { status: 502 } });
    const { result } = await mount();

    expect(result.current.bridge).toEqual({
      connected: false,
      error: '/api/v1/host/bridge-status 502',
    });
  });

  it('never keeps stale metrics, servers, health or workers after a failed poll (DASH-545)', async () => {
    const routes: Routes = {};
    stubApi(routes);
    const { result } = await mount();
    expect(result.current.metrics).not.toBeNull();
    expect(result.current.servers).toHaveLength(1);
    expect(result.current.ready).not.toBeNull();
    expect(result.current.workers).toHaveLength(1);

    stubApi({
      '/api/v1/host/metrics': { status: 500 },
      '/api/v1/servers': { status: 500 },
      '/api/v1/health/dependencies': { status: 500 },
      '/api/v1/health/workers': { status: 500 },
      '/api/v1/audit': { status: 500 },
    });
    await advance(20_000);

    expect(result.current.metrics).toBeNull();
    expect(result.current.metricsError).toBe('/api/v1/host/metrics 500');
    expect(result.current.servers).toEqual([]);
    expect(result.current.serversError).toBe('/api/v1/servers 500');
    expect(result.current.ready).toBeNull();
    expect(result.current.workers).toEqual([]);
    // The audit feed alone keeps its last rows next to the error.
    expect(result.current.recent).toHaveLength(1);
    expect(result.current.auditError).toBe('/api/v1/audit?page_size=25 500');
  });

  it('refreshAll refetches every source including host info', async () => {
    const api = stubApi();
    const { result } = await mount();

    await act(async () => {
      await result.current.refreshAll();
    });

    expect(api.count('/api/v1/host/info')).toBe(2);
    expect(api.count('/api/v1/servers')).toBe(2);
    expect(api.count('/api/v1/audit')).toBe(2);
  });
});
