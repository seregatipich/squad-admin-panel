// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { deferred } from '@/test-support';
import ClanDetailPage from './page';

const TEST_TIMEOUT_MS = 15_000;

const CLAN = {
  id: '00000000-0000-0000-0000-0000000000c1',
  name: 'Альфа',
  tags: ['ALF'],
  description: 'Описание клана',
  is_public: true,
  max_priority_slots: 10,
  priority_count: 0,
  priority_expires_at: null,
  primary_server_id: null,
};

function json(body: unknown): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
}

function mockFetch() {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/api/v1/clans/00000000-0000-0000-0000-0000000000c1?include=none')
      return json(CLAN);
    if (url === '/api/v1/clans/00000000-0000-0000-0000-0000000000c1/online')
      return json({ clan_id: '00000000-0000-0000-0000-0000000000c1', servers: [] });
    if (url.startsWith('/api/v1/clans/00000000-0000-0000-0000-0000000000c1/matches')) {
      return json({
        clan_id: '00000000-0000-0000-0000-0000000000c1',
        items: [],
        next_cursor: null,
        limit: 20,
      });
    }
    if (url === '/api/v1/servers') return json({ items: [] });
    if (url === '/api/v1/me') return json({ can_manage_clans: true });
    return Promise.resolve(new Response(null, { status: 404 }));
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ClanDetailPage', () => {
  it('is a valid React component', () => {
    expect(ClanDetailPage).toBeDefined();
    expect(typeof ClanDetailPage).toBe('function');
  });

  it(
    'keeps the clan settings draft across the page’s one-second session ticker',
    async () => {
      // The ticker runs only while somebody is online: one member is, five minutes into their session.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date('2026-07-01T10:05:00.000Z'));
      const defaultFetch = mockFetch();
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url === `/api/v1/clans/${CLAN.id}/online`) {
            return json({
              clan_id: CLAN.id,
              servers: [
                {
                  server_id: 'srv-1',
                  server_name: 'Сервер 1',
                  server_slug: 'srv-1',
                  members: [
                    {
                      player_id: 'p-1',
                      name: 'Рядовой',
                      team: null,
                      squad: null,
                      session_started_at: '2026-07-01T10:00:00.000Z',
                    },
                  ],
                },
              ],
            });
          }
          return defaultFetch(input);
        }),
      );
      const params = Promise.resolve({ id: CLAN.id });
      await act(async () => {
        render(
          <Suspense fallback={null}>
            <ClanDetailPage params={params} />
          </Suspense>,
        );
      });

      const nameInput = await screen.findByDisplayValue('Альфа');
      const sessionBefore = (await screen.findByText(/^\d{2}:\d{2}$/)).textContent;
      fireEvent.change(nameInput, { target: { value: 'Альфа Прайм' } });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });

      expect(screen.getByText(/^\d{2}:\d{2}$/).textContent).not.toBe(sessionBefore);
      expect(screen.getByDisplayValue('Альфа Прайм')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it('loads the header without the roster and fetches /me once for the page and roster (#522)', async () => {
    const fetchSpy = mockFetch();
    vi.stubGlobal('fetch', fetchSpy);
    const params = Promise.resolve({ id: '00000000-0000-0000-0000-0000000000c1' });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <ClanDetailPage params={params} />
        </Suspense>,
      );
    });

    expect(await screen.findByDisplayValue('Альфа')).toBeInTheDocument();
    const urls = fetchSpy.mock.calls.map(([input]) =>
      typeof input === 'string' ? input : String(input),
    );
    expect(urls).toContain('/api/v1/clans/00000000-0000-0000-0000-0000000000c1?include=none');
    expect(urls.filter((url) => url === '/api/v1/me')).toHaveLength(1);
  });

  it('rejects a non-UUID clan id instead of interpolating it into API paths (#514)', async () => {
    const fetchSpy = mockFetch();
    vi.stubGlobal('fetch', fetchSpy);
    const params = Promise.resolve({ id: '../../admin' });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <ClanDetailPage params={params} />
        </Suspense>,
      );
    });

    expect(await screen.findByText('Некорректный идентификатор клана.')).toBeInTheDocument();
    const clanUrls = fetchSpy.mock.calls
      .map(([input]) => (typeof input === 'string' ? input : String(input)))
      .filter((url) => url.startsWith('/api/v1/clans/'));
    expect(clanUrls).toEqual([]);
  });
});

function matchItem(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'match-1',
    server_id: 'srv-1',
    server_name: 'Сервер 1',
    server_slug: null,
    layer: null,
    map: 'InitialMap',
    team1_faction: null,
    team2_faction: null,
    team1_tickets: null,
    team2_tickets: null,
    winner: null,
    is_seed: false,
    started_at: '2026-07-01T10:00:00.000Z',
    ended_at: null,
    duration_seconds: null,
    clan_participants_count: 1,
    participants: [],
    ...overrides,
  };
}

