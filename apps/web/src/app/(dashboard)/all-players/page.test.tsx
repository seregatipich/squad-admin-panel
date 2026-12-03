// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlayerSummary } from '@/lib/data/dto';

const navigation = vi.hoisted(() => ({
  replace: vi.fn(),
  searchParams: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn(), replace: navigation.replace })),
  usePathname: vi.fn(() => '/all-players'),
  useSearchParams: vi.fn(() => navigation.searchParams),
}));

import PlayersPage from './page';

function player(
  id: number,
  name: string | null,
  extra: Partial<PlayerSummary> = {},
): PlayerSummary {
  return {
    id,
    steam_id: `7656119800000${String(id).padStart(4, '0')}`,
    eos_id: null,
    last_name: name,
    steam_eos_conflict: false,
    first_seen_at: '2026-11-01T10:00:00.000123Z',
    last_seen_at: '2026-12-02T10:00:00.000123Z',
    ...extra,
  };
}

const PLAYERS = [
  player(1003, 'Charliezz'),
  player(1002, 'Bravozz', { steam_eos_conflict: true }),
  player(1001, 'Alphazz', { steam_id: null }),
];

interface Mock {
  pages?: PlayerSummary[][];
  online?: number[];
  status?: number;
  errorBody?: unknown;
}

/** Answers `GET /api/v1/players` like garnison-backend: cursor pages, `q`, `online=true`. */
function mockFetch(mock: Mock = {}) {
  const urls: string[] = [];
  const pages = mock.pages ?? [PLAYERS];
  const fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://panel.test');
    if (url.pathname !== '/api/v1/players') return Promise.reject(new Error(`unexpected ${url}`));
    if (url.searchParams.get('online') === 'true' && url.searchParams.get('limit') === '200') {
      const items = PLAYERS.filter((p) => (mock.online ?? []).includes(p.id));
      return Promise.resolve(new Response(JSON.stringify({ items, next_cursor: null })));
    }
    urls.push(url.pathname + url.search);
    if (mock.status) {
      return Promise.resolve(
        new Response(JSON.stringify(mock.errorBody ?? {}), { status: mock.status }),
      );
    }
    const index = Number(url.searchParams.get('cursor') ?? '0');
    const q = url.searchParams.get('q')?.toLowerCase();
    const items = (pages[index] ?? []).filter((p) => !q || p.last_name?.toLowerCase().includes(q));
    const next = index + 1 < pages.length ? String(index + 1) : null;
    return Promise.resolve(new Response(JSON.stringify({ items, next_cursor: next })));
  });
  vi.stubGlobal('fetch', fetchMock);
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  navigation.replace.mockClear();
  navigation.searchParams = new URLSearchParams();
});

describe('PlayersPage on garnison-backend', () => {
  it('renders the first cursor page without links to the profile', async () => {
    const urls = mockFetch({ online: [1002] });
    render(<PlayersPage />);
    expect(await screen.findByText('Charliezz')).toBeInTheDocument();
    expect(screen.getByText('Bravozz')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Bravozz' })).not.toBeInTheDocument();
    expect(urls[0]).toBe('/api/v1/players?limit=50');
    // No total on the backend: the header says what is loaded, not «всего».
    expect(screen.queryByText(/всего:/)).toBeNull();
    expect(await screen.findByText('онлайн сейчас: 1')).toBeInTheDocument();
  });

  it('marks a SteamID/EOS conflict and has no removed columns', async () => {
    mockFetch();
    render(<PlayersPage />);
    await screen.findByText('Charliezz');
    expect(screen.getByText('конфликт ID')).toBeInTheDocument();
    for (const gone of ['Наиграно', 'Создан', 'новые (<7 дней)']) {
      expect(screen.queryByText(gone)).toBeNull();
    }
  });

  it('loads the next page by cursor', async () => {
    const urls = mockFetch({ pages: [[PLAYERS[0]!], [PLAYERS[1]!]] });
    render(<PlayersPage />);
    await screen.findByText('Charliezz');
    await userEvent.click(screen.getByRole('button', { name: 'Показать ещё' }));
    expect(await screen.findByText('Bravozz')).toBeInTheDocument();
    expect(urls[1]).toBe('/api/v1/players?cursor=1&limit=50');
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull();
  });

  it('sends the online filter to the server and offers a reset when nothing matches', async () => {
    const urls = mockFetch({ pages: [[]] });
    navigation.searchParams = new URLSearchParams('online=1');
    render(<PlayersPage />);
    expect(await screen.findByText('Сейчас на серверах никого нет.')).toBeInTheDocument();
    expect(urls[0]).toBe('/api/v1/players?online=true&limit=50');
    expect(screen.getByRole('button', { name: 'Сбросить фильтры' })).toBeInTheDocument();
  });

  it('explains a missing permission instead of an error code', async () => {
    mockFetch({
      status: 403,
      errorBody: {
        code: 'forbidden',
        message: 'x',
        details: { permission: 'players:read' },
        request_id: null,
      },
    });
    render(<PlayersPage />);
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.getByText(/players:read/)).toBeInTheDocument();
  });

  it('shows the outage banner with the request id and retries', async () => {
    const urls = mockFetch({
      status: 500,
      errorBody: { code: 'internal', message: 'x', details: null, request_id: 'req-1' },
    });
    render(<PlayersPage />);
    expect(await screen.findByText('запрос req-1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => expect(urls.length).toBe(2));
  });

  it('mirrors search into the address bar', async () => {
    mockFetch();
    navigation.searchParams = new URLSearchParams('q=brav');
    render(<PlayersPage />);
    expect(await screen.findByText('Bravozz')).toBeInTheDocument();
    expect(screen.queryByText('Charliezz')).toBeNull();
    expect(navigation.replace).toHaveBeenCalledWith('/all-players?q=brav', { scroll: false });
  });
});
