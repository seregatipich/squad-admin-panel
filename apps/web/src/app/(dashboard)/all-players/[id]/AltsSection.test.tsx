// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AltsSection } from './AltsSection';

const LINKS = {
  links: [
    {
      id: 'link-1',
      link_type: 'alt',
      status: 'confirmed',
      note: null,
      created_at: '2026-07-01T00:00:00.000Z',
      updated_at: '2026-07-01T00:00:00.000Z',
      created_by: null,
      other_player: { id: 'confirmed-1', current_name: 'Подтверждённый', steam_id64: null },
    },
  ],
};

const candidate = (id: string, score: number) => ({
  player_id: id,
  current_name: id,
  steam_id64: null,
  shared_ip_count: 2,
  ignored_shared_ip_count: 0,
  min_time_delta_seconds: 90,
  score,
  confidence: 'high' as const,
  has_active_ban: false,
  has_permanent_ban: score === 100,
  signals: {
    shared_ips: { value: 2, weight: 50 },
    shared_names: { value: [], weight: 25 },
    young_account: { value: false, weight: 15 },
    steamid_proximity: { value: false, weight: 10 },
  },
  link: null,
});

/** Раскрывает секцию тем же способом, что и оператор — кнопкой раскрытия. */
function expand() {
  fireEvent.click(screen.getByRole('button', { name: 'Показать' }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AltsSection', () => {
  it('does not fetch ALT data until the section is expanded', () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    render(<AltsSection playerId="player-1" />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Показать' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('puts confirmed links first and shows the candidate signal details', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        return Promise.resolve(
          new Response(
            JSON.stringify(
              url.includes('/links') ? LINKS : { candidates: [candidate('Alt-1', 100)], total: 1 },
            ),
            { status: 200 },
          ),
        );
      }),
    );
    render(<AltsSection playerId="player-1" />);
    expand();
    expect(await screen.findByText('Подтверждённый')).toBeInTheDocument();

    const row = screen.getByRole('link', { name: 'Alt-1' }).closest('tr');
    if (!row) throw new Error('candidate row not found');
    const cells = within(row).getAllByRole('cell');
    // Ник, уверенность, общих IP, разница во времени.
    expect(cells[1]).toHaveTextContent('высокая (100)');
    expect(cells[2]).toHaveTextContent('2');
    expect(cells[3]).toHaveTextContent('1 мин');
    expect(within(row).getByText('перманентный бан')).toBeInTheDocument();
  });

  it('hides entirely when a protected ALT endpoint returns 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })),
      ),
    );
    const { container } = render(<AltsSection playerId="player-1" />);
    expand();
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('renders elapsed-time edge cases and rejected candidates after expanding the list', async () => {
    const rejected = {
      ...candidate('Rejected-1', 20),
      link: {
        id: 'decision-1',
        link_type: 'unrelated' as const,
        status: 'rejected' as const,
        note: null,
        decided_by_name: null,
        decided_at: '2026-07-02T00:00:00.000Z',
      },
    };
    const noName = {
      ...candidate('NoName-1', 40),
      current_name: null,
      min_time_delta_seconds: null,
    };
    const longElapsed = { ...candidate('Long-1', 60), min_time_delta_seconds: 3600 };
    const shortElapsed = { ...candidate('Short-1', 70), min_time_delta_seconds: 10 };
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              String(input).includes('/links')
                ? {
                    links: [
                      ...LINKS.links,
                      { ...LINKS.links[0], id: 'link-2', other_player: null },
                    ],
                  }
                : { candidates: [noName, longElapsed, shortElapsed, rejected], total: 4 },
            ),
          ),
        ),
      ),
    );
    render(<AltsSection playerId="player-1" />);
    expand();
    expect(await screen.findByRole('link', { name: '—' })).toHaveAttribute(
      'href',
      '/all-players/NoName-1',
    );
    expect(screen.getByText('10 с')).toBeInTheDocument();
    expect(screen.getByText('1 ч 0 мин')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Все кандидаты' }));
    expect(await screen.findByText(/Отклонено админом неизвестным админом/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Свернуть список' })).toBeInTheDocument();
  });

  it('shows a load error with a retry action when an ALT endpoint fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          new Response(JSON.stringify({ error: 'down' }), {
            status: String(input).includes('/links') ? 503 : 200,
          }),
        ),
      ),
    );
    render(<AltsSection playerId="player-1" />);
    expand();
    const banner = await screen.findByRole('alert');
    expect(banner).toHaveTextContent('Не удалось загрузить возможные альты');
    expect(banner).toHaveTextContent('Сервер вернул ошибку (код 503).');
    expect(within(banner).getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  describe('decisions', () => {
    const decided = (id: string, status: 'confirmed' | 'rejected') => ({
      ...candidate(id, 50),
      link: {
        id: `link-of-${id}`,
        link_type: status === 'confirmed' ? ('alt' as const) : ('unrelated' as const),
        status,
        note: null,
        decided_by_name: 'Админ',
        decided_at: '2026-07-02T00:00:00.000Z',
      },
    });

    function stubDecisionApi(candidates: unknown[], total = candidates.length) {
      const writes: Array<{ url: string; method: string; body: unknown }> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (init?.method && init.method !== 'GET') {
            writes.push({
              url,
              method: init.method,
              body: init.body ? JSON.parse(String(init.body)) : null,
            });
            return Promise.resolve(new Response('{}', { status: 200 }));
          }
          return Promise.resolve(
            new Response(
              JSON.stringify(url.includes('/links') ? { links: [] } : { candidates, total }),
              {
                status: 200,
              },
            ),
          );
        }),
      );
      return writes;
    }

    // Regression: POST answers 409 link_exists for a pair that already has a
    // decision, so «Подтвердить» on a rejected pair always failed.
    it('changes a rejected decision through PATCH on the existing link', async () => {
      const writes = stubDecisionApi([decided('Rejected-1', 'rejected')]);
      render(<AltsSection playerId="player-1" />);
      expand();
      fireEvent.click(await screen.findByRole('button', { name: 'Все кандидаты' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить' }));

      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toEqual({
        url: '/api/v1/player-links/link-of-Rejected-1',
        method: 'PATCH',
        body: { link_type: 'alt', status: 'confirmed' },
      });
      expect(screen.queryByRole('button', { name: 'Отклонить' })).not.toBeInTheDocument();
    });

    it('offers only «Отклонить» for a confirmed pair and sends it as PATCH', async () => {
      const writes = stubDecisionApi([decided('Confirmed-1', 'confirmed')]);
      render(<AltsSection playerId="player-1" />);
      expand();
      expect(await screen.findByText('Подтверждено')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Все кандидаты' }));
      expect(screen.queryByRole('button', { name: 'Подтвердить' })).not.toBeInTheDocument();
      fireEvent.click(await screen.findByRole('button', { name: 'Отклонить' }));

      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toMatchObject({
        url: '/api/v1/player-links/link-of-Confirmed-1',
        method: 'PATCH',
        body: { link_type: 'unrelated', status: 'rejected' },
      });
    });

    it('creates the first decision for an undecided pair through POST', async () => {
      const writes = stubDecisionApi([candidate('Fresh-1', 40)]);
      render(<AltsSection playerId="player-1" />);
      expand();
      fireEvent.click(await screen.findByRole('button', { name: 'Все кандидаты' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Подтвердить' }));

      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes[0]).toMatchObject({
        url: '/api/v1/players/player-1/links',
        method: 'POST',
        body: { other_player_id: 'Fresh-1', link_type: 'alt', status: 'confirmed' },
      });
    });

    it('labels a capped candidate list with the server total', async () => {
      stubDecisionApi([candidate('Alt-1', 40)], 250);
      render(<AltsSection playerId="player-1" />);
      expand();
      expect(await screen.findByText(/показаны 1 из 250/)).toBeInTheDocument();
    });
  });
});
