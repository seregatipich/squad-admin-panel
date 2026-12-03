// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/dashboard'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/lib/dal', () => ({
  requireSession: vi.fn().mockResolvedValue({
    steam_id64: '1',
    canonical_name: 'T',
    permissions: ['servers.view'],
  }),
}));

let refreshAllFromPage: (() => Promise<void>) | undefined;
vi.mock('./use-dashboard-data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./use-dashboard-data')>();
  return {
    ...actual,
    useDashboardData: () => {
      const value = actual.useDashboardData();
      refreshAllFromPage = value.refreshAll;
      return value;
    },
  };
});

import DashboardPage from './page';

function backendServer(id: string, name: string, state: string) {
  return {
    id,
    name,
    slot: id === 's1' ? 1 : 2,
    custom_ports: null,
    desired_state: state === 'running' ? 'running' : 'stopped',
    observed_state: state,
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
}

const SERVERS = [
  backendServer('s1', 'Первый', 'running'),
  backendServer('s2', 'Второй', 'stopped'),
];

const STATE = {
  server_id: 's1',
  at: null,
  stale: false,
  last_event_id: 1,
  match_id: null,
  info: {
    name: 'Первый',
    layer: 'Narva_RAAS_v1',
    players: 42,
    max_players: 80,
    public_queue: 0,
    reserved_queue: 0,
    play_time_s: 10,
  },
  teams: [],
  squads: [],
  players: [],
};

const AUDIT = [
  {
    id: 'a1',
    created_at: '2026-08-22T10:00:00.000Z',
    actor_kind: 'system',
    action_type: 'server.restart',
    target_type: 'server',
    target_id: 'abcdef1234',
    status_code: 200,
  },
];

const ALL_PERMISSIONS = ['host:manage', 'server:restart', 'server:view', 'events:view'];

interface FetchCall {
  url: string;
  init?: RequestInit;
}

type RouteBody = { status?: number; body?: unknown };

/**
 * Отвечает на все запросы дашборда; неизвестный адрес получает 404, чтобы забытый маршрут был виден по пустому блоку.
 */
function stubFetch(routes: Record<string, RouteBody>): FetchCall[] {
  const calls: FetchCall[] = [];
  const defaults: Record<string, RouteBody> = {
    '/api/v1/me': { body: { permissions: ALL_PERMISSIONS } },
    '/api/v1/servers/s1/state': { body: STATE },
    '/api/v1/servers': { body: { items: SERVERS } },
    '/api/v1/audit': { body: { items: AUDIT } },
  };
  const table = { ...defaults, ...routes };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const key = Object.keys(table)
        .sort((a, b) => b.length - a.length)
        .find((prefix) => url.startsWith(prefix));
      const route = key ? table[key] : undefined;
      const status = route?.status ?? (route ? 200 : 404);
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => route?.body,
      } as Response;
    }),
  );

  return calls;
}

async function renderDashboard() {
  const view = render(<DashboardPage />);
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  refreshAllFromPage = undefined;
});

