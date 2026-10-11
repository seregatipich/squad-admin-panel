// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaysWithSection } from './PlaysWithSection';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PlaysWithSection', () => {
  it('renders the top co-play partners and compare links', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              partners: [
                {
                  player_id: 'partner-1',
                  player_name: 'Частый напарник',
                  overlap_seconds: 7200,
                  shared_session_count: 10,
                  by_server: [],
                },
              ],
            }),
          ),
        ),
      ),
    );
    render(<PlaysWithSection playerId="player-1" />);
    expect(await screen.findByText('Частый напарник')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Сессий' })).toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Сравнить' })).toHaveAttribute(
      'href',
      '/all-players/player-1/compare?other=partner-1',
    );
  });

  it('hides on a panel-access denial', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 })),
      ),
    );
    const { container } = render(<PlaysWithSection playerId="player-1" />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('shows an empty-state message when no partners clear the threshold', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify({ partners: [] }), { status: 200 }))),
    );
    render(<PlaysWithSection playerId="player-1" />);
    expect(
      await screen.findByText('Совместных игровых сессий выше порога не найдено.'),
    ).toBeInTheDocument();
  });

  it('renders a placeholder for a partner without a current name', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              partners: [
                {
                  player_id: 'partner-2',
                  player_name: null,
                  overlap_seconds: 30,
                  shared_session_count: 1,
                },
              ],
            }),
          ),
        ),
      ),
    );
    render(<PlaysWithSection playerId="player-1" />);
    expect(await screen.findByText('—')).toBeInTheDocument();
    expect(screen.getByText('30с')).toBeInTheDocument();
  });

  it('shows a request error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'down' }), { status: 503 })),
      ),
    );
    render(<PlaysWithSection playerId="player-1" />);
    expect(await screen.findByText('Не удалось загрузить напарников')).toBeInTheDocument();
    expect(screen.getByText('Сервер вернул ошибку (код 503).')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  // Regression (#453): the card fetched twenty partners plus the per-server
  // split, then showed ten.
  it('asks for exactly the ten partners it shows', async () => {
    const fetchMock = vi.fn((_url: string) =>
      Promise.resolve(new Response(JSON.stringify({ partners: [] }), { status: 200 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<PlaysWithSection playerId="player-1" />);

    await screen.findByText('Постоянных напарников нет');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/players/player-1/coplay?limit=10');
  });

  // Regression (#456): the body was cast with `as`.
  it('reports a malformed body as an error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ partners: 'x' }), { status: 200 })),
      ),
    );
    render(<PlaysWithSection playerId="player-1" />);

    expect(await screen.findByText('Не удалось загрузить напарников')).toBeInTheDocument();
  });

  // Regression: after navigating to another player the previous player's
  // partners stayed on screen until the new answer arrived.
  it('drops the previous player partners while the next player loads', async () => {
    const pending = new Promise<Response>(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.includes('/player-1/')
          ? Promise.resolve(
              new Response(
                JSON.stringify({
                  partners: [
                    {
                      player_id: 'partner-1',
                      player_name: 'Старый напарник',
                      overlap_seconds: 60,
                      shared_session_count: 1,
                    },
                  ],
                }),
              ),
            )
          : pending,
      ),
    );
    const { rerender } = render(<PlaysWithSection playerId="player-1" />);
    expect(await screen.findByText('Старый напарник')).toBeInTheDocument();

    rerender(<PlaysWithSection playerId="player-2" />);
    await waitFor(() => expect(screen.queryByText('Старый напарник')).not.toBeInTheDocument());
  });
});