describe('ClanDetailPage — race between loadMatches() calls (#519)', () => {
  it('ignores a stale "Показать ещё" response that resolves after a newer server-filter load', async () => {
    const firstPage = {
      clan_id: CLAN.id,
      items: [
        matchItem({
          id: 'match-1',
          server_id: 'srv-1',
          server_name: 'Сервер 1',
          map: 'InitialMap',
        }),
        matchItem({
          id: 'match-2',
          server_id: 'srv-2',
          server_name: 'Сервер 2',
          map: 'OtherServerMap',
        }),
      ],
      next_cursor: 'CURSOR_1',
      limit: 20,
    };
    const filteredPage = {
      clan_id: CLAN.id,
      items: [
        matchItem({
          id: 'match-3',
          server_id: 'srv-2',
          server_name: 'Сервер 2',
          map: 'FilteredMap',
        }),
      ],
      next_cursor: null,
      limit: 20,
    };

    let matchesCalls = 0;
    const staleLoadMore = deferred<Response>();
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === `/api/v1/clans/${CLAN.id}?include=none`) return json(CLAN);
      if (url === `/api/v1/clans/${CLAN.id}/online`) return json({ clan_id: CLAN.id, servers: [] });
      if (url === '/api/v1/servers') return json({ items: [] });
      if (url === '/api/v1/me') return json({ can_manage_clans: true });
      if (url.startsWith(`/api/v1/clans/${CLAN.id}/matches`)) {
        matchesCalls += 1;
        if (matchesCalls === 1) return json(firstPage);
        if (matchesCalls === 2) return staleLoadMore.promise;
        return json(filteredPage);
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const params = Promise.resolve({ id: CLAN.id });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <ClanDetailPage params={params} />
        </Suspense>,
      );
    });
    await openTab('Матчи');

    await screen.findByText('InitialMap');
    await screen.findByText('OtherServerMap');

    fireEvent.click(screen.getByRole('button', { name: /показать ещё/i }));
    await vi.waitFor(() => expect(matchesCalls).toBe(2));

    const select = screen.getByRole('combobox', { name: /сервер матча/i });
    fireEvent.change(select, { target: { value: 'srv-2' } });
    await screen.findByText('FilteredMap');
    expect(screen.queryByText('InitialMap')).not.toBeInTheDocument();
    expect(screen.queryByText('OtherServerMap')).not.toBeInTheDocument();

    staleLoadMore.resolve(
      new Response(
        JSON.stringify({
          clan_id: CLAN.id,
          items: [matchItem({ id: 'match-stale', server_id: 'srv-1', map: 'StaleMap' })],
          next_cursor: 'STALE',
          limit: 20,
        }),
        { status: 200 },
      ),
    );
    await new Promise((r) => setTimeout(r, 20));

    expect(screen.queryByText('StaleMap')).not.toBeInTheDocument();
    expect(screen.getByText('FilteredMap')).toBeInTheDocument();
  });
});

async function renderDetail(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('fetch', fetchMock);
  const params = Promise.resolve({ id: CLAN.id });
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <ClanDetailPage params={params} />
      </Suspense>,
    );
  });
}

/** Вкладки клана: неактивные панели скрыты, поэтому роли внутри ищутся после переключения. */
async function openTab(name: string) {
  fireEvent.click(await screen.findByRole('tab', { name }));
}

function rosterBody(viewerManageLevel: 'full' | 'deputy' | null) {
  return {
    clan_id: CLAN.id,
    items: [],
    total: 0,
    page: 1,
    limit: 25,
    priority_count: 0,
    max_priority_slots: 10,
    viewer_manage_level: viewerManageLevel,
  };
}

/** Routes every request the page makes; `overrides` replace single endpoints. */
function detailFetch(
  overrides: Record<string, () => Promise<Response>> = {},
  options: { canManageClans?: boolean } = {},
) {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    for (const [prefix, handler] of Object.entries(overrides)) {
      if (url.startsWith(prefix)) return handler();
    }
    if (url === `/api/v1/clans/${CLAN.id}?include=none`) return json(CLAN);
    if (url === `/api/v1/clans/${CLAN.id}/online`) return json({ clan_id: CLAN.id, servers: [] });
    if (url === '/api/v1/servers') return json({ items: [] });
    if (url === '/api/v1/me') return json({ can_manage_clans: options.canManageClans ?? false });
    if (url.startsWith(`/api/v1/clans/${CLAN.id}/matches`)) {
      return json({ clan_id: CLAN.id, items: [], next_cursor: null, limit: 20 });
    }
    if (url.startsWith(`/api/v1/clans/${CLAN.id}/members`)) return json(rosterBody(null));
    return Promise.resolve(new Response(null, { status: 404 }));
  });
}

