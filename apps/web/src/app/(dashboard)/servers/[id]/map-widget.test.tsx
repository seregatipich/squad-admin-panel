// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MapWidget, toMapResponse } from './map-widget';

const TEST_TIMEOUT_MS = 15_000;

/** `GET /layers` items as `LayerDto` (matches/types.rs). */
const LAYERS = [
  { code: 'Yehorivka_RAAS_v1', name: 'Yehorivka RAAS v1', map: 'Yehorivka', game_mode: 'RAAS' },
  { code: 'Narva_AAS_v2', name: 'Narva AAS v2', map: 'Narva', game_mode: 'AAS' },
];

/** `GET /servers/{id}/state` (ServerStateResponse) with the given layers. */
function stateBody(layer: string | null, nextLayer: string | null = null, playTimeS = 0) {
  return {
    server_id: 'srv-1',
    at: new Date().toISOString(),
    stale: false,
    last_event_id: null,
    match_id: null,
    info:
      layer === null
        ? null
        : {
            name: 'Garnison',
            layer,
            next_layer: nextLayer,
            players: 0,
            max_players: 100,
            public_queue: 0,
            reserved_queue: 0,
            play_time_s: playTimeS,
          },
    teams: [],
    squads: [],
    players: [],
  };
}

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

function mockFetch(
  overrides: { state?: () => Promise<Response>; post?: (url: string) => Promise<Response> } = {},
) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (!init?.method || init.method === 'GET') {
      if (url.endsWith('/state'))
        return overrides.state ? overrides.state() : json(stateBody(null));
      if (url.startsWith('/api/v1/layers?')) return json({ items: LAYERS, next_cursor: null });
    }
    if (init?.method === 'POST') return overrides.post ? overrides.post(url) : json({});
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

function postCall(fetchMock: ReturnType<typeof mockFetch>) {
  return fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
}

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetch());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('toMapResponse', () => {
  it('reads the current and next layer and the match start from the state snapshot', () => {
    const now = Date.parse('2026-12-03T10:00:00Z');
    expect(toMapResponse(stateBody('Narva_AAS_v2', 'Kohat_RAAS_v1', 300), now)).toEqual({
      current: { layer: 'Narva_AAS_v2', map: 'Narva', gamemode: 'AAS', version: 'v2' },
      next: { layer: 'Kohat_RAAS_v1', map: 'Kohat', gamemode: 'RAAS', version: 'v1' },
      match_started_at: '2026-12-03T09:55:00.000Z',
    });
  });

  it('is empty when the bridge has not reported the server yet', () => {
    expect(toMapResponse(stateBody(null))).toEqual({
      current: null,
      next: null,
      match_started_at: null,
    });
  });
});

describe('MapWidget', () => {
  it('with showChrome=false hides the map card but keeps change dialogs', () => {
    const actionsRef = { current: null as import('./map-widget').MapWidgetHandle | null };
    render(<MapWidget serverId="srv-1" canChangeMap showChrome={false} actionsRef={actionsRef} />);
    expect(screen.queryByRole('region', { name: 'Карта' })).not.toBeInTheDocument();
    expect(actionsRef.current?.openChange).toEqual(expect.any(Function));
  });

  it(
    'renders "По ротации" without a next layer and hides actions without canChangeMap',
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
    'shows the current and next layer and the elapsed match time from /state',
    async () => {
      const fetchMock = mockFetch({
        state: () => json(stateBody('Yehorivka_RAAS_v1', 'Narva_AAS_v2', 5 * 60)),
      });
      vi.stubGlobal('fetch', fetchMock);
      render(<MapWidget serverId="srv-1" canChangeMap={false} />);
      await screen.findByText('Yehorivka_RAAS_v1');
      expect(screen.getByText('Narva_AAS_v2')).toBeInTheDocument();
      await screen.findByText(/идёт \d+ мин/);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/servers/srv-1/state');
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
    'loads the layer catalog from Page<LayerDto> only once the picker is opened',
    async () => {
      const fetchMock = mockFetch();
      vi.stubGlobal('fetch', fetchMock);
      const layerCalls = () =>
        fetchMock.mock.calls.filter(([input]) => String(input).startsWith('/api/v1/layers')).length;

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      await screen.findByText('По ротации');
      expect(layerCalls()).toBe(0);

      fireEvent.click(screen.getByRole('button', { name: /следующая/i }));
      await screen.findByText('Yehorivka RAAS v1');
      expect(screen.getByText('Narva AAS v2')).toBeInTheDocument();
      expect(layerCalls()).toBe(1);
      expect(fetchMock.mock.calls.find(([i]) => String(i).startsWith('/api/v1/layers'))?.[0]).toBe(
        '/api/v1/layers?limit=200',
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'sets the next layer with POST /set-next-map and a body of { layer } only',
    async () => {
      const fetchMock = mockFetch();
      vi.stubGlobal('fetch', fetchMock);

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /следующая/i }));
      fireEvent.change(await screen.findByRole('searchbox'), {
        target: { value: 'yehorivka_raas' },
      });
      await waitFor(() => expect(screen.queryByText('Narva AAS v2')).not.toBeInTheDocument());
      fireEvent.click(screen.getByText('Yehorivka RAAS v1'));
      fireEvent.click(screen.getByRole('button', { name: /применить/i }));

      await waitFor(() => {
        const post = postCall(fetchMock);
        expect(post?.[0]).toBe('/api/v1/servers/srv-1/set-next-map');
        expect(JSON.parse(String(post?.[1]?.body))).toEqual({ layer: 'Yehorivka_RAAS_v1' });
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'asks for a separate confirmation before changing the layer mid-match, then posts /change-map',
    async () => {
      const post = vi.fn(() => json({}));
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
      await waitFor(() => expect(post).toHaveBeenCalledWith('/api/v1/servers/srv-1/change-map'));
      expect(await screen.findByText('Карта сменена')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'leaves the layer untouched when the mid-match change is declined',
    async () => {
      const post = vi.fn(() => json({}));
      vi.stubGlobal('fetch', mockFetch({ post }));

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /сменить сейчас/i }));
      fireEvent.click(await screen.findByText('Yehorivka RAAS v1'));
      fireEvent.click(screen.getByRole('button', { name: /применить/i }));

      const heading = await screen.findByRole('heading', { name: 'Сменить карту сейчас?' });
      const confirmDialog = heading.closest('dialog') as HTMLElement;
      await act(async () => {
        fireEvent.click(within(confirmDialog).getAllByRole('button', { name: 'Отмена' })[0]!);
      });
      expect(post).not.toHaveBeenCalled();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'ends the match through a confirmation dialog with POST /end-match',
    async () => {
      const fetchMock = mockFetch();
      vi.stubGlobal('fetch', fetchMock);

      render(<MapWidget serverId="srv-1" canChangeMap={true} />);
      fireEvent.click(await screen.findByRole('button', { name: /завершить матч/i }));
      expect(await screen.findByRole('heading', { name: 'Завершить матч?' })).toBeInTheDocument();
      expect(postCall(fetchMock)).toBeUndefined();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
      });
      await waitFor(() => expect(postCall(fetchMock)?.[0]).toBe('/api/v1/servers/srv-1/end-match'));
      expect(JSON.parse(String(postCall(fetchMock)?.[1]?.body))).toEqual({});
      expect(await screen.findByText('Матч завершён')).toBeInTheDocument();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'shows a backend error envelope inside the open picker, not only under the modal',
    async () => {
      const post = vi.fn(() =>
        json(
          { code: 'rcon_unavailable', message: 'rcon down', details: null, request_id: 'r' },
          503,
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
});
