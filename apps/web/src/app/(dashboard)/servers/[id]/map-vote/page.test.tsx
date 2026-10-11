// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/servers/srv-1/map-vote'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import MapVotePage from './page';

const STATE = {
  enabled: true,
  selection: 'weighted_random',
  layer_cooldown: 3,
  map_cooldown: 2,
  broadcast_template: null,
  can_edit: true,
  candidates: [
    {
      id: 'c1',
      layer: 'Yehorivka RAAS v11',
      map: 'Yehorivka',
      gamemode: 'RAAS',
      weight: 3,
      enabled: true,
      deprecated: false,
    },
    {
      id: 'c2',
      layer: 'Gorodok RAAS v1',
      map: 'Gorodok',
      gamemode: 'RAAS',
      weight: 1,
      enabled: true,
      deprecated: false,
    },
  ],
};

const PREVIEW = {
  eligible: [
    { layer: 'Yehorivka RAAS v11', weight: 3, probability: 0.75 },
    { layer: 'Gorodok RAAS v1', weight: 1, probability: 0.25 },
  ],
  excluded: [],
  would_pick: 'Yehorivka RAAS v11',
};

const PICKS = {
  picks: [
    {
      id: 'p1',
      match_id: 'm1',
      layer: 'Gorodok RAAS v1',
      selection: 'weighted_random',
      applied: true,
      failure_reason: null,
      created_at: '2026-07-20T10:00:00.000Z',
    },
  ],
};

const VERSIONS = {
  filename: 'map-vote.json',
  can_restore: true,
  versions: [
    {
      id: 'v2',
      sha256: 'b'.repeat(64),
      parent_version_id: 'v1',
      author: 'Иван',
      message: 'изменён пул слоёв (2)',
      created_at: '2026-07-20T11:00:00.000Z',
    },
    {
      id: 'v1',
      sha256: 'a'.repeat(64),
      parent_version_id: null,
      author: 'Иван',
      message: 'изменены правила автовыбора карты',
      created_at: '2026-07-20T10:00:00.000Z',
    },
  ],
};

const LAYERS_POOL = {
  rows: [
    { id: 'l1', name: 'Yehorivka RAAS v11', map: 'Yehorivka', gamemode: 'RAAS', deprecated: false },
    { id: 'l2', name: 'Gorodok RAAS v1', map: 'Gorodok', gamemode: 'RAAS', deprecated: false },
    { id: 'l3', name: 'Narva Skirmish v1', map: 'Narva', gamemode: 'Skirmish', deprecated: false },
  ],
};