describe('ClanDetailPage — ошибки загрузки', () => {
  it('показывает ошибку истории матчей с повтором вместо вечного скелета', async () => {
    let matchesCalls = 0;
    await renderDetail(
      detailFetch({
        [`/api/v1/clans/${CLAN.id}/matches`]: () => {
          matchesCalls += 1;
          if (matchesCalls === 1) return Promise.resolve(new Response(null, { status: 500 }));
          return json({
            clan_id: CLAN.id,
            items: [matchItem({ map: 'RetriedMap' })],
            next_cursor: null,
            limit: 20,
          });
        },
      }),
    );
    await openTab('Матчи');

    expect(await screen.findByText('Не удалось загрузить историю матчей')).toBeInTheDocument();
    expect(screen.getByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByText('У клана пока нет матчей')).not.toBeInTheDocument();

    const banner = screen.getByText('Не удалось загрузить историю матчей').closest('[role]');
    fireEvent.click(within(banner as HTMLElement).getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('RetriedMap')).toBeInTheDocument();
    expect(screen.queryByText('Не удалось загрузить историю матчей')).not.toBeInTheDocument();
  });

  it('не затирает свежую карточку клана ответом более раннего повтора', async () => {
    let clanCalls = 0;
    const staleRetry = deferred<Response>();
    await renderDetail(
      detailFetch({
        [`/api/v1/clans/${CLAN.id}?include=none`]: () => {
          clanCalls += 1;
          if (clanCalls === 1) return Promise.resolve(new Response(null, { status: 500 }));
          if (clanCalls === 2) return staleRetry.promise;
          return json({ ...CLAN, name: 'Свежее имя' });
        },
      }),
    );

    const banner = (await screen.findByText('Не удалось загрузить клан')).closest('[role]');
    const retry = within(banner as HTMLElement).getByRole('button', { name: 'Повторить' });
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    expect(await screen.findByRole('heading', { name: 'Свежее имя' })).toBeInTheDocument();
    await act(async () => {
      staleRetry.resolve(new Response(JSON.stringify({ ...CLAN, name: 'Старое имя' })));
    });

    expect(screen.getByRole('heading', { name: 'Свежее имя' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Старое имя' })).not.toBeInTheDocument();
  });

  it('не показывает ошибку более раннего повтора поверх загруженной карточки', async () => {
    let clanCalls = 0;
    const staleRetry = deferred<Response>();
    await renderDetail(
      detailFetch({
        [`/api/v1/clans/${CLAN.id}?include=none`]: () => {
          clanCalls += 1;
          if (clanCalls === 1) return Promise.resolve(new Response(null, { status: 500 }));
          if (clanCalls === 2) return staleRetry.promise;
          return json(CLAN);
        },
      }),
    );

    const banner = (await screen.findByText('Не удалось загрузить клан')).closest('[role]');
    const retry = within(banner as HTMLElement).getByRole('button', { name: 'Повторить' });
    await act(async () => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });
    expect(await screen.findByRole('heading', { name: 'Альфа' })).toBeInTheDocument();
    await act(async () => {
      staleRetry.resolve(new Response(null, { status: 500 }));
    });

    expect(screen.queryByText('Не удалось загрузить клан')).not.toBeInTheDocument();
  });

  it('отменяет запрос карточки клана, когда id становится некорректным', async () => {
    const base = detailFetch();
    const clanSignals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === `/api/v1/clans/${CLAN.id}?include=none`) {
          clanSignals.push(init?.signal);
          return deferred<Response>().promise;
        }
        return base(input);
      }),
    );
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <Suspense fallback={null}>
          <ClanDetailPage params={Promise.resolve({ id: CLAN.id })} />
        </Suspense>,
      );
    });
    await waitFor(() => expect(clanSignals).toHaveLength(1));
    expect(clanSignals[0]?.aborted).toBe(false);

    await act(async () => {
      view.rerender(
        <Suspense fallback={null}>
          <ClanDetailPage params={Promise.resolve({ id: '../../admin' })} />
        </Suspense>,
      );
    });

    expect(await screen.findByText('Некорректный идентификатор клана.')).toBeInTheDocument();
    expect(clanSignals[0]?.aborted).toBe(true);
  });

  it('не оставляет строки прежнего фильтра и курсор, если смена фильтра не загрузилась', async () => {
    let matchesCalls = 0;
    await renderDetail(
      detailFetch({
        '/api/v1/servers': () =>
          json({
            items: [
              { id: 'srv-1', display_name: 'Сервер 1' },
              { id: 'srv-2', display_name: 'Сервер 2' },
            ],
          }),
        [`/api/v1/clans/${CLAN.id}/matches`]: () => {
          matchesCalls += 1;
          if (matchesCalls === 1) {
            return json({
              clan_id: CLAN.id,
              items: [matchItem({ map: 'InitialMap' })],
              next_cursor: 'CURSOR_1',
              limit: 20,
            });
          }
          return Promise.resolve(new Response(null, { status: 500 }));
        },
      }),
    );
    await openTab('Матчи');

    await screen.findByText('InitialMap');
    fireEvent.change(await screen.findByRole('combobox', { name: /сервер матча/i }), {
      target: { value: 'srv-2' },
    });

    expect(await screen.findByText('Не удалось загрузить историю матчей')).toBeInTheDocument();
    expect(screen.queryByText('InitialMap')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /показать ещё/i })).not.toBeInTheDocument();
  });

  it('показывает ошибку списка онлайна, пока он ни разу не загрузился', async () => {
    await renderDetail(
      detailFetch({
        [`/api/v1/clans/${CLAN.id}/online`]: () =>
          Promise.resolve(new Response(null, { status: 500 })),
      }),
    );

    expect(await screen.findByText('Не удалось загрузить список онлайна')).toBeInTheDocument();
    expect(screen.queryByText('Никого нет в игре')).not.toBeInTheDocument();
  });

  it('не показывает колонки «Команда» и «Отряд» онлайна: API их не заполняет', async () => {
    await renderDetail(
      detailFetch({
        [`/api/v1/clans/${CLAN.id}/online`]: () =>
          json({
            clan_id: CLAN.id,
            servers: [
              {
                server_id: 'srv-1',
                server_name: 'Сервер 1',
                server_slug: 'srv-1',
                members: [
                  {
                    player_id: 'p-1',
                    name: 'Рядовой',
                    team: null,
                    squad: null,
                    session_started_at: '2026-07-01T10:00:00.000Z',
                  },
                ],
              },
            ],
          }),
      }),
    );

    const table = await screen.findByRole('table', { name: /Участники клана на сервере/ });
    expect(within(table).queryByRole('columnheader', { name: 'Команда' })).not.toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: 'Отряд' })).not.toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Участник' })).toBeInTheDocument();
  });
});

