// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

let params = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: vi.fn(() => ({ replace: vi.fn() })),
  usePathname: vi.fn(() => '/moderation/teamkills'),
  useSearchParams: vi.fn(() => params),
}));

import { TeamkillsBrowser } from './TeamkillsBrowser';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const SRV = '019dbac8-ceb0-77ab-859b-bfa9a282ee2c';

const died = (id: number, teamkill: boolean) => ({
  server_id: SRV,
  id,
  event_at: '2026-12-03T05:00:00.000Z',
  event_type: 'PLAYER_DIED',
  match_id: null,
  payload: {
    data: { weapon: 'BP_SVD' },
    ctx: {
      match_id: null,
      steam_id: null,
      eos_id: null,
      team_id: 1,
      squad_id: null,
      participants: [
        { role: 'attacker', steam_id: `7656119800000${id}`, eos_id: null },
        { role: 'victim', steam_id: '7656119899999999', eos_id: null },
      ],
      teamkill,
      by: null,
      backfill: false,
    },
  },
});

function stub(pages: Array<{ items: unknown[]; next_cursor: string | null }>) {
  const urls: string[] = [];
  let n = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/v1/events')) {
        urls.push(url);
        return Promise.resolve(json(pages[Math.min(n++, pages.length - 1)]));
      }
      return Promise.resolve(
        json({ items: [{ id: SRV, name: 'Гарнизон | Narva' }], next_cursor: null }),
      );
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  params = new URLSearchParams();
});

describe('TeamkillsBrowser', () => {
  it('lists only teamkills from PLAYER_DIED events and scans the next page for more', async () => {
    const urls = stub([
      { items: [died(1, false), died(2, true)], next_cursor: 'c1' },
      { items: [died(3, true)], next_cursor: null },
    ]);
    render(<TeamkillsBrowser />);

    expect(await screen.findByText('76561198000002')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('76561198000003')).toBeInTheDocument());
    expect(screen.queryByText('76561198000001')).not.toBeInTheDocument();
    expect(urls[0]).toBe('/api/v1/events?types=PLAYER_DIED&limit=200');
    expect(urls[1]).toBe('/api/v1/events?types=PLAYER_DIED&cursor=c1&limit=200');
    expect(screen.getByText('Найдено: 2')).toBeInTheDocument();
  });

  it('says so when the period holds no teamkills, and offers to search further when not exhausted', async () => {
    stub([{ items: [died(1, false)], next_cursor: null }]);
    render(<TeamkillsBrowser />);
    expect(await screen.findByText(/Тимкиллов за период/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Искать дальше' })).not.toBeInTheDocument();
  });

  it('shows the access state on 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input).startsWith('/api/v1/events')
            ? json({ code: 'forbidden', message: 'no', details: null, request_id: 'r' }, 403)
            : json({ items: [], next_cursor: null }),
        ),
      ),
    );
    render(<TeamkillsBrowser />);
    expect(await screen.findByText('Нет доступа')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
