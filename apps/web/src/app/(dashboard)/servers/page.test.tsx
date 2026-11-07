// @vitest-environment happy-dom
import type { LogSourceSummary } from '@squad/shared-types';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));

import ServersPage from './page';

function makeServer(overrides: {
  id: string;
  display_name: string;
  tags: string[];
  runtime?: string;
  log_source?: LogSourceSummary | null;
}) {
  return {
    slug: overrides.display_name.toLowerCase().replace(/\s+/g, '-'),
    status: 'running',
    created_at: '2026-07-01T00:00:00.000Z',
    updated_at: '2026-07-01T00:00:00.000Z',
    rcon_state: null as string | null,
    player_count: null as number | null,
    last_poll_at: null,
    seeding: null,
    ...overrides,
  };
}

function mockServersFetch(
  items = [
    makeServer({ id: 'srv-1', display_name: 'EU Main', tags: ['eu'] }),
    makeServer({ id: 'srv-2', display_name: 'NA Main', tags: ['na'] }),
  ],
) {
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/v1/servers') {
      return Promise.resolve(
        new Response(JSON.stringify({ items, total: items.length }), { status: 200 }),
      );
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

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
  it('is a valid React component', () => {
    expect(ServersPage).toBeDefined();
    expect(typeof ServersPage).toBe('function');
  });

  // WCAG 2.5.3: the map link's name must contain its visible text, not replace it.
  it('names each card link after the server and keeps its visible text in the name', async () => {
    mockServersFetch();
    await renderPage();
    await screen.findByText('EU Main');

    const link = screen.getAllByRole('link', { name: /^Сервер EU Main: / })[0] as HTMLElement;
    expect(link).toHaveAttribute('href', '/servers/srv-1');
    expect(link).not.toHaveAttribute('aria-label');
    expect(link).toHaveAccessibleName(/Карта не выбрана/);
    expect(link).toHaveAccessibleName(/работает/i);
  });

  it('tag filter narrows the server list', async () => {
    mockServersFetch();
    await renderPage();
    expect(await screen.findByText('EU Main')).toBeInTheDocument();
    expect(screen.getByText('NA Main')).toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Фильтр по тегу' }), {
      target: { value: 'eu' },
    });

    expect(screen.getByText('EU Main')).toBeInTheDocument();
    expect(screen.queryByText('NA Main')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('combobox', { name: 'Фильтр по тегу' }), {
      target: { value: '' },
    });
    expect(screen.getByText('NA Main')).toBeInTheDocument();
  });

  it('страница называет себя единственным заголовком первого уровня', async () => {
    mockServersFetch();
    await renderPage();

    const headings = await screen.findAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Серверы');
  });

  it('действия строки доступны по имени, а не только по значку', async () => {
    mockServersFetch();
    await renderPage();
    await screen.findByText('EU Main');

    // Оба сервера в статусе running: «Пуск» недоступен, «Стоп» и «Рестарт» — да,
    // но имя есть у каждой кнопки независимо от доступности.
    expect(screen.getAllByRole('button', { name: 'Пуск' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Стоп' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Рестарт' })).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'Открыть' })).toHaveLength(2);

    expect(screen.getAllByText('работает')).toHaveLength(2);
  });

  it('пустой список предлагает установить первый сервер', async () => {
    mockServersFetch([]);
    await renderPage();

    const title = await screen.findByText('Серверов пока нет');
    expect(title.closest('[data-variant]')).toHaveAttribute('data-variant', 'initial');
    expect(screen.getAllByRole('link', { name: 'Добавить сервер' }).length).toBeGreaterThan(0);
  });

  it('фильтр без совпадений даёт отдельное пустое состояние и сброс', async () => {
    mockServersFetch();
    await renderPage();
    await screen.findByText('EU Main');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Поиск серверов' }), {
      target: { value: 'нет-такого-сервера' },
    });

    const title = await screen.findByText('Ничего не нашлось');
    expect(title.closest('[data-variant]')).toHaveAttribute('data-variant', 'filtered');

    // Сброс возвращает полный список: и в панели инструментов, и в пустом состоянии
    // это одно и то же действие.
    fireEvent.click(screen.getAllByRole('button', { name: 'Сбросить фильтры' })[0]!);
    expect(await screen.findByText('EU Main')).toBeInTheDocument();
  });

  it('ошибка запроса показывается полосой с действием «Повторить»', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('boom', { status: 500 })));
    vi.stubGlobal('fetch', fetchMock);
    await renderPage();

    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('Не удалось получить список серверов');
    expect(banner).toHaveTextContent('HTTP 500');
    // Список не загрузился — это не «серверов нет»: приглашение установить
    // первый сервер под полосой ошибки увело бы оператора заводить дубликат.
    expect(screen.queryByText('Серверов пока нет')).not.toBeInTheDocument();

    fetchMock.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    });
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/servers', expect.anything());
  });
});