describe('ClanDetailPage — публичная страница клана для главы и заместителя', () => {
  it.each(['full', 'deputy'] as const)(
    'даёт переключатель видимости вьюеру с правом %s без can_manage_clans',
    async (level) => {
      await renderDetail(
        detailFetch({ [`/api/v1/clans/${CLAN.id}/members`]: () => json(rosterBody(level)) }),
      );
      await openTab('Настройки');

      expect(
        await screen.findByRole('switch', { name: 'Публичная страница клана' }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Настройки клана' })).not.toBeInTheDocument();
    },
  );

  it('не показывает карточку рядовому участнику', async () => {
    await renderDetail(detailFetch());

    await screen.findAllByText(/^Приоритет:/);
    expect(
      screen.queryByRole('switch', { name: 'Публичная страница клана' }),
    ).not.toBeInTheDocument();
  });

  it('не дублирует переключатель для can_manage_clans: он уже в настройках клана', async () => {
    await renderDetail(
      detailFetch(
        { [`/api/v1/clans/${CLAN.id}/members`]: () => json(rosterBody('full')) },
        { canManageClans: true },
      ),
    );
    await openTab('Настройки');

    expect(await screen.findByRole('switch', { name: 'Публичный клан' })).toBeInTheDocument();
    expect(
      screen.queryByRole('switch', { name: 'Публичная страница клана' }),
    ).not.toBeInTheDocument();
  });
});

describe('ClanDetailPage — match server filter (#523)', () => {
  it('offers every known server even when loaded matches come from one server', async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === `/api/v1/clans/${CLAN.id}?include=none`) return json(CLAN);
      if (url === `/api/v1/clans/${CLAN.id}/online`) return json({ clan_id: CLAN.id, servers: [] });
      if (url === '/api/v1/servers') {
        return json({
          items: [
            { id: 'srv-1', display_name: 'Сервер 1' },
            { id: 'srv-2', display_name: 'Сервер 2' },
          ],
        });
      }
      if (url === '/api/v1/me') return json({ can_manage_clans: false });
      if (url.startsWith(`/api/v1/clans/${CLAN.id}/matches`)) {
        return json({
          clan_id: CLAN.id,
          items: [matchItem({ id: 'match-1', server_id: 'srv-1', map: 'InitialMap' })],
          next_cursor: 'MORE',
          limit: 20,
        });
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const params = Promise.resolve({ id: CLAN.id });
    await act(async () => {
      render(
        <Suspense fallback={null}>
          <ClanDetailPage params={params} />
        </Suspense>,
      );
    });
    await openTab('Матчи');

    await screen.findByText('InitialMap');
    const select = await screen.findByRole('combobox', { name: /сервер матча/i });
    expect(select).toHaveTextContent('Сервер 2');
  });
});
