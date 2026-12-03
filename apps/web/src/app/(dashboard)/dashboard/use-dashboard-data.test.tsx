// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDashboardData } from './use-dashboard-data';

/** A `GET /servers` row of garnison-backend. */
const SERVER = {
  id: 's1',
  name: 'Первый',
  slot: 1,
  custom_ports: null,
  desired_state: 'running',
  observed_state: 'running',
  build_id: null,
  allowed_cpus: null,
  memory_max_mb: 8192,
  seed_live_at: 60,
  seed_hysteresis: 5,
  rns_id: 1,
  has_license: true,
  created_by_player_id: null,
  removed_at: null,
  ports: { game: 7788, query: 27166, beacon: 15001, rcon: 21115 },
};

/** `GET /servers/{id}/state`. */
const STATE = {
  server_id: 's1',
  at: null,
  stale: false,
  last_event_id: 5,
  match_id: null,
  info: {
    name: 'Первый',
    layer: 'Narva_RAAS_v1',
    players: 42,
    max_players: 80,
    public_queue: 0,
    reserved_queue: 0,
    play_time_s: 100,
  },
  teams: [{ team_id: 1, faction: 'United States Army' }],
  squads: [],
  players: [],
};

type Routes = Record<string, { status?: number; body?: unknown }>;

function stubApi(overrides: Routes = {}) {
  const calls: string[] = [];
  const routes: Routes = {
    '/api/v1/servers/s1/state': { body: STATE },
    '/api/v1/servers': { body: { items: [SERVER] } },
    '/api/v1/audit': {
      body: {
        items: [
          {
            id: 1,
            at: '2026-12-03T07:44:42Z',
            actor: 'system',
            actor_kind: 'system',
            actor_player_id: null,
            actor_service_account_id: null,
            action: 'server.create',
            outcome: 'ok',
            server_id: null,
            target_type: 'server',
            target_id: 'srv-1',
            details: {},
          },
        ],
        next_cursor: null,
      },
    },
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
    exact: (path: string) => calls.filter((url) => url === path).length,
    count: (prefix: string) => calls.filter((url) => url.startsWith(prefix)).length,
    urls: () => [...calls],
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useDashboardData cadence', () => {
  it('polls the server list every 15 s and the audit feed every 20 s', async () => {
    const api = stubApi();
    await mount();
    await advance(60_000);

    expect(api.exact('/api/v1/servers')).toBe(5);
    expect(api.count('/api/v1/audit')).toBe(4);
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

describe('useDashboardData rows', () => {
  it('builds rows from the backend list and the live state of a running server', async () => {
    stubApi();
    const { result } = await mount();
    expect(result.current.servers).toHaveLength(1);
    expect(result.current.servers[0]).toMatchObject({
      id: 's1',
      display_name: 'Первый',
      status: 'running',
      ports: { game: 7788 },
      live: { layer: 'Narva_RAAS_v1', players: 42, max_players: 80 },
    });
  });

  it('keeps the server, without live data, when its state read fails', async () => {
    stubApi({ '/api/v1/servers/s1/state': { status: 500 } });
    const { result } = await mount();
    expect(result.current.servers[0]?.live).toBeNull();
    expect(result.current.serversError).toBeNull();
  });
});

describe('useDashboardData failures', () => {
  it('never keeps stale servers after a failed poll; the audit feed keeps its rows (DASH-545)', async () => {
    const routes: Routes = {};
    stubApi(routes);
    const { result } = await mount();
    expect(result.current.servers).toHaveLength(1);

    stubApi({
      '/api/v1/servers': { status: 500 },
      '/api/v1/audit': { status: 500 },
    });
    await advance(20_000);

    expect(result.current.servers).toEqual([]);
    expect(result.current.serversError).toBe('/api/v1/servers 500');
    expect(result.current.recent).toHaveLength(1);
    expect(result.current.auditError).toBe('/api/v1/audit?limit=25 500');
  });

  it('reads only routes garnison-backend has, with its cursor/limit paging', async () => {
    const api = stubApi();
    const { result } = await mount();

    await act(async () => {
      await result.current.refreshAll();
    });

    expect(api.exact('/api/v1/servers')).toBe(2);
    expect(api.count('/api/v1/audit')).toBe(2);
    for (const gone of [
      '/api/v1/host/info',
      '/api/v1/host/bridge-status',
      '/api/v1/host/disk-usage',
      '/api/v1/health/dependencies',
      '/api/v1/health/workers',
      '/api/v1/analytics/dashboard',
    ]) {
      expect(api.count(gone)).toBe(0);
    }
    expect(api.urls().some((url) => url.includes('page_size'))).toBe(false);
  });
});