describe('ServersPage — внешний сервер', () => {
  it('помечает внешний сервер бейджем и не предлагает ему пуск/стоп', async () => {
    mockServersFetch([
      makeServer({ id: 'srv-ext', display_name: 'RAAS/AAS #1', tags: [], runtime: 'external' }),
      makeServer({ id: 'srv-loc', display_name: 'Local Box', tags: [], runtime: 'container' }),
    ]);
    await renderPage();
    await screen.findByRole('link', { name: 'RAAS/AAS #1' });

    expect(screen.getAllByText('внешний')).toHaveLength(1);
    // Одна строка с кнопками жизненного цикла — контейнерная; у внешней только «Открыть».
    expect(screen.getAllByRole('button', { name: 'Пуск' })).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: 'Открыть' })).toHaveLength(2);
  });

  it('ошибка действия показывается отдельной полосой и переживает опрос списка', async () => {
    const items = [makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] })];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'busy', message: 'Server is busy' }), {
              status: 409,
            }),
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ items, total: 1 }), { status: 200 }));
      }),
    );
    await renderPage();
    await screen.findByText('EU Main');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Стоп' }));
    });
    const dialogButton = await screen.findByRole('button', { name: 'Остановить' });
    await act(async () => {
      fireEvent.click(dialogButton);
    });
    expect(
      await screen.findByText(
        'Не удалось выполнить «Стоп»: Действие конфликтует с текущим состоянием сервера.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Server is busy/)).not.toBeInTheDocument();
    expect(screen.queryByText('Не удалось получить список серверов')).not.toBeInTheDocument();
  });

  it('сетевой сбой действия не остаётся необработанным и показывает сообщение', async () => {
    const items = [makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] })];
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        if (init?.method === 'POST') return Promise.reject(new Error('network down'));
        return Promise.resolve(new Response(JSON.stringify({ items, total: 1 }), { status: 200 }));
      }),
    );
    await renderPage();
    await screen.findByText('EU Main');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Стоп' }));
    });
    const dialogButton = await screen.findByRole('button', { name: 'Остановить' });
    await act(async () => {
      fireEvent.click(dialogButton);
    });
    expect(
      await screen.findByText(
        'Не удалось выполнить «Стоп»: Не удалось связаться с API. Проверьте соединение.',
      ),
    ).toBeInTheDocument();
  });
});

describe('ServersPage — подтверждение, права и установка', () => {
  const lifecyclePermissions = ['server:start', 'server:stop', 'server:restart', 'server:install'];

  function mockFetch(
    getItems: () => ReturnType<typeof makeServer>[],
    permissions: string[],
    onPost?: (url: string) => Response,
  ) {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/v1/me') {
        return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
      }
      if (init?.method === 'POST') {
        return Promise.resolve(onPost?.(url) ?? new Response('{}', { status: 202 }));
      }
      const items = getItems();
      return Promise.resolve(
        new Response(JSON.stringify({ items, total: items.length }), { status: 200 }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  const posts = (fetchMock: ReturnType<typeof mockFetch>) =>
    fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST');

  it('стоп спрашивает подтверждение с числом игроков и не шлёт запрос до него', async () => {
    const running = {
      ...makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] }),
      player_count: 37,
    };
    const fetchMock = mockFetch(() => [running], lifecyclePermissions);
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

  it('отмена подтверждения рестарта ничего не отправляет', async () => {
    const fetchMock = mockFetch(
      () => [makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] })],
      lifecyclePermissions,
    );
    await renderPage();
    await screen.findByText('EU Main');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Рестарт' }));
    });
    await screen.findByText(/будет перезапущен/);
    const dialogButton = screen.getAllByRole('button', { name: 'Отмена' })[0] as HTMLElement;
    await act(async () => {
      fireEvent.click(dialogButton);
    });

    expect(posts(fetchMock)).toHaveLength(0);
  });

  it('скрывает кнопки действий, на которые у пользователя нет права', async () => {
    mockFetch(
      () => [makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] })],
      ['server:view', 'server:restart'],
    );
    await renderPage();
    await screen.findByText('EU Main');

    expect(await screen.findByRole('button', { name: 'Рестарт' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Пуск' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Стоп' })).not.toBeInTheDocument();
  });

  it('после «Пуск» список обновляется и кнопка пуска недоступна, пока сервер стартует', async () => {
    let status = 'stopped';
    const fetchMock = mockFetch(
      () => [{ ...makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] }), status }],
      lifecyclePermissions,
      () => {
        status = 'starting';
        return new Response('{}', { status: 202 });
      },
    );
    await renderPage();
    await screen.findByText('EU Main');
    const listReads = () =>
      fetchMock.mock.calls.filter((call) => call[0] === '/api/v1/servers').length;
    const before = listReads();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Пуск' }));
    });

    await waitFor(() => expect(listReads()).toBeGreaterThan(before));
    expect(screen.getByRole('button', { name: 'Пуск' })).toBeDisabled();
  });

  it('для сервера после неудачной установки вместо «Пуск» предлагает повторить установку', async () => {
    mockFetch(
      () => [
        {
          ...makeServer({ id: 'srv-1', display_name: 'Broken', tags: [] }),
          status: 'failed',
        },
      ],
      lifecyclePermissions,
    );
    await renderPage();
    await screen.findByText('Broken');

    expect(screen.queryByRole('button', { name: 'Пуск' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Повторить установку' })).toHaveAttribute(
      'href',
      '/servers/new?retry=srv-1',
    );
  });
});

