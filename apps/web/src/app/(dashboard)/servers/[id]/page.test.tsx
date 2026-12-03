// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers/abc'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
const pageRenders = vi.hoisted(() => ({ count: 0 }));
// The banner is rendered by the page itself on every pass, so its render count
// is the page's render count.
vi.mock('@/components/AdminsCfgDriftBanner', () => ({
  AdminsCfgDriftBanner: () => {
    pageRenders.count += 1;
    return null;
  },
}));
vi.mock('./ChatPanel', () => ({
  broadcastFieldId: (serverId: string) => `server-broadcast-${serverId}`,
  ChatPanel: ({ canBan }: { canBan?: boolean }) => (
    <section aria-label="Чат сервера" data-can-ban={String(canBan)} />
  ),
}));
vi.mock('./live-players', () => ({
  LivePlayers: () => <section aria-label="Игроки онлайн" />,
}));
vi.mock('./map-widget', () => ({ MapWidget: () => null }));

import ServerDetailPage from './page';

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: String(query).includes('min-width: 1024px'),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
});

const SERVER_ID = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';

/** `GET /servers/{id}` of garnison-backend: flat `Server` + `ports` + `maintenance`. */
function serverFixture(observed: string, extra: Record<string, unknown> = {}) {
  return {
    id: SERVER_ID,
    name: 'Test Server',
    slot: 2,
    custom_ports: null,
    desired_state: observed === 'running' ? 'running' : 'stopped',
    observed_state: observed,
    build_id: '22075',
    allowed_cpus: null,
    memory_max_mb: 8192,
    seed_live_at: 60,
    seed_hysteresis: 5,
    rns_id: 1,
    has_license: true,
    created_by_player_id: null,
    removed_at: null,
    ports: { game: 7788, query: 27166, beacon: 15001, rcon: 21115 },
    maintenance: null,
    ...extra,
  };
}

function stateFixture(layer = 'Narva_RAAS_v1', stale = false) {
  return {
    server_id: SERVER_ID,
    at: null,
    stale,
    last_event_id: 1,
    match_id: null,
    info: {
      name: 'Test Server',
      layer,
      players: 44,
      max_players: 80,
      public_queue: 0,
      reserved_queue: 0,
      play_time_s: 5,
    },
    teams: [],
    squads: [],
    players: [],
  };
}

function stubServerFetch(
  observed = 'stopped',
  extra: Record<string, unknown> = {},
  permissions: string[] = [],
  squadPermissions: string[] = [],
) {
  const fetchMock = vi.fn(async (url: string) => {
    const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
    if (url === '/api/v1/me') return json({ squad_permissions: squadPermissions, permissions });
    if (url === `/api/v1/servers/${SERVER_ID}`) return json(serverFixture(observed, extra));
    if (url === `/api/v1/servers/${SERVER_ID}/state`) return json(stateFixture());
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ServerDetailPage params={Promise.resolve({ id: SERVER_ID })} />
      </Suspense>,
    );
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ServerDetailPage', () => {
  it('leaves the only <h1> to the section layout', async () => {
    stubServerFetch();
    await renderPage();
    await screen.findByRole('region', { name: 'Игроки онлайн' });
    expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0);
  });

  it('reads the flat server row and its state, nothing from the old API', async () => {
    const fetchMock = stubServerFetch('running');
    await renderPage();
    await screen.findByRole('region', { name: 'Игроки онлайн' });
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toContain(`/api/v1/servers/${SERVER_ID}`);
    expect(urls).toContain(`/api/v1/servers/${SERVER_ID}/state`);
  });

  it('shows the map and players from the live state of a running server', async () => {
    stubServerFetch('running');
    await renderPage();
    expect(await screen.findAllByText(/Narva/)).not.toHaveLength(0);
    expect(screen.getAllByText(/44/).length).toBeGreaterThan(0);
  });

  it('warns about a planned maintenance restart', async () => {
    stubServerFetch('running', {
      maintenance: {
        id: 1,
        plan_id: 'p',
        reasons: ['daily'],
        mode: 'round_end',
        force_at: '2026-12-03T05:00:00Z',
        state: 'pending',
      },
    });
    await renderPage();
    expect(await screen.findByText(/по окончании раунда/)).toBeInTheDocument();
  });

  it('says the server crashed', async () => {
    stubServerFetch('crashed');
    await renderPage();
    expect(await screen.findByText('Сервер упал')).toBeInTheDocument();
  });

  it('offers a retry when the server cannot be loaded, and recovers on it', async () => {
    let fail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const json = (body: unknown) =>
          ({ ok: true, status: 200, json: async () => body }) as Response;
        if (url === '/api/v1/me') return json({ permissions: [] });
        if (url.endsWith('/state')) return json(stateFixture());
        if (fail)
          return {
            ok: false,
            status: 502,
            json: async () => ({}),
            text: async () => '',
          } as Response;
        return json(serverFixture('stopped'));
      }),
    );
    await renderPage();
    expect(await screen.findByText('Не удалось загрузить сервер')).toBeInTheDocument();
    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    });
    expect(await screen.findByRole('region', { name: 'Игроки онлайн' })).toBeInTheDocument();
  });

  it('shows the chat only with events:view', async () => {
    stubServerFetch('running', {}, []);
    await renderPage();
    await screen.findByRole('region', { name: 'Игроки онлайн' });
    expect(screen.queryByRole('region', { name: 'Чат сервера' })).not.toBeInTheDocument();
    cleanup();
    stubServerFetch('running', {}, ['events:view']);
    await renderPage();
    expect(await screen.findByRole('region', { name: 'Чат сервера' })).toBeInTheDocument();
  });
});