function mockFetch(
  squadPermissions: string[] = ['changemap'],
  options: { restore?: () => Response; canRestore?: boolean } = {},
) {
  const fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/v1/layers') {
      return Promise.resolve(new Response(JSON.stringify(LAYERS_POOL), { status: 200 }));
    }
    if (url.includes('/map-vote/preview')) {
      return Promise.resolve(new Response(JSON.stringify(PREVIEW), { status: 200 }));
    }
    if (url.includes('/map-vote/picks')) {
      return Promise.resolve(new Response(JSON.stringify(PICKS), { status: 200 }));
    }
    if (url.includes('/map-vote/versions') && init?.method === 'POST') {
      return Promise.resolve(
        options.restore?.() ??
          new Response(JSON.stringify({ ok: true, count: 2, dropped_layers: [] }), { status: 200 }),
      );
    }
    if (url.includes('/map-vote/versions')) {
      return Promise.resolve(
        new Response(JSON.stringify({ ...VERSIONS, can_restore: options.canRestore ?? true }), {
          status: 200,
        }),
      );
    }
    if (url.endsWith('/map-vote') && (!init || init.method === undefined)) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ ...STATE, can_edit: squadPermissions.includes('changemap') }),
          { status: 200 },
        ),
      );
    }
    if (init?.method === 'PUT') {
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  mockFetch();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderPage() {
  await act(async () => {
    render(
      <Suspense fallback={null}>
        <MapVotePage params={Promise.resolve({ id: 'srv-1' })} />
      </Suspense>,
    );
  });
}

/**
 * Кандидат ищется внутри собственного списка, а не по строке CSS-классов:
 * имя слоя встречается ещё в предпросмотре, в истории и в каталоге, и привязка
 * к оформлению ломалась бы от любой смены вёрстки.
 */
async function findCandidate(layer: string) {
  return within(await screen.findByTestId('candidates-list')).findByText(layer);
}

function findPutCall(urlPart: string): [string, RequestInit] | undefined {
  const calls = (fetch as unknown as { mock: { calls: [string, RequestInit?][] } }).mock.calls;
  return calls.find((call) => call[0].includes(urlPart) && call[1] && call[1].method === 'PUT') as
    | [string, RequestInit]
    | undefined;
}

describe('MapVotePage', () => {
  it('renders candidates and saves settings', async () => {
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    expect(screen.getByTestId('candidates-list')).toHaveTextContent('Gorodok RAAS v1');
    expect(screen.getByTestId('preview-eligible')).toHaveTextContent('75%');
    expect(screen.getByTestId('picks-list')).toHaveTextContent('Gorodok RAAS v1');

    fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));

    await waitFor(() => {
      expect(findPutCall('/map-vote/settings')).toBeDefined();
    });
    const putCall = findPutCall('/map-vote/settings');
    const body = JSON.parse(putCall?.[1].body as string);
    expect(body).toEqual({
      enabled: true,
      selection: 'weighted_random',
      layer_cooldown: 3,
      map_cooldown: 2,
      broadcast_template: null,
    });
  });

  it('shows validation error for weight out of range', async () => {
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');

    fireEvent.change(screen.getByLabelText('Вес Yehorivka RAAS v11'), {
      target: { value: '0' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить кандидатов' }));

    expect(await screen.findByText(/от 1 до 100/)).toBeInTheDocument();
    expect(findPutCall('/map-vote/candidates')).toBeUndefined();
  });

  it('hides mutating controls without the changemap permission', async () => {
    mockFetch([]);
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    expect(screen.queryByRole('button', { name: 'Сохранить настройки' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить кандидатов' })).not.toBeInTheDocument();
    expect(screen.getByText(/Только просмотр/)).toBeInTheDocument();
  });

  it('saves the candidate list after adding a layer from the catalog', async () => {
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');

    fireEvent.change(screen.getByLabelText('Слой из каталога'), {
      target: { value: 'Narva Skirmish v1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить слой' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить кандидатов' }));

    await waitFor(() => {
      expect(findPutCall('/map-vote/candidates')).toBeDefined();
    });
    const putCall = findPutCall('/map-vote/candidates');
    const body = JSON.parse(putCall?.[1].body as string);
    expect(body.candidates).toEqual([
      { layer: 'Yehorivka RAAS v11', weight: 3, enabled: true },
      { layer: 'Gorodok RAAS v1', weight: 1, enabled: true },
      { layer: 'Narva Skirmish v1', weight: 1, enabled: true },
    ]);
  });
});

describe('MapVotePage — история изменений', () => {
  it('показывает версии с автором, сообщением и отпечатком', async () => {
    await renderPage();
    const list = screen.getByTestId('versions-list');
    expect(list).toHaveTextContent('изменён пул слоёв (2)');
    expect(list).toHaveTextContent('Иван');
    // Отпечаток сокращён, полный — в подсказке, как в редакторе конфигов.
    expect(within(list).getByTitle('b'.repeat(64))).toHaveTextContent('bbbbbbbb');
  });

  it('откатывает к выбранной версии и перечитывает состояние', async () => {
    const fetchMock = mockFetch();
    await renderPage();
    const list = screen.getByTestId('versions-list');
    await act(async () => {
      fireEvent.click(within(list).getAllByRole('button', { name: 'Откатить' })[0] as HTMLElement);
    });
    await waitFor(() => expect(screen.getByText(/Откат выполнен: 2 слоёв/)).toBeInTheDocument());
    const restoreCalls = fetchMock.mock.calls.filter(
      (call) =>
        String(call[0]).includes('/map-vote/versions/v2/restore') && call[1]?.method === 'POST',
    );
    expect(restoreCalls).toHaveLength(1);
    expect(JSON.parse(String(restoreCalls[0]?.[1]?.body))).toEqual({ drop_unknown_layers: false });
  });

  it('объясняет пропавшие слои и предлагает откат без них', async () => {
    let call = 0;
    const fetchMock = mockFetch(['changemap'], {
      restore: () => {
        call += 1;
        return call === 1
          ? new Response(
              JSON.stringify({ error: 'unknown_layers_in_version', layers: ['Narva RAAS v1'] }),
              { status: 409 },
            )
          : new Response(
              JSON.stringify({ ok: true, count: 1, dropped_layers: ['Narva RAAS v1'] }),
              {
                status: 200,
              },
            );
      },
    });
    await renderPage();
    const list = screen.getByTestId('versions-list');
    await act(async () => {
      fireEvent.click(within(list).getAllByRole('button', { name: 'Откатить' })[0] as HTMLElement);
    });
    expect(await screen.findByText(/Narva RAAS v1/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Откатить без них' }));
    });
    await waitFor(() => expect(screen.getByText(/пропущено 1/)).toBeInTheDocument());
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/restore'))).toHaveLength(2);
  });

  it('без права changemap историю показывает, а откат — нет', async () => {
    mockFetch([], { canRestore: false });
    await renderPage();
    expect(screen.getByTestId('versions-list')).toHaveTextContent('изменён пул слоёв (2)');
    expect(screen.queryByRole('button', { name: 'Откатить' })).not.toBeInTheDocument();
  });
});

describe('MapVotePage — независимые несохранённые правки (#624)', () => {
  it('сохранение настроек не стирает несохранённую правку в пуле кандидатов', async () => {
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');

    // An unsaved edit in the candidates section below…
    const weightField = screen.getByLabelText('Вес Yehorivka RAAS v11');
    fireEvent.change(weightField, { target: { value: '9' } });
    expect(weightField).toHaveValue(9);

    // …must survive saving the settings section, which reloads from the
    // server via the same combined GET /map-vote.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
    });
    await waitFor(() => expect(screen.getByText('Настройки сохранены')).toBeInTheDocument());

    expect(screen.getByLabelText('Вес Yehorivka RAAS v11')).toHaveValue(9);
  });

  it('сохранение кандидатов не стирает несохранённую правку в настройках', async () => {
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');

    // An unsaved edit in the settings section above…
    const cooldownField = screen.getByLabelText('Кулдаун слоя (матчей)');
    fireEvent.change(cooldownField, { target: { value: '7' } });
    expect(cooldownField).toHaveValue(7);

    // …must survive saving the candidates section.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Сохранить кандидатов' }));
    });
    await waitFor(() => expect(screen.getByText('Кандидаты сохранены')).toBeInTheDocument());

    expect(screen.getByLabelText('Кулдаун слоя (матчей)')).toHaveValue(7);
  });
});

describe('MapVotePage — сбои загрузки и сохранения', () => {
  it('не запрашивает /api/v1/me: право берётся из can_edit', async () => {
    const fetchMock = mockFetch();
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    expect(fetchMock.mock.calls.some((call) => call[0] === '/api/v1/me')).toBe(false);
  });

  it('при сбое основного состояния показывает только ошибку, без формы с дефолтами', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/map-vote') ? new Response('x', { status: 500 }) : new Response('{}'),
      ),
    );
    await renderPage();
    expect(await screen.findByText('Сервер вернул ошибку (код 500).')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сохранить настройки' })).not.toBeInTheDocument();
  });

  it('сбой вспомогательного запроса не роняет страницу', async () => {
    const fetchMock = mockFetch();
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      url.includes('/map-vote/picks')
        ? Promise.resolve(new Response('x', { status: 500 }))
        : (base as (u: string, i?: RequestInit) => Promise<Response>)(url, init),
    );
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    expect(screen.getByRole('button', { name: 'Сохранить настройки' })).toBeInTheDocument();
  });

  it('ошибку сохранения показывает по-русски, а не сырым JSON', async () => {
    const fetchMock = mockFetch();
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? Promise.resolve(
            new Response(JSON.stringify({ error: 'unknown_layer', layer: 'Ghost v1' }), {
              status: 400,
            }),
          )
        : (base as (u: string, i?: RequestInit) => Promise<Response>)(url, init),
    );
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить кандидатов' }));
    expect(await screen.findByText(/Слоя нет в каталоге\. Слой: Ghost v1/)).toBeInTheDocument();
  });

  it('не даёт включить автовыбор, когда сохранённые кандидаты выключены', async () => {
    const fetchMock = mockFetch();
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      url.endsWith('/map-vote') && !init?.method
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                ...STATE,
                enabled: true,
                candidates: STATE.candidates.map((c) => ({ ...c, enabled: false })),
              }),
            ),
          )
        : (base as (u: string, i?: RequestInit) => Promise<Response>)(url, init),
    );
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));
    expect(await screen.findByText(/без включённых кандидатов/)).toBeInTheDocument();
    expect(findPutCall('/map-vote/settings')).toBeUndefined();
  });
});

