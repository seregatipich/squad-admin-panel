// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));

import { useLiveSubscription } from '@/lib/use-live-bus';
import { MapWidget } from './map-widget';

/**
 * Hands a live frame to the handler from the widget's latest render: the mock
 * records one call per render, and only the newest handler is subscribed.
 */
function emitLive(type: string, data: unknown) {
  const handler = vi
    .mocked(useLiveSubscription)
    .mock.calls.findLast(([subscribed]) => subscribed === type)?.[1];
  if (!handler) throw new Error(`MapWidget не подписан на ${type}`);
  (handler as (event: { data: unknown }) => void)({ data });
}

function mapFetchCount(fetchMock: ReturnType<typeof mockFetch>): number {
  return fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/map')).length;
}

const TEST_TIMEOUT_MS = 15_000;

const CATALOG = [
  {
    id: 'l1',
    name: 'Yehorivka_RAAS_v1',
    map: 'Yehorivka',
    gamemode: 'RAAS',
    version: 'v1',
    deprecated: false,
  },
  {
    id: 'l2',
    name: 'OldLayer_AAS_v1',
    map: 'Old Map',
    gamemode: 'AAS',
    version: 'v1',
    deprecated: true,
  },
];

function mockFetch(
  overrides: { map?: () => Promise<Response>; post?: (url: string) => Promise<Response> } = {},
) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (!init || init.method === undefined) {
      if (url.endsWith('/map')) {
        return overrides.map
          ? overrides.map()
          : Promise.resolve(
              new Response(JSON.stringify({ current: null, next: null, match_started_at: null }), {
                status: 200,
              }),
            );
      }
      if (url.endsWith('/api/v1/layers')) {
        return Promise.resolve(new Response(JSON.stringify({ rows: CATALOG }), { status: 200 }));
      }
    }
    if (init?.method === 'POST') {
      return overrides.post
        ? overrides.post(url)
        : Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(useLiveSubscription).mockClear();
});

