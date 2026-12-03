// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import ServersPage from './page';

/** A `GET /servers` row of garnison-backend (`Server` + `ports`). */
function backendServer(id: string, name: string, observed = 'running') {
  return {
    id,
    name,
    slot: 1,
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
  };
}

function stateOf(players: number) {
  return {
    server_id: 'x',
    at: null,
    stale: false,
    last_event_id: 1,
    match_id: null,
    info: {
      name: 'x',
      layer: 'Narva_RAAS_v1',
      players,
      max_players: 80,
      public_queue: 0,
      reserved_queue: 0,
      play_time_s: 1,
    },
    teams: [
      { team_id: 1, faction: 'United States Army' },
      { team_id: 2, faction: 'Russian Ground Forces' },
    ],
    squads: [],
    players: [],
  };
}

const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function mockApi(
  getItems: () => ReturnType<typeof backendServer>[],
  options: { players?: number; permissions?: string[]; onPost?: (url: string) => Response } = {},
) {
  const { players = 12, permissions = [], onPost } = options;
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/v1/me') return Promise.resolve(ok({ permissions }));
    if (init?.method === 'POST') {
      return Promise.resolve(onPost?.(url) ?? new Response('{}', { status: 202 }));
    }
    if (/^\/api\/v1\/servers\/[^/]+\/state$/.test(url))
      return Promise.resolve(ok(stateOf(players)));
    if (url.startsWith('/api/v1/servers')) {
      return Promise.resolve(ok({ items: getItems(), next_cursor: null }));
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const LIFECYCLE = ['server:start', 'server:stop', 'server:restart'];

const posts = (fetchMock: ReturnType<typeof mockApi>) =>
  fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST');

async function renderPage() {
  await act(async () => {
    render(<ServersPage />);
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ServersPage', () => {
  it('reads the cursor list and the state of each running server, nothing from the old API', async () => {
    const fetchMock = mockApi(() => [
      backendServer('srv-1', 'EU Main'),
      backendServer('srv-2', 'Old', 'stopped'),
    ]);
    await renderPage();
    await screen.findByText('EU Main');

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls).toContain('/api/v1/servers?limit=200');
    expect(urls).toContain('/api/v1/servers/srv-1/state');
    expect(urls).not.toContain('/api/v1/servers/srv-2/state');
  });

  it('names each card link after the server and keeps the visible map and status in the name', async () => {
    mockApi(() => [backendServer('srv-1', 'EU Main')]);
    await renderPage();
    await screen.findByText('EU Main');

    const link = screen.getAllByRole('link', { name: /^Сервер EU Main: / })[0] as HTMLElement;
    expect(link).toHaveAttribute('href', '/servers/srv-1');
    expect(link).toHaveAccessibleName(/Narva/);
    expect(link).toHaveAccessibleName(/работает/);
  });

  it('shows slot, port, build, memory and the live players from the backend fields', async () => {
    mockApi(() => [backendServer('srv-1', 'EU Main')], { players: 37 });
    await renderPage();
    await screen.findByText('EU Main');

    expect(screen.getByText(/слот 1 · порт 7788 · сборка 22075/)).toBeInTheDocument();
    expect(screen.getByText('память до 8 ГБ')).toBeInTheDocument();
    expect(screen.getByText('37/80')).toBeInTheDocument();
    expect(screen.getAllByText('United States Army').length).toBeGreaterThan(0);
  });

  it('has a single level-one heading and named row actions', async () => {
    mockApi(() => [backendServer('srv-1', 'EU Main')], { permissions: LIFECYCLE });
    await renderPage();
    await screen.findByText('EU Main');

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Пуск' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Стоп' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Рестарт' })).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Открыть' })).toBeInTheDocument();
  });

  it('offers installing the first server when the list is empty', async () => {
    mockApi(() => []);
    await renderPage();
    const title = await screen.findByText('Серверов пока нет');
    expect(title.closest('[data-variant]')).toHaveAttribute('data-variant', 'initial');
  });

  it('gives a no-match search its own empty state with a reset', async () => {
    mockApi(() => [backendServer('srv-1', 'EU Main')]);
    await renderPage();
    await screen.findByText('EU Main');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Enter' });
    expect(await screen.findByText('Ничего не нашлось')).toBeInTheDocument();
  });

  it('shows a failed list as a banner with a retry, not as an empty fleet', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('boom', { status: 500 }))),
    );
    await renderPage();
    expect(await screen.findByText('Не удалось получить список серверов')).toBeInTheDocument();
    expect(screen.queryByText('Серверов пока нет')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('keeps a server in the list when its state read fails', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith('/state')) return Promise.resolve(new Response('x', { status: 502 }));
      return Promise.resolve(ok({ items: [backendServer('srv-1', 'EU Main')], next_cursor: null }));
    });
    vi.stubGlobal('fetch', fetchMock);
    await renderPage();
    expect(await screen.findByText('EU Main')).toBeInTheDocument();
    expect(screen.queryByText('Не удалось получить список серверов')).not.toBeInTheDocument();
    expect(screen.getByText('Карта не выбрана')).toBeInTheDocument();
  });
});

