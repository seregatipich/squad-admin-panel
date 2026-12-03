// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let mockSearchParams = new URLSearchParams();
const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: replaceMock })),
  usePathname: vi.fn(() => '/leaderboards'),
  useSearchParams: vi.fn(() => mockSearchParams),
}));

import { json } from '@/test-support';
import { LeaderboardsBrowser } from './LeaderboardsBrowser';

const SERVER = '0a1b2c3d-0000-4000-8000-000000000001';

const board = (extra: Record<string, unknown> = {}) => ({
  period: 'week',
  period_start: '2026-11-30T03:00:00Z',
  season_id: null,
  server_id: null,
  metric: 'kills',
  computed_at: '2026-12-03T10:00:00Z',
  frozen: false,
  rows: [
    { rank: 1, player_id: 11, name: 'Alpha', value: 412 },
    { rank: 2, player_id: 12, name: null, value: 380 },
  ],
  ...extra,
});

function stub(answer: (url: string) => Response) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith('/api/v1/leaderboards')) return Promise.resolve(answer(url));
      if (url.startsWith('/api/v1/servers'))
        return Promise.resolve(
          json({ items: [{ id: SERVER, name: 'Гарнизон | Narva' }], next_cursor: null }),
        );
      if (url.startsWith('/api/v1/seasons'))
        return Promise.resolve(
          json({
            items: [
              {
                id: 7,
                name: 'Зима',
                state: 'active',
                starts_at: '2026-12-01T00:00:00Z',
                ends_at: '2027-03-01T00:00:00Z',
                frozen_at: null,
                created_at: '2026-11-01T00:00:00Z',
                updated_at: '2026-11-01T00:00:00Z',
              },
            ],
            next_cursor: null,
          }),
        );
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  replaceMock.mockClear();
  mockSearchParams = new URLSearchParams();
});

describe('LeaderboardsBrowser', () => {
  it('shows rank, name and value of the top, with profile links, and sends only valid keys', async () => {
    const urls = stub(() => json(board()));
    render(<LeaderboardsBrowser />);

    const table = within(await screen.findByRole('table'));
    expect(table.getByRole('link', { name: 'Alpha' })).toHaveAttribute('href', '/all-players/11');
    expect(table.getByRole('link', { name: '#12' })).toHaveAttribute('href', '/all-players/12');
    expect(table.getByText('412')).toBeInTheDocument();
    expect(screen.getByText(/Рассчитано/)).toBeInTheDocument();
    expect(urls.filter((url) => url.startsWith('/api/v1/leaderboards'))).toEqual([
      '/api/v1/leaderboards?period=week&metric=kills',
    ]);
    expect(urls.some((url) => url.startsWith('/api/v1/seasons'))).toBe(false);
  });

  it('offers exactly the backend metrics and periods', async () => {
    stub(() => json(board()));
    render(<LeaderboardsBrowser />);
    await screen.findByRole('table');
    const metrics = within(screen.getByLabelText('Показатель'))
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value);
    expect(metrics).toEqual([
      'kills',
      'deaths',
      'kd',
      'damage',
      'revives',
      'vehicles_destroyed',
      'playtime',
      'points',
      'rating',
    ]);
    const periods = within(screen.getByLabelText('Период'))
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value);
    expect(periods).toEqual(['day', 'week', 'month', 'season', 'all']);
  });

  it('asks for the chosen season and lists seasons from /seasons', async () => {
    mockSearchParams = new URLSearchParams(`period=season&season=7&metric=rating&server=${SERVER}`);
    const urls = stub(() =>
      json(board({ period: 'season', season_id: 7, metric: 'rating', frozen: true })),
    );
    render(<LeaderboardsBrowser />);
    await screen.findByRole('table');
    expect(urls).toContain(
      `/api/v1/leaderboards?period=season&metric=rating&server_id=${SERVER}&season_id=7`,
    );
    expect(await screen.findByRole('option', { name: 'Зима (идёт)' })).toBeInTheDocument();
    expect(screen.getByText(/итог сезона/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'month' } });
    await waitFor(() =>
      expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('period=month')),
    );
  });

  it('says honestly when the board is not computed yet', async () => {
    stub(() => json(board({ computed_at: null, rows: [] })));
    render(<LeaderboardsBrowser />);
    expect(await screen.findByText('Таблица ещё не рассчитана')).toBeInTheDocument();
  });

  it('says so when a computed board has nobody in it', async () => {
    stub(() => json(board({ rows: [] })));
    render(<LeaderboardsBrowser />);
    expect(await screen.findByText('В таблице пока никого')).toBeInTheDocument();
  });

  it('explains a missing active season instead of an error', async () => {
    mockSearchParams = new URLSearchParams('period=season');
    stub(() => json({ code: 'not_found', message: 'nope', request_id: null }, 404));
    render(<LeaderboardsBrowser />);
    expect(await screen.findByText('Сейчас нет активного сезона')).toBeInTheDocument();
  });

  it('shows an honest error with a retry, not an empty table', async () => {
    let attempt = 0;
    stub(() => {
      attempt += 1;
      return attempt === 1
        ? json({ code: 'internal', message: 'boom', request_id: 'r1' }, 500)
        : json(board());
    });
    render(<LeaderboardsBrowser />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });
});