describe('MapWidget', () => {
  it('with showChrome=false hides the map card but keeps change dialogs', () => {
    const actionsRef = { current: null as import('./map-widget').MapWidgetHandle | null };
    render(<MapWidget serverId="srv-1" canChangeMap showChrome={false} actionsRef={actionsRef} />);
    expect(screen.queryByRole('region', { name: 'Карта' })).not.toBeInTheDocument();
    expect(actionsRef.current?.openChange).toEqual(expect.any(Function));
  });

  it(
    'renders "По ротации" when there is no next layer, and hides action buttons without canChangeMap',
    async () => {
      render(<MapWidget serverId="srv-1" canChangeMap={false} />);
      await screen.findByText('По ротации');
      expect(screen.queryByRole('button', { name: /следующая/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /сменить сейчас/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /завершить матч/i })).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the current layer and elapsed match time',
    async () => {
      vi.stubGlobal(
        'fetch',
        mockFetch({
          map: () =>
            Promise.resolve(
              new Response(
                JSON.stringify({
                  current: {
                    layer: 'Yehorivka_RAAS_v1',
                    map: 'Yehorivka',
                    gamemode: 'RAAS',
                    version: 'v1',
                    deprecated: false,
                  },
                  next: null,
                  match_started_at: new Date(Date.now() - 5 * 60_000).toISOString(),
                }),
                { status: 200 },
              ),
            ),
        }),
      );
      render(<MapWidget serverId="srv-1" canChangeMap={false} />);
      await screen.findByText('Yehorivka RAAS v1');
      expect(screen.getByText('Yehorivka_RAAS_v1')).toBeInTheDocument();
      await screen.findByText(/идёт \d+ мин/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'labels the next layer like the picker and falls back to the raw id for a layer outside the catalog',
    async () => {
      vi.stubGlobal(
        'fetch',
        mockFetch({
          map: () =>
            Promise.resolve(
              new Response(
                JSON.stringify({
                  current: {
                    layer: 'Mystery_RAAS_v1',
                    map: null,
                    gamemode: 'RAAS',
                    version: null,
                    deprecated: false,
                  },
                  next: {
                    layer: 'Kohat_RAAS_v2',
                    map: 'Kohat',
                    gamemode: 'RAAS',
                    version: 'v2',
                    deprecated: false,
                  },
                  match_started_at: null,
                }),
                { status: 200 },
              ),
            ),
        }),
      );
      render(<MapWidget serverId="srv-1" canChangeMap={false} />);
      await screen.findByText('Kohat RAAS v2');
      expect(screen.getByText('Kohat_RAAS_v2')).toBeInTheDocument();
      expect(screen.getByText('Mystery_RAAS_v1')).toBeInTheDocument();
      expect(screen.getByText('— · RAAS')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'renders the three gated action buttons when canChangeMap is true',
    async () => {
      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      await screen.findByRole('button', { name: /следующая/i });
      expect(screen.getByRole('button', { name: /сменить сейчас/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /завершить матч/i })).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the deprecated tag in the picker and disables submit until the confirm checkbox is checked',
    async () => {
      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /следующая/i }));

      const deprecatedRow = await screen.findByText('Old Map AAS v1');
      expect(await screen.findByText('устаревший')).toBeInTheDocument();
      fireEvent.click(deprecatedRow);

      const submit = screen.getByRole('button', { name: /применить/i });
      expect(submit).toBeDisabled();

      const confirmCheckbox = screen.getByRole('checkbox', { name: /понимаю, слой устаревший/i });
      fireEvent.click(confirmCheckbox);
      expect(submit).toBeEnabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'enables submit immediately for a non-deprecated layer',
    async () => {
      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /следующая/i }));

      fireEvent.click(await screen.findByText('Yehorivka RAAS v1'));
      const submit = screen.getByRole('button', { name: /применить/i });
      expect(submit).toBeEnabled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'posts to /map/next with the selected layer on submit',
    async () => {
      const post = vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
      );
      vi.stubGlobal('fetch', mockFetch({ post }));

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /следующая/i }));
      fireEvent.click(await screen.findByText('Yehorivka RAAS v1'));
      fireEvent.click(screen.getByRole('button', { name: /применить/i }));

      await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/servers/srv-1/map/next'));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'labels a layer by map, gamemode and version, finds it by its id and posts the id (#260)',
    async () => {
      const fetchMock = mockFetch();
      vi.stubGlobal('fetch', fetchMock);

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /следующая/i }));
      await screen.findByText('Yehorivka RAAS v1');
      expect(screen.queryByText('Yehorivka_RAAS_v1')).not.toBeInTheDocument();

      fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'yehorivka_raas' } });
      await waitFor(() => expect(screen.queryByText('Old Map AAS v1')).not.toBeInTheDocument());
      fireEvent.click(screen.getByText('Yehorivka RAAS v1'));
      fireEvent.click(screen.getByRole('button', { name: /применить/i }));

      await waitFor(() => {
        const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
        expect(post?.[0]).toBe('/api/v1/servers/srv-1/map/next');
        expect(JSON.parse(String(post?.[1]?.body))).toEqual({
          layer: 'Yehorivka_RAAS_v1',
          confirm_deprecated: false,
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'asks for a separate confirmation before changing the layer mid-match, and only then posts',
    async () => {
      const post = vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
      );
      vi.stubGlobal('fetch', mockFetch({ post }));

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /сменить сейчас/i }));
      fireEvent.click(await screen.findByText('Yehorivka RAAS v1'));
      fireEvent.click(screen.getByRole('button', { name: /применить/i }));

      expect(
        await screen.findByRole('heading', { name: 'Сменить карту сейчас?' }),
      ).toBeInTheDocument();
      expect(post).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Сменить карту' }));
      });
      await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/servers/srv-1/map/change'));
      expect(await screen.findByText('Карта сменена')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows the plain success text when the game reply is unconfirmed, the UI reports rejections only',
    async () => {
      const post = vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ ok: true, outcome: 'unconfirmed' }), { status: 200 }),
        ),
      );
      vi.stubGlobal('fetch', mockFetch({ post }));

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /завершить матч/i }));
      await act(async () => {
        fireEvent.click(await screen.findByRole('button', { name: 'Завершить' }));
      });

      expect(await screen.findByText('Матч завершён')).toBeInTheDocument();
      expect(screen.queryByText(/не подтвердила/i)).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'leaves the layer untouched when the mid-match change is declined',
    async () => {
      const post = vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
      );
      vi.stubGlobal('fetch', mockFetch({ post }));

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /сменить сейчас/i }));
      fireEvent.click(await screen.findByText('Yehorivka RAAS v1'));
      fireEvent.click(screen.getByRole('button', { name: /применить/i }));

      const heading = await screen.findByRole('heading', { name: 'Сменить карту сейчас?' });
      const confirmDialog = heading.closest('dialog');
      expect(confirmDialog).not.toBeNull();
      await act(async () => {
        fireEvent.click(
          within(confirmDialog as HTMLElement).getAllByRole('button', { name: 'Отмена' })[0]!,
        );
      });

      expect(post).not.toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'ends the match through a confirmation dialog',
    async () => {
      const post = vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
      );
      vi.stubGlobal('fetch', mockFetch({ post }));

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /завершить матч/i }));
      expect(await screen.findByRole('heading', { name: 'Завершить матч?' })).toBeInTheDocument();
      expect(post).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
      });
      await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/servers/srv-1/map/end-match'));
      expect(await screen.findByText('Матч завершён')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );
  it(
    'shows a change failure inside the open picker, not only under the modal',
    async () => {
      const post = vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'rcon_unavailable' }), { status: 503 }),
        ),
      );
      vi.stubGlobal('fetch', mockFetch({ post }));

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /следующая/i }));
      fireEvent.click(await screen.findByText('Yehorivka RAAS v1'));
      fireEvent.click(screen.getByRole('button', { name: /применить/i }));

      const picker = (
        await screen.findByRole('heading', { name: 'Установить следующую карту' })
      ).closest('dialog') as HTMLElement;
      expect(
        await within(picker).findByText('RCON сервера недоступен. Проверьте, что сервер запущен.'),
      ).toBeInTheDocument();
      expect(within(picker).queryByText('rcon_unavailable')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'translates an unknown API code instead of echoing it',
    async () => {
      const post = vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'unknown_layer' }), { status: 404 })),
      );
      vi.stubGlobal('fetch', mockFetch({ post }));

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /следующая/i }));
      fireEvent.click(await screen.findByText('Yehorivka RAAS v1'));
      fireEvent.click(screen.getByRole('button', { name: /применить/i }));

      expect((await screen.findAllByText('Такого слоя нет в каталоге.')).length).toBeGreaterThan(0);
      expect(screen.queryByText('unknown_layer')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'loads the layer catalog only once the picker is opened',
    async () => {
      const fetchMock = mockFetch();
      vi.stubGlobal('fetch', fetchMock);
      const layerCalls = () =>
        fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/api/v1/layers')).length;

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      await screen.findByText('По ротации');
      expect(layerCalls()).toBe(0);

      fireEvent.click(screen.getByRole('button', { name: /следующая/i }));
      await screen.findByText('Yehorivka RAAS v1');
      expect(layerCalls()).toBe(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'keeps the newest map when an older request resolves last',
    async () => {
      const replies: Array<(r: Response) => void> = [];
      const side = (layer: string) => ({ layer, map: null, gamemode: null, deprecated: false });
      const body = (layer: string) =>
        new Response(JSON.stringify({ current: side(layer), next: null, match_started_at: null }), {
          status: 200,
        });
      vi.stubGlobal(
        'fetch',
        mockFetch({
          map: () =>
            new Promise<Response>((resolve) => {
              replies.push(resolve);
            }),
        }),
      );
      render(<MapWidget serverId="srv-1" canChangeMap={false} />);
      await waitFor(() => expect(replies).toHaveLength(1));
      act(() => emitLive('server.map.changed', { server_id: 'srv-1' }));
      await waitFor(() => expect(replies).toHaveLength(2));

      await act(async () => {
        replies[1]?.(body('Fresh Layer'));
      });
      await act(async () => {
        replies[0]?.(body('Stale Layer'));
      });

      expect(await screen.findByText('Fresh Layer')).toBeInTheDocument();
      expect(screen.queryByText('Stale Layer')).not.toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not abort an in-flight map request on a frequent rcon.status frame',
    async () => {
      const replies: Array<(r: Response) => void> = [];
      vi.stubGlobal(
        'fetch',
        mockFetch({
          map: () =>
            new Promise<Response>((resolve) => {
              replies.push(resolve);
            }),
        }),
      );
      render(<MapWidget serverId="srv-1" canChangeMap={false} />);
      await waitFor(() => expect(replies).toHaveLength(1));

      act(() => emitLive('rcon.status', { server_id: 'srv-1' }));
      await act(async () => {});

      expect(replies).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reloads the map on rcon.status once nothing is in flight',
    async () => {
      const fetchMock = mockFetch();
      vi.stubGlobal('fetch', fetchMock);
      render(<MapWidget serverId="srv-1" canChangeMap={false} />);
      await screen.findByText('По ротации');
      const before = mapFetchCount(fetchMock);

      act(() => emitLive('rcon.status', { server_id: 'srv-1' }));

      await waitFor(() => expect(mapFetchCount(fetchMock)).toBe(before + 1));
    },
    TEST_TIMEOUT_MS,
  );

  describe('live match boundaries', () => {
    // The widget must not listen for `match.started`/`match.ended` frames the API never publishes.
    // A match boundary arrives as `server.events.appended`.
    it(
      'reloads the map when the events feed announces a match boundary for this server',
      async () => {
        const fetchMock = mockFetch();
        vi.stubGlobal('fetch', fetchMock);
        render(<MapWidget serverId="srv-1" canChangeMap={false} />);
        await screen.findByText('По ротации');
        const before = mapFetchCount(fetchMock);

        act(() =>
          emitLive('server.events.appended', { server_id: 'srv-1', kinds: ['match.started'] }),
        );

        await waitFor(() => expect(mapFetchCount(fetchMock)).toBe(before + 1));
      },
      TEST_TIMEOUT_MS,
    );

    it(
      'ignores appended events that are not a match boundary or belong to another server',
      async () => {
        const fetchMock = mockFetch();
        vi.stubGlobal('fetch', fetchMock);
        render(<MapWidget serverId="srv-1" canChangeMap={false} />);
        await screen.findByText('По ротации');
        const before = mapFetchCount(fetchMock);

        act(() => {
          emitLive('server.events.appended', { server_id: 'srv-1', kinds: ['player.joined'] });
          emitLive('server.events.appended', { server_id: 'srv-2', kinds: ['match.ended'] });
        });

        expect(mapFetchCount(fetchMock)).toBe(before);
      },
      TEST_TIMEOUT_MS,
    );
  });
});