describe('MapVotePage — пустые поля и сбои блоков', () => {
  it('не сохраняет пустой кулдаун как ноль', async () => {
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');

    fireEvent.change(screen.getByLabelText('Кулдаун слоя (матчей)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить настройки' }));

    expect(await screen.findByText(/от 0 до 20/)).toBeInTheDocument();
    expect(findPutCall('/map-vote/settings')).toBeUndefined();
  });

  it('не сохраняет пустой вес как ноль', async () => {
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');

    fireEvent.change(screen.getByLabelText('Вес Yehorivka RAAS v11'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить кандидатов' }));

    expect(await screen.findByText(/от 1 до 100/)).toBeInTheDocument();
    expect(findPutCall('/map-vote/candidates')).toBeUndefined();
  });

  it('сбой истории выборов показывает ошибку, а не «Выборов ещё не было»', async () => {
    const fetchMock = mockFetch();
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      url.includes('/map-vote/picks')
        ? Promise.resolve(new Response('x', { status: 500 }))
        : (base as (u: string, i?: RequestInit) => Promise<Response>)(url, init),
    );
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    expect(await screen.findByText('Не удалось загрузить историю выборов')).toBeInTheDocument();
    expect(screen.queryByText('Выборов ещё не было')).not.toBeInTheDocument();
  });

  it('сбой версий и предпросмотра тоже не выглядит как «ничего не было»', async () => {
    const fetchMock = mockFetch();
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      url.includes('/map-vote/versions') || url.includes('/map-vote/preview')
        ? Promise.resolve(new Response('x', { status: 503 }))
        : (base as (u: string, i?: RequestInit) => Promise<Response>)(url, init),
    );
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    expect(await screen.findByText('Не удалось загрузить историю изменений')).toBeInTheDocument();
    expect(screen.getByText('Не удалось загрузить предпросмотр выбора')).toBeInTheDocument();
    expect(screen.queryByText('Изменений ещё не было')).not.toBeInTheDocument();
  });

  it('показывает код неудачного выбора по-русски', async () => {
    const fetchMock = mockFetch();
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      url.includes('/map-vote/picks')
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                picks: [{ ...PICKS.picks[0], applied: false, failure_reason: 'depot_update' }],
              }),
              { status: 200 },
            ),
          )
        : (base as (u: string, i?: RequestInit) => Promise<Response>)(url, init),
    );
    await renderPage();
    const list = await screen.findByTestId('picks-list');
    expect(list).toHaveTextContent('на сервере идёт обновление игры');
    expect(list).not.toHaveTextContent('depot_update');
  });
});

