// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import { CompareOnlineView } from './CompareOnlineView';

const PLAYER_A = 'a1e2c3d4-0000-0000-0000-00000000000a';
const PLAYER_B = 'b1e2c3d4-0000-0000-0000-00000000000b';
const PLAYER_C = 'c1e2c3d4-0000-0000-0000-00000000000c';

function compareBody(otherId: string, otherName: string) {
  return {
    window: { from: '2026-06-29', to: '2026-07-05' },
    players: [
      { id: PLAYER_A, canonical_name: 'PlayerA', steam_id64: null },
      { id: otherId, canonical_name: otherName, steam_id64: null },
    ],
    sessions: { a: [], b: [] },
    overlap: { total_seconds: 0, concurrent_count: 0, intervals: [] },
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * Types into the player picker and lets its 250 ms search debounce elapse on a
 * fake clock. Timers are real again on return: testing-library's `findBy*`
 * waits on a real `setTimeout` and would hang while it is faked.
 */
async function typeSearchAndWaitForDebounce(input: HTMLElement, value: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.change(input, { target: { value } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
  } finally {
    vi.useRealTimers();
  }
}

describe('CompareOnlineView', () => {
  // Regression: «Повторить» dropped load()'s cancel function, so a late answer for the previous
  // player overwrote the newly selected one.
  it('never lets a retried request for the previous player overwrite the current one', async () => {
    let releaseRetry: (response: Response) => void = () => {};
    let compareCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.startsWith('/api/v1/players/search?q=')) {
          return Promise.resolve(json({ items: [{ id: PLAYER_C, canonical_name: 'PlayerC' }] }));
        }
        compareCalls += 1;
        if (url.includes(`other=${PLAYER_C}`)) {
          return Promise.resolve(json(compareBody(PLAYER_C, 'PlayerC')));
        }
        if (compareCalls === 1) return Promise.resolve(json({ error: 'boom' }, 500));
        return new Promise<Response>((resolve) => {
          releaseRetry = resolve;
        });
      }),
    );

    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));

    await typeSearchAndWaitForDebounce(screen.getByRole('combobox'), 'Pla');
    fireEvent.click(await screen.findByRole('option', { name: 'PlayerC' }));
    await screen.findByText(/Игрок B \(PlayerC\)/);

    await act(async () => {
      releaseRetry(json(compareBody(PLAYER_B, 'PlayerB')));
    });

    expect(screen.getByText(/Игрок B \(PlayerC\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Игрок B \(PlayerB\)/)).not.toBeInTheDocument();
  }, 15_000);

  it('reports a response that is not about the selected player instead of drawing it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(json(compareBody(PLAYER_C, 'PlayerC')))),
    );

    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);

    await screen.findByText('Не удалось сравнить онлайн');
    expect(screen.queryByText(/Игрок B \(PlayerC\)/)).not.toBeInTheDocument();
  });

  it('reports a malformed body instead of crashing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(json({ players: [] }))),
    );

    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);

    await screen.findByText('Не удалось сравнить онлайн');
  });

  it('retries through the effect and renders the answer', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        calls += 1;
        return Promise.resolve(
          calls === 1 ? json({ error: 'boom' }, 500) : json(compareBody(PLAYER_B, 'PlayerB')),
        );
      }),
    );

    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));

    await screen.findByText(/Игрок B \(PlayerB\)/);
  });

  it.each([
    ['same_player', 'Нельзя сравнивать игрока с самим собой.'],
    ['invalid_window', 'Некорректный период сравнения.'],
    ['window_too_large', 'Период сравнения слишком большой.'],
    ['player_not_found', 'Игрок не найден.'],
  ])('shows %s as Russian text, not the raw API code', async (code, text) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(json({ error: code }, 400))),
    );
    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText(code)).not.toBeInTheDocument();
  });

  it('keeps the malformed-body message instead of reporting a connection problem', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(json({ players: [] }))),
    );
    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);

    expect(await screen.findByText('Некорректный ответ сервера')).toBeInTheDocument();
  });

  // Regression: the picker offered the player being viewed, and the API then
  // answered 400 same_player.
  it('refuses to compare a player with themselves', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.startsWith('/api/v1/players/search?q=')) {
        return Promise.resolve(json({ items: [{ id: PLAYER_A, canonical_name: 'PlayerA' }] }));
      }
      return Promise.resolve(json(compareBody(PLAYER_B, 'PlayerB')));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<CompareOnlineView playerId={PLAYER_A} />);

    await typeSearchAndWaitForDebounce(screen.getByRole('combobox'), 'Pla');
    fireEvent.click(await screen.findByRole('option', { name: 'PlayerA' }));

    expect(await screen.findByText('Нельзя сравнивать игрока с самим собой.')).toBeInTheDocument();
    expect(screen.getByText('Второй игрок не выбран')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('compare-online'))).toBe(
      false,
    );
  }, 15_000);

  it('ignores a deep-linked second player equal to the viewed one', () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_A} />);

    expect(screen.getByText('Второй игрок не выбран')).toBeInTheDocument();
    // The empty screen now loads «Часто играет с» suggestions; no compare request goes out.
    expect(
      fetchMock.mock.calls.some((call: unknown[]) => String(call[0]).includes('compare-online')),
    ).toBe(false);
  });

  it('offers frequent co-players as quick picks while no second player is chosen', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.includes('/coplay')) {
        return Promise.resolve(
          json({
            partners: [
              {
                player_id: PLAYER_B,
                player_name: 'PlayerB',
                overlap_seconds: 7200,
                shared_session_count: 6,
              },
            ],
          }),
        );
      }
      return Promise.resolve(json(compareBody(PLAYER_B, 'PlayerB')));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<CompareOnlineView playerId={PLAYER_A} />);

    expect(await screen.findByRole('link', { name: 'PlayerB' })).toHaveAttribute(
      'href',
      `/all-players/${PLAYER_A}/compare?other=${PLAYER_B}`,
    );
  });
});
