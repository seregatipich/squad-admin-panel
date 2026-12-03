// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPlayerNames } from '@/lib/data/players';
import NotesFeedPage from './page';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const NOTE = {
  id: 7,
  player_id: 11,
  body: 'Подозрительная активность у точки',
  created_by_player_id: 22,
  created_by_service_account_id: null,
  created_at: '2026-12-01T10:00:00Z',
  updated_at: '2026-12-01T11:00:00Z',
};

const profile = (id: number, name: string) => ({
  steam_id: `7656119800000${id}`,
  eos_id: null,
  last_name: name,
  first_seen_at: '2026-01-01T00:00:00Z',
  last_seen_at: '2026-12-01T00:00:00Z',
  names: [],
  online_servers: [],
  id,
});

function stub(notes: (url: string, accept: string | null) => Response) {
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const accept = new Headers(init?.headers).get('accept');
    if (url.startsWith('/api/v1/notes')) return Promise.resolve(notes(url, accept));
    if (url === '/api/v1/players/11') return Promise.resolve(json(profile(11, 'Target')));
    if (url === '/api/v1/players/22') return Promise.resolve(json(profile(22, 'Admin')));
    return Promise.resolve(json({ error: 'not found' }, 404));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  cleanup();
  clearPlayerNames();
  vi.unstubAllGlobals();
});

describe('Лента заметок', () => {
  it('читает GET /notes без чужих параметров и показывает автора и игрока ссылками на профиль', async () => {
    const fetchMock = stub(() => json({ items: [NOTE], next_cursor: null }));
    render(<NotesFeedPage />);
    expect(await screen.findByText('Подозрительная активность у точки')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Admin')).toBeTruthy());
    expect(screen.getByText('Target')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Target' }).getAttribute('href')).toBe(
      '/all-players/11#notes',
    );
    expect(screen.getByRole('link', { name: 'Admin' }).getAttribute('href')).toBe(
      '/all-players/22',
    );
    expect(screen.getByText('(изм.)')).toBeTruthy();
    expect(screen.queryAllByRole('link')).toHaveLength(2);
    const urls = fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/notes'));
    expect(urls).toEqual(['/api/v1/notes?limit=50']);
  });

  it('принимает и голый массив из инвентаря', async () => {
    stub(() => json([NOTE]));
    render(<NotesFeedPage />);
    expect(await screen.findByText('Подозрительная активность у точки')).toBeTruthy();
  });

  it('пустая лента показывает пустое состояние', async () => {
    stub(() => json({ items: [], next_cursor: null }));
    render(<NotesFeedPage />);
    expect(await screen.findByText('Заметок пока нет')).toBeTruthy();
  });

  it('экспортирует CSV с Accept: text/csv', async () => {
    const fetchMock = stub((url, accept) =>
      url.startsWith('/api/v1/notes/export') && accept === 'text/csv'
        ? new Response('id,body\n', { headers: { 'content-type': 'text/csv' } })
        : json({ items: [], next_cursor: null }),
    );
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }),
    );
    render(<NotesFeedPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Экспорт CSV' }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith('/api/v1/notes/export'))).toBe(
        true,
      ),
    );
  });
});
