// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let mockSearchParams = new URLSearchParams();
const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: replaceMock })),
  usePathname: vi.fn(() => '/matches'),
  useSearchParams: vi.fn(() => mockSearchParams),
}));

import { json } from '@/test-support';
import { MatchesBrowser } from './MatchesBrowser';

const SERVER = '0a1b2c3d-0000-4000-8000-000000000001';

const match = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  server_id: SERVER,
  layer: 'Narva_RAAS_v1',
  game_mode: 'RAAS',
  started_at: '2026-12-03T10:00:00Z',
  ended_at: '2026-12-03T11:00:00Z',
  ended_normally: true,
  end_reason: 'round_ended',
  winner_team: 1,
  tickets: [120, 0],
  rns: null,
  ...extra,
});

/** Serves servers and layers and hands every `/api/v1/matches…` request to `list`. */
function stub(list: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith('/api/v1/matches')) return Promise.resolve(list(url));
      if (url.startsWith('/api/v1/servers'))
        return Promise.resolve(
          json({ items: [{ id: SERVER, name: 'Гарнизон | Narva' }], next_cursor: null }),
        );
      if (url.startsWith('/api/v1/layers'))
        return Promise.resolve(
          json({
            items: [{ code: 'Narva_RAAS_v1', name: 'Нарва RAAS', map: 'Narva', game_mode: 'RAAS' }],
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

describe('MatchesBrowser', () => {
  it('shows the matches of the last 24 hours with real names and asks only for real keys', async () => {
    const urls = stub(() => json({ items: [match('m1')], next_cursor: null }));
    render(<MatchesBrowser />);

    const table = within(await screen.findByRole('table'));
    expect(await table.findByText('Нарва RAAS')).toBeInTheDocument();
    expect(table.getByText('Гарнизон | Narva')).toBeInTheDocument();
    expect(table.getByText('Команда 1')).toBeInTheDocument();
    expect(table.getByText('Билеты 120 : 0')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /03\.12/ })).toHaveAttribute('href', '/matches/m1');
    expect(urls.filter((url) => url.startsWith('/api/v1/matches'))).toEqual([
      '/api/v1/matches?limit=50',
    ]);
    expect(screen.queryByText(/всего/i)).not.toBeInTheDocument();
    expect(await screen.findByText('Больше матчей нет')).toBeInTheDocument();
  });

  it('says honestly that the last 24 hours had no matches', async () => {
    stub(() => json({ items: [], next_cursor: null }));
    render(<MatchesBrowser />);
    expect(await screen.findByText('За последние 24 часа матчей нет')).toBeInTheDocument();
  });

  it('loads the next page with the cursor and appends it', async () => {
    const urls = stub((url) =>
      url.includes('cursor=c2')
        ? json({ items: [match('m2')], next_cursor: null })
        : json({ items: [match('m1')], next_cursor: 'c2' }),
    );
    render(<MatchesBrowser />);
    fireEvent.click(await screen.findByRole('button', { name: 'Показать ещё' }));

    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3));
    expect(urls).toContain('/api/v1/matches?cursor=c2&limit=50');
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).not.toBeInTheDocument();
  });

  it('turns the server and map selectors into server_id and layer', async () => {
    const urls = stub(() => json({ items: [], next_cursor: null }));
    mockSearchParams = new URLSearchParams(`server=${SERVER}&layer=Narva_RAAS_v1`);
    render(<MatchesBrowser />);
    await screen.findByText('Ничего не нашлось');
    expect(urls.find((url) => url.startsWith('/api/v1/matches'))).toBe(
      `/api/v1/matches?server_id=${SERVER}&layer=Narva_RAAS_v1&limit=50`,
    );
    fireEvent.change(screen.getByLabelText('Период'), { target: { value: 'week' } });
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('preset=week'));
  });

  it('shows an honest error with a retry instead of an empty list', async () => {
    let attempt = 0;
    stub(() => {
      attempt += 1;
      return attempt === 1
        ? json({ code: 'internal', message: 'boom', request_id: 'r1' }, 500)
        : json({ items: [match('m1')], next_cursor: null });
    });
    render(<MatchesBrowser />);
    expect(await screen.findByRole('button', { name: 'Повторить' })).toBeInTheDocument();
    expect(screen.queryByText(/матчей нет/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(
      await within(await screen.findByRole('table')).findByText('Нарва RAAS'),
    ).toBeInTheDocument();
  });

  it('explains a missing permission instead of showing an error', async () => {
    stub(() =>
      json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'matches:read' },
          request_id: null,
        },
        403,
      ),
    );
    render(<MatchesBrowser />);
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.getByText(/matches:read/)).toBeInTheDocument();
  });
});