describe('ServersPage — сводка и состояние на карточке', () => {
  it('в шапке считает работающие серверы и игроков только на них', async () => {
    mockServersFetch([
      { ...makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] }), player_count: 40 },
      { ...makeServer({ id: 'srv-2', display_name: 'NA Main', tags: [] }), player_count: 12 },
      {
        ...makeServer({ id: 'srv-3', display_name: 'Old', tags: [] }),
        status: 'stopped',
        player_count: 99,
      },
    ]);
    await renderPage();
    expect(
      await screen.findByRole('button', { name: 'Показать работающие серверы, 2' }),
    ).toBeTruthy();
    expect(screen.getByText('52')).toBeTruthy();
    expect(screen.queryByText('151')).not.toBeInTheDocument();
  });

  it('переключатель «Остановлены» оставляет только стоящие серверы', async () => {
    mockServersFetch([
      makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] }),
      { ...makeServer({ id: 'srv-2', display_name: 'NA Main', tags: [] }), status: 'stopped' },
    ]);
    await renderPage();
    await screen.findByText('EU Main');

    fireEvent.click(screen.getByRole('tab', { name: /Остановлены/ }));

    expect(screen.queryByText('EU Main')).not.toBeInTheDocument();
    expect(screen.getByText('NA Main')).toBeInTheDocument();
  });

  it('ставит работающему серверу полосу состояния, а остановленному нет', async () => {
    mockServersFetch([
      makeServer({ id: 'srv-1', display_name: 'EU Main', tags: [] }),
      { ...makeServer({ id: 'srv-2', display_name: 'NA Main', tags: [] }), status: 'stopped' },
    ]);
    await renderPage();
    await screen.findByText('EU Main');
    const cardOf = (name: string) =>
      screen.getAllByRole('link', { name: new RegExp(`^Сервер ${name}: `) })[0]?.closest('li');
    const running = cardOf('EU Main');
    const stopped = cardOf('NA Main');
    expect(running?.className).toContain('--color-good');
    expect(stopped?.className ?? '').not.toContain('inset_4px');
  });
});

describe('ServersPage — состояние источника логов', () => {
  const BADGES = [
    ['not_configured', 'логи не подключены'],
    ['disabled', 'логи отключены'],
    ['no_report', 'нет отчёта'],
    ['connecting', 'подключение'],
    ['connected', 'читается'],
    ['error', 'ошибка'],
    ['stale', 'нет новых строк'],
  ] as const;

  it.each(BADGES)('показывает бейдж состояния %s', async (state, text) => {
    mockServersFetch([
      makeServer({
        id: 'srv-ext',
        display_name: 'RAAS/AAS #1',
        tags: [],
        runtime: 'external',
        log_source: { state, last_line_at: null, error: null },
      }),
    ]);
    await renderPage();
    await screen.findByRole('link', { name: 'RAAS/AAS #1' });

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('не показывает бейдж серверу, размещённому панелью', async () => {
    mockServersFetch([
      makeServer({
        id: 'srv-loc',
        display_name: 'Local Box',
        tags: [],
        runtime: 'container',
        log_source: null,
      }),
    ]);
    await renderPage();
    await screen.findByRole('link', { name: 'Local Box' });

    expect(screen.queryByText('читается')).not.toBeInTheDocument();
    expect(screen.queryByText('логи не подключены')).not.toBeInTheDocument();
  });
});
