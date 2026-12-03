// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let mockSearchParams = new URLSearchParams();
const replaceMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: replaceMock })),
  usePathname: vi.fn(() => '/external-bans'),
  useSearchParams: vi.fn(() => mockSearchParams),
}));

import { clearPlayerNames } from '@/lib/data/players';
import { json } from '@/test-support';
import { ExternalBansBrowser } from './ExternalBansBrowser';

const ban = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  source_id: 1,
  external_id: `ext-${id}`,
  steam_id: '76561198000000001',
  eos_id: null,
  player_id: 7,
  reason: 'Читы',
  expires_at: null,
  source_created_at: '2026-12-01T10:00:00Z',
  revoked_at: null,
  active: true,
  created_at: '2026-12-01T10:05:00Z',
  updated_at: '2026-12-01T10:05:00Z',
  ...extra,
});

/** Serves sources and a player card and hands every `/api/v1/external-bans…` request to `list`. */
function stub(list: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.startsWith('/api/v1/external-bans')) return Promise.resolve(list(url));
      if (url.startsWith('/api/v1/ban-sources'))
        return Promise.resolve(json({ items: [{ id: 1, name: 'SquadBanList' }] }));
      if (url.startsWith('/api/v1/players/7'))
        return Promise.resolve(json({ id: 7, last_name: 'Иван', names: [] }));
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  clearPlayerNames();
  vi.unstubAllGlobals();
  replaceMock.mockClear();
  mockSearchParams = new URLSearchParams();
});

describe('ExternalBansBrowser', () => {
  it('lists bans with the source name, linked player and permanence, asking only for real keys', async () => {
    const urls = stub(() =>
      json({
        items: [
          ban(2),
          ban(1, {
            player_id: null,
            expires_at: '2026-12-02T00:00:00Z',
            active: false,
            revoked_at: '2026-12-02T01:00:00Z',
          }),
        ],
        next_cursor: null,
      }),
    );
    render(<ExternalBansBrowser />);
    const table = within(await screen.findByRole('table'));
    expect(await table.findByRole('link', { name: 'Иван' })).toHaveAttribute(
      'href',
      '/all-players/7',
    );
    expect(table.getAllByText('SquadBanList')).toHaveLength(2);
    expect(table.getByText('Навсегда')).toBeInTheDocument();
    expect(table.getByText('Действует')).toBeInTheDocument();
    expect(table.getByText('Снят источником')).toBeInTheDocument();
    expect(table.getAllByText('76561198000000001')).toHaveLength(1);
    expect(urls.filter((u) => u.startsWith('/api/v1/external-bans'))).toEqual([
      '/api/v1/external-bans?limit=50',
    ]);
    expect(await screen.findByText('Больше банов нет')).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    stub(() => json({ items: [], next_cursor: null }));
    render(<ExternalBansBrowser />);
    expect(await screen.findByText('Внешних банов пока нет')).toBeInTheDocument();
  });

  it('loads the next page with the cursor and appends it', async () => {
    const urls = stub((url) =>
      url.includes('cursor=c2')
        ? json({ items: [ban(1)], next_cursor: null })
        : json({ items: [ban(2)], next_cursor: 'c2' }),
    );
    render(<ExternalBansBrowser />);
    fireEvent.click(await screen.findByRole('button', { name: 'Показать ещё' }));
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(3));
    expect(urls).toContain('/api/v1/external-bans?cursor=c2&limit=50');
  });

  it('turns source and status into source_id and active', async () => {
    const urls = stub(() => json({ items: [], next_cursor: null }));
    mockSearchParams = new URLSearchParams('source=1&status=inactive');
    render(<ExternalBansBrowser />);
    await screen.findByText('Ничего не нашлось');
    expect(urls.find((u) => u.startsWith('/api/v1/external-bans'))).toBe(
      '/api/v1/external-bans?source_id=1&active=false&limit=50',
    );
    fireEvent.change(screen.getByLabelText('Состояние'), { target: { value: 'active' } });
    expect(replaceMock).toHaveBeenCalledWith(expect.stringContaining('status=active'));
  });

  it('shows an honest error with a retry', async () => {
    let attempt = 0;
    stub(() => {
      attempt += 1;
      return attempt === 1
        ? json({ code: 'internal', message: 'boom', request_id: 'r1' }, 500)
        : json({ items: [ban(1)], next_cursor: null });
    });
    render(<ExternalBansBrowser />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('explains a missing permission', async () => {
    stub(() =>
      json(
        {
          code: 'forbidden',
          message: 'no',
          details: { permission: 'bans:read' },
          request_id: null,
        },
        403,
      ),
    );
    render(<ExternalBansBrowser />);
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.getByText(/bans:read/)).toBeInTheDocument();
  });
});