describe('MapVotePage — откат при несохранённых правках', () => {
  /** Диалог подтверждения — нативный `<dialog>`: закрытый остаётся в DOM, открытый несёт `open`. */
  const openDialog = () => document.querySelector('dialog[open]') as HTMLElement | null;

  function restorePosts(fetchMock: ReturnType<typeof mockFetch>) {
    return fetchMock.mock.calls.filter(
      (call) => String(call[0]).includes('/restore') && call[1]?.method === 'POST',
    );
  }

  it('спрашивает подтверждение и не откатывает, пока правки не подтверждены', async () => {
    const fetchMock = mockFetch();
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    fireEvent.change(screen.getByLabelText('Вес Yehorivka RAAS v11'), { target: { value: '9' } });

    const list = screen.getByTestId('versions-list');
    await act(async () => {
      fireEvent.click(within(list).getAllByRole('button', { name: 'Откатить' })[0] as HTMLElement);
    });
    await waitFor(() => expect(openDialog()).not.toBeNull());
    expect(openDialog()).toHaveTextContent('откат заменит их');
    expect(restorePosts(fetchMock)).toHaveLength(0);

    await act(async () => {
      fireEvent.click(within(openDialog() as HTMLElement).getByText('Откатить'));
    });
    await waitFor(() => expect(restorePosts(fetchMock)).toHaveLength(1));
  });

  it('отмена подтверждения оставляет правки и ничего не откатывает', async () => {
    const fetchMock = mockFetch();
    await renderPage();
    await findCandidate('Yehorivka RAAS v11');
    fireEvent.change(screen.getByLabelText('Вес Yehorivka RAAS v11'), { target: { value: '9' } });

    const list = screen.getByTestId('versions-list');
    await act(async () => {
      fireEvent.click(within(list).getAllByRole('button', { name: 'Откатить' })[0] as HTMLElement);
    });
    await waitFor(() => expect(openDialog()).not.toBeNull());
    await act(async () => {
      fireEvent.click(within(openDialog() as HTMLElement).getByText('Отмена'));
    });

    expect(restorePosts(fetchMock)).toHaveLength(0);
    expect(screen.getByLabelText('Вес Yehorivka RAAS v11')).toHaveValue(9);
  });

  it('без правок откатывает сразу, без вопроса', async () => {
    const fetchMock = mockFetch();
    await renderPage();
    const list = screen.getByTestId('versions-list');
    await act(async () => {
      fireEvent.click(within(list).getAllByRole('button', { name: 'Откатить' })[0] as HTMLElement);
    });
    await waitFor(() => expect(restorePosts(fetchMock)).toHaveLength(1));
    expect(openDialog()).toBeNull();
  });

  it('сообщает, что автовыбор остался выключенным', async () => {
    mockFetch(['changemap'], {
      restore: () =>
        new Response(
          JSON.stringify({
            ok: true,
            count: 0,
            dropped_layers: ['Ghost v1'],
            auto_pick_disabled: true,
          }),
          { status: 200 },
        ),
    });
    await renderPage();
    const list = screen.getByTestId('versions-list');
    await act(async () => {
      fireEvent.click(within(list).getAllByRole('button', { name: 'Откатить' })[0] as HTMLElement);
    });
    expect(await screen.findByText(/Автовыбор оставлен выключенным/)).toBeInTheDocument();
  });
});