describe('DashboardPage', () => {
  it('is a valid React component', () => {
    expect(DashboardPage).toBeDefined();
    expect(typeof DashboardPage).toBe('function');
  });

  it('does not repeat the page title that the shell breadcrumb already shows', async () => {
    stubFetch({});
    await renderDashboard();

    expect(screen.queryByRole('heading', { level: 1, name: 'Панель' })).not.toBeInTheDocument();
    expect(screen.queryByText('Всё в норме')).not.toBeInTheDocument();
    expect(screen.queryByText('42 игрока на 1 сервере. Тревог нет.')).not.toBeInTheDocument();
    expect(screen.getAllByText('42').length).toBeGreaterThan(0);
  });

  it('announces the server list as loading before the first response arrives', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    );
    render(<DashboardPage />);

    expect(screen.getByText('Загружаем список серверов')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('Серверов нет')).not.toBeInTheDocument();
  });

  it('offers installing the first server when the list came back empty', async () => {
    stubFetch({ '/api/v1/servers': { body: { items: [] } } });
    await renderDashboard();

    expect(screen.getByText('Серверов нет')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Установить первый' })).toHaveAttribute(
      'href',
      '/servers/new',
    );
  });

  it('reports a failed server request and retries on demand', async () => {
    const calls = stubFetch({ '/api/v1/servers': { status: 503 } });
    await renderDashboard();

    // Панели аналитики тоже сообщают об ошибке, поэтому баннер ищется по тексту, а не по роли.
    const banner = screen
      .getByText('Список серверов не загрузился')
      .closest<HTMLElement>('[role="alert"]');
    if (!banner) throw new Error('ошибка списка серверов показана не баннером');

    const before = calls.filter((c) => c.url === '/api/v1/servers').length;
    await act(async () => {
      fireEvent.click(within(banner).getByRole('button', { name: 'Повторить' }));
    });
    expect(calls.filter((c) => c.url === '/api/v1/servers').length).toBeGreaterThan(before);
  });

  it('shows servers as cards and links each card to its page', async () => {
    stubFetch({});
    await renderDashboard();

    const grid = screen.getByRole('list', { name: 'Серверы' });
    expect(within(grid).queryByText('Карта / слой')).not.toBeInTheDocument();
    expect(within(grid).queryByText('CPU / RAM')).not.toBeInTheDocument();

    const rows = within(grid).getAllByRole('link');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('href', '/servers/s1');
    expect(rows[0]).toHaveAccessibleName(/Первый/);
    expect(within(grid).queryByRole('button', { name: 'Перезапуск' })).not.toBeInTheDocument();
  });

  it('lists servers in the API order — no client-side sorting', async () => {
    stubFetch({});
    await renderDashboard();

    const grid = screen.getByRole('list', { name: 'Серверы' });
    const cardLinks = within(grid).getAllByRole('link', { name: /^Сервер / });
    expect(cardLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/servers/s1',
      '/servers/s2',
    ]);
    expect(cardLinks[0]).toHaveAccessibleName(/^Сервер Первый: /);
    expect(cardLinks[1]).toHaveAccessibleName(/^Сервер Второй: /);
  });

  // WCAG 2.5.3: an aria-label on the map link replaced its visible text, breaking voice control.
  it('keeps the visible map and status text inside the card link name', async () => {
    stubFetch({});
    await renderDashboard();

    const grid = screen.getByRole('list', { name: 'Серверы' });
    const link = within(grid).getAllByRole('link', { name: /^Сервер / })[0] as HTMLElement;
    expect(link).not.toHaveAttribute('aria-label');
    expect(link).toHaveAccessibleName(/Narva/);
    expect(link).toHaveAccessibleName(/Работает/);
  });

  it('separates an empty activity feed from one emptied by the filter', async () => {
    stubFetch({});
    await renderDashboard();

    expect(screen.getByText(/перезапустила сервер/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Ошибки' }));
    });

    const empty = screen.getByText('Под фильтр ничего не подходит');
    expect(empty.closest('[data-variant]')).toHaveAttribute('data-variant', 'filtered');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтр' }));
    });
    expect(screen.getByText(/перезапустила сервер/)).toBeInTheDocument();
  });

  /*
   * Строка журнала читается фразой. Код действия и «инфо» не заменяют её,
   * UUID режется, а `localhost` и `days:30` не обрываются на полуслове.
   */
  it('tells who did what, and where, in words', async () => {
    stubFetch({
      '/api/v1/audit': {
        body: {
          items: [
            {
              id: 'a-host',
              created_at: '2026-08-22T10:00:00.000Z',
              actor_kind: 'system',
              actor_system_label: 'auto-prune',
              action_type: 'host.docker_prune',
              target_type: 'host',
              target_id: 'localhost',
              status_code: 502,
              context: { reclaimed_human: '1.2 GB', error: 'диск не ответил' },
            },
            {
              id: 'a-named',
              created_at: '2026-08-22T09:30:00.000Z',
              actor_kind: 'steam',
              actor_name: 'Kot_31',
              actor_player_id: '11111111-1111-4111-8111-111111111111',
              action_type: 'server.restart',
              target_type: 'server',
              target_id: 's1',
              status_code: 200,
            },
            {
              id: 'a-uuid',
              created_at: '2026-08-22T09:00:00.000Z',
              actor_kind: 'system',
              action_type: 'server.restart',
              target_type: 'server',
              target_id: 'c674f105-0824-42df-ac5e-8d043125766f',
              status_code: 200,
            },
            {
              id: 'a-days',
              created_at: '2026-08-22T08:00:00.000Z',
              actor_kind: 'steam',
              action_type: 'settings.chat_flags.retention',
              target_type: 'chat_flags',
              target_id: 'days:30',
              status_code: 200,
            },
          ],
        },
      },
    });
    await renderDashboard();

    const feed = screen.getByRole('list', { name: 'Последние действия' });
    expect(feed).toHaveTextContent('Панель убрала неиспользуемые образы Docker на этом компьютере');
    expect(feed).not.toHaveTextContent(/автоочистка диска/);
    expect(feed).not.toHaveTextContent(/без человека/);
    expect(feed).not.toHaveTextContent(/человек/);
    expect(screen.getByRole('tab', { name: 'Пользователь' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Система' })).toBeInTheDocument();
    expect(screen.getByText('Не удалось')).toHaveAttribute(
      'title',
      'Панель не смогла это сделать (ответ 502)',
    );
    expect(screen.queryByText('инфо')).not.toBeInTheDocument();
    expect(screen.queryByText('host · localhost')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /убрала неиспользуемые образы Docker/ }));
    const detail = screen.getByRole('dialog');
    expect(detail).toHaveTextContent('автоочистка диска');
    expect(detail).toHaveTextContent('1.2 GB');
    expect(detail).toHaveTextContent('диск не ответил');
    expect(detail).toHaveTextContent('host.docker_prune');
    expect(detail).toHaveTextContent('502');
    expect(detail).not.toHaveTextContent(/без человека/);
    expect(screen.queryByText('host · localhos')).not.toBeInTheDocument();

    const person = screen.getByRole('link', { name: 'Kot_31' });
    expect(person).toHaveAttribute('href', '/all-players/11111111-1111-4111-8111-111111111111');
    expect(screen.getByRole('link', { name: 'Первый' })).toHaveAttribute('href', '/servers/s1');

    expect(feed).toHaveTextContent('перезапустила сервер c674f105');
    expect(screen.getByRole('link', { name: 'c674f105' })).toHaveAttribute(
      'href',
      '/servers/c674f105-0824-42df-ac5e-8d043125766f',
    );
    expect(screen.queryByText(/c674f105-0824/)).not.toBeInTheDocument();
    expect(screen.getByText(/на 30 дней/)).toBeInTheDocument();
    expect(screen.queryByText('chat_flags · days:30')).not.toBeInTheDocument();
  });

  /*
   * Карточка серверов стояла на `h-full` и вытягивалась под карточку хоста: пустота под тремя строками.
   * Журнал стоит в той же колонке сразу под серверами, а не в следующей строке сетки.
   */

  /*
   * Регрессия: карточка хоста вечно крутила скелетоны, когда агент лежал и данные не придут.
   */

  /*
   * Регрессия: ошибки info/metrics/audit/ready/workers молча проглатывались, и панель вечно крутила «Загружаем метрики хоста».
   */

  it('shows the initial empty state when the audit feed itself is empty', async () => {
    stubFetch({ '/api/v1/audit': { body: { items: [] } } });
    await renderDashboard();

    const empty = screen.getByText('Действий пока нет');
    expect(empty.closest('[data-variant]')).toHaveAttribute('data-variant', 'initial');
  });

  describe('polling (DASH-546 / DASH-1334 / DASH-544)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('does not poll while the tab is hidden', async () => {
      const calls = stubFetch({});
      vi.useFakeTimers();
      render(<DashboardPage />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      const before = calls.filter((c) => c.url.startsWith('/api/v1/servers')).length;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000 * 5);
      });
      expect(calls.filter((c) => c.url.startsWith('/api/v1/servers')).length).toBe(before);

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(calls.filter((c) => c.url.startsWith('/api/v1/servers')).length).toBeGreaterThan(
        before,
      );
    });

    it('skips a tick instead of overlapping when the previous poll is still in flight', async () => {
      let resolveServers: (() => void) | undefined;
      const calls: FetchCall[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((url: string, init?: RequestInit) => {
          calls.push({ url, init });
          if (url.startsWith('/api/v1/servers')) {
            return new Promise<Response>((resolve) => {
              resolveServers = () =>
                resolve({
                  ok: true,
                  status: 200,
                  json: async () => ({ items: SERVERS }),
                } as Response);
            });
          }
          if (url.startsWith('/api/v1/host/info')) {
            return Promise.resolve({ ok: false, status: 500, json: async () => null } as Response);
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => {
              if (url.startsWith('/api/v1/host/bridge-status')) {
                return { connected: true };
              }
              if (url.startsWith('/api/v1/audit')) return { items: [] };
              if (url.startsWith('/api/v1/health/dependencies'))
                return { status: 'ok', checks: {} };
              if (url.startsWith('/api/v1/health/workers')) return { items: [] };
              return null;
            },
          } as Response);
        }),
      );
      vi.useFakeTimers();
      render(<DashboardPage />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      const before = calls.filter((c) => c.url.startsWith('/api/v1/servers')).length;
      expect(before).toBe(1);

      // The server list polls every 15 s; two ticks while the first request is unresolved must not start a second one.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000 * 2);
      });
      expect(calls.filter((c) => c.url.startsWith('/api/v1/servers')).length).toBe(1);

      await act(async () => {
        resolveServers?.();
        await vi.advanceTimersByTimeAsync(0);
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(calls.filter((c) => c.url.startsWith('/api/v1/servers')).length).toBeGreaterThan(1);
    });
  });
});

describe('DashboardPage — failed polls never keep stale data (DASH-545)', () => {
  async function refresh() {
    await act(async () => {
      await refreshAllFromPage?.();
    });
  }

  it('replaces the server tiles with a dash instead of the last good numbers', async () => {
    stubFetch({});
    await renderDashboard();
    expect(screen.getAllByText('42').length).toBeGreaterThan(0);

    stubFetch({ '/api/v1/servers': { status: 503 } });
    await refresh();

    expect(screen.queryAllByText('42')).toHaveLength(0);
    expect(screen.getByText('Нужно вмешательство')).toBeInTheDocument();
    expect(screen.getByText('Серверы: не удалось получить список')).toBeInTheDocument();
    expect(screen.queryByText('Игроков онлайн')).not.toBeInTheDocument();
  });

  it('marks the activity feed as stale when a refresh fails but old rows remain', async () => {
    stubFetch({});
    await renderDashboard();
    expect(screen.getByText(/перезапустила сервер/)).toBeInTheDocument();

    stubFetch({ '/api/v1/audit': { status: 500 } });
    await refresh();

    expect(screen.getByText(/перезапустила сервер/)).toBeInTheDocument();
    expect(screen.getByText('Журнал не обновился')).toBeInTheDocument();
  });
});
