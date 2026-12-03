// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '@/test-support';
import { CompareOnlineView } from './CompareOnlineView';

const PLAYER_A = 1;
const PLAYER_B = 2;
const PLAYER_C = 3;
const NAMES: Record<number, string> = { 1: 'PlayerA', 2: 'PlayerB', 3: 'PlayerC' };

function compareBody(otherId: number) {
  return {
    from: '2026-06-29T00:00:00Z',
    to: '2026-07-06T00:00:00Z',
    players: [
      { player_id: PLAYER_A, minutes: 0, intervals: [] },
      { player_id: otherId, minutes: 0, intervals: [] },
    ],
    overlaps: [],
  };
}

/**
 * Fetch stub: nicknames for `GET /players/{id}`, `searchItems` for `GET /players?q=`, and
 * `compare` for `GET /players/compare-online`.
 */
function routes(
  compare: (url: string) => Promise<Response>,
  searchItems: Array<{ id: number; last_name: string }> = [],
) {
  return vi.fn((url: string) => {
    const name = /^\/api\/v1\/players\/(\d+)$/.exec(url);
    if (name)
      return Promise.resolve(json({ id: Number(name[1]), last_name: NAMES[Number(name[1])] }));
    if (url.startsWith('/api/v1/players?')) {
      return Promise.resolve(json({ items: searchItems, next_cursor: null }));
    }
    return compare(url);
  });
}

const envelope = (code: string) => ({ code, message: code, details: null, request_id: 'r1' });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * Types into the player picker. The 250 ms search debounce runs on the real clock: a fake clock
 * switched back to real mid-flight dropped timers that the pending fetches still waited on, and
 * the test hung under load. `findBy*` (5 s) then waits for the options.
 */
function typeSearch(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

describe('CompareOnlineView', () => {
  it('shows a placeholder, never #id, while the second player name is loading', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const name = /^\/api\/v1\/players\/(\d+)$/.exec(url);
        if (name) {
          const id = Number(name[1]);
          const answer = () => json({ id, last_name: NAMES[id] });
          return id === PLAYER_B ? gate.then(answer) : Promise.resolve(answer());
        }
        return new Promise<Response>(() => {});
      }),
    );
    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);
    expect(screen.queryByText(/#2/)).toBeNull();
    expect(screen.getByText('…')).toBeTruthy();
    await act(async () => {
      release();
    });
    await waitFor(() => expect(screen.getByText('PlayerB')).toBeTruthy());
  });

  // Regression: «Повторить» dropped load()'s cancel function, so a late answer for the previous
  // player overwrote the newly selected one.
  it('never lets a retried request for the previous player overwrite the current one', async () => {
    let releaseRetry: (response: Response) => void = () => {};
    let compareCalls = 0;
    vi.stubGlobal(
      'fetch',
      routes(
        (url) => {
          compareCalls += 1;
          if (url.includes(`players=${PLAYER_A}%2C${PLAYER_C}`)) {
            return Promise.resolve(json(compareBody(PLAYER_C)));
          }
          if (compareCalls === 1) return Promise.resolve(json({ error: 'boom' }, 500));
          return new Promise<Response>((resolve) => {
            releaseRetry = resolve;
          });
        },
        [{ id: PLAYER_C, last_name: 'PlayerC' }],
      ),
    );

    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));

    typeSearch(screen.getByRole('combobox'), 'Pla');
    fireEvent.click(await screen.findByRole('option', { name: 'PlayerC' }));
    await screen.findByText(/Игрок B \(PlayerC\)/);

    await act(async () => {
      releaseRetry(json(compareBody(PLAYER_B)));
    });

    expect(screen.getByText(/Игрок B \(PlayerC\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Игрок B \(PlayerB\)/)).not.toBeInTheDocument();
  }, 15_000);

  it('reports a response that is not about the selected player instead of drawing it', async () => {
    vi.stubGlobal(
      'fetch',
      routes(() => Promise.resolve(json(compareBody(PLAYER_C)))),
    );

    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);

    await screen.findByText('Не удалось сравнить онлайн');
    expect(screen.queryByText(/Игрок B \(PlayerC\)/)).not.toBeInTheDocument();
  });

  it('reports a malformed body instead of crashing', async () => {
    vi.stubGlobal(
      'fetch',
      routes(() => Promise.resolve(json({ players: [] }))),
    );

    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);

    await screen.findByText('Не удалось сравнить онлайн');
  });

  it('retries through the effect and renders the answer', async () => {
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      routes(() => {
        calls += 1;
        return Promise.resolve(
          calls === 1 ? json({ error: 'boom' }, 500) : json(compareBody(PLAYER_B)),
        );
      }),
    );

    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Повторить' }));

    await screen.findByText(/Игрок B \(PlayerB\)/);
  });

  it.each([
    ['invalid_args', 'Некорректный запрос сравнения.'],
    ['date_range_too_long', 'Период сравнения слишком большой.'],
    ['not_found', 'Игрок не найден.'],
  ])('shows %s as Russian text, not the raw API code', async (code, text) => {
    vi.stubGlobal(
      'fetch',
      routes(() => Promise.resolve(json(envelope(code), 400))),
    );
    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);

    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText(code)).not.toBeInTheDocument();
  });

  it('keeps the malformed-body message instead of reporting a connection problem', async () => {
    vi.stubGlobal(
      'fetch',
      routes(() => Promise.resolve(json({ players: [] }))),
    );
    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_B} />);

    expect(await screen.findByText('Некорректный ответ сервера')).toBeInTheDocument();
  });

  // Regression: the picker offered the player being viewed, and the API then
  // answered 400 same_player.
  it('refuses to compare a player with themselves', async () => {
    const fetchMock = routes(
      () => Promise.resolve(json(compareBody(PLAYER_B))),
      [{ id: PLAYER_A, last_name: 'PlayerA' }],
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<CompareOnlineView playerId={PLAYER_A} />);

    typeSearch(screen.getByRole('combobox'), 'Pla');
    fireEvent.click(await screen.findByRole('option', { name: 'PlayerA' }));

    expect(await screen.findByText('Нельзя сравнивать игрока с самим собой.')).toBeInTheDocument();
    expect(screen.getByText('Второй игрок не выбран')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('compare-online'))).toBe(
      false,
    );
  }, 15_000);

  it('ignores a deep-linked second player equal to the viewed one', () => {
    const fetchMock = vi.fn((_url: string) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    render(<CompareOnlineView playerId={PLAYER_A} initialOther={PLAYER_A} />);

    expect(screen.getByText('Второй игрок не выбран')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('compare-online'))).toBe(
      false,
    );
  });
});