describe('MapVotePage — порядок ответов загрузки', () => {
  it('ответ прежнего сервера не затирает данные нового', async () => {
    const state = (cooldown: number) => ({ ...STATE, layer_cooldown: cooldown });
    let resolveStale: (response: Response) => void = () => {};
    const fetchMock = mockFetch();
    const base = fetchMock.getMockImplementation() as (
      url: string,
      init?: RequestInit,
    ) => Promise<Response>;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/api/v1/servers/srv-old/map-vote') {
        return new Promise<Response>((resolve) => {
          resolveStale = resolve;
        });
      }
      if (url === '/api/v1/servers/srv-new/map-vote') {
        return Promise.resolve(new Response(JSON.stringify(state(5)), { status: 200 }));
      }
      return base(url, init);
    });

    let view: ReturnType<typeof render> | undefined;
    await act(async () => {
      view = render(
        <Suspense fallback={null}>
          <MapVotePage params={Promise.resolve({ id: 'srv-old' })} />
        </Suspense>,
      );
    });
    await act(async () => {
      view?.rerender(
        <Suspense fallback={null}>
          <MapVotePage params={Promise.resolve({ id: 'srv-new' })} />
        </Suspense>,
      );
    });
    await waitFor(() => expect(screen.getByLabelText('Кулдаун слоя (матчей)')).toHaveValue(5));

    await act(async () => {
      resolveStale(new Response(JSON.stringify(state(9)), { status: 200 }));
    });

    expect(screen.getByLabelText('Кулдаун слоя (матчей)')).toHaveValue(5);
  });
});