describe('ServersPage — actions', () => {
  it('asks to confirm a stop with the live player count and posts only after it', async () => {
    const fetchMock = mockApi(() => [backendServer('srv-1', 'EU Main')], {
      players: 37,
      permissions: LIFECYCLE,
    });
    await renderPage();
    await screen.findByText('EU Main');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Стоп' }));
    });
    expect(await screen.findByText(/Сейчас на сервере игроков: 37/)).toBeInTheDocument();
    expect(posts(fetchMock)).toHaveLength(0);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Остановить' }));
    });
    expect(posts(fetchMock).map((call) => call[0])).toEqual(['/api/v1/servers/srv-1/stop']);
  });

  it('sends nothing when a restart confirmation is cancelled', async () => {
    const fetchMock = mockApi(() => [backendServer('srv-1', 'EU Main')], {
      permissions: LIFECYCLE,
    });
    await renderPage();
    await screen.findByText('EU Main');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Рестарт' }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Отмена' }));
    });
    expect(posts(fetchMock)).toHaveLength(0);
  });

  it('hides the actions the viewer has no permission for', async () => {
    mockApi(() => [backendServer('srv-1', 'EU Main')], { permissions: ['server:restart'] });
    await renderPage();
    await screen.findByText('EU Main');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Рестарт' })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: 'Пуск' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Стоп' })).not.toBeInTheDocument();
  });

  it('refreshes after «Пуск» and keeps start disabled while the server boots', async () => {
    let state = 'stopped';
    const fetchMock = mockApi(() => [backendServer('srv-1', 'EU Main', state)], {
      permissions: LIFECYCLE,
      onPost: () => {
        state = 'starting';
        return new Response('{}', { status: 202 });
      },
    });
    await renderPage();
    await screen.findByText('EU Main');
    const reads = () =>
      fetchMock.mock.calls.filter((call) => call[0] === '/api/v1/servers?limit=200').length;
    const before = reads();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Пуск' }));
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(screen.getByRole('button', { name: 'Пуск' })).toBeDisabled();
  });

  it('shows the backend refusal in words on its own banner', async () => {
    mockApi(() => [backendServer('srv-1', 'EU Main')], {
      permissions: LIFECYCLE,
      onPost: () =>
        ok({ code: 'conflict', message: 'Server is busy', details: null, request_id: null }, 409),
    });
    await renderPage();
    await screen.findByText('EU Main');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Стоп' }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Остановить' }));
    });
    expect(await screen.findByText(/Не удалось выполнить «Стоп»/)).toBeInTheDocument();
    expect(screen.queryByText('Не удалось получить список серверов')).not.toBeInTheDocument();
  });
});

describe('ServersPage — summary and filters', () => {
  const FLEET = () => [
    backendServer('srv-1', 'EU Main'),
    backendServer('srv-2', 'NA Main'),
    backendServer('srv-3', 'Old', 'stopped'),
  ];

  it('counts running servers and the players on them only', async () => {
    mockApi(FLEET, { players: 20 });
    await renderPage();
    expect(
      await screen.findByRole('button', { name: 'Показать работающие серверы, 2' }),
    ).toBeTruthy();
    expect(screen.getByText('40')).toBeTruthy();
  });

  it('the «Остановлены» tab keeps only stopped servers', async () => {
    mockApi(FLEET);
    await renderPage();
    await screen.findByText('EU Main');

    fireEvent.click(screen.getByRole('tab', { name: /Остановлены/ }));
    expect(screen.queryByText('EU Main')).not.toBeInTheDocument();
    expect(screen.getByText('Old')).toBeInTheDocument();
  });

  it('puts a state edge on a running card and none on a stopped one', async () => {
    mockApi(FLEET);
    await renderPage();
    await screen.findByText('EU Main');
    const cardOf = (name: string) =>
      screen.getAllByRole('link', { name: new RegExp(`^Сервер ${name}: `) })[0]?.closest('li');
    expect(cardOf('EU Main')?.className).toContain('--color-good');
    expect(cardOf('Old')?.className ?? '').not.toContain('inset_4px');
  });
});
