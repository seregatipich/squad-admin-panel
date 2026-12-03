// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PlayerSearchSelect } from './PlayerSearchSelect';

function stubFetch(items: Array<{ id: number; last_name: string }>) {
  const body = {
    items: items.map((item) => ({ steam_id: null, eos_id: null, ...item })),
    next_cursor: null,
  };
  return vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(new Response(JSON.stringify(body), { status: 200 })),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('PlayerSearchSelect', () => {
  it('queries GET /players?q= with a short limit', async () => {
    const fetchMock = stubFetch([{ id: 1, last_name: 'Игрок' }]);
    vi.stubGlobal('fetch', fetchMock);
    render(<PlayerSearchSelect placeholder="Поиск игрока" onSelect={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText('Поиск игрока'), { target: { value: 'иг' } });

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), 'http://x');
    expect(url.pathname).toBe('/api/v1/players');
    expect(url.searchParams.get('q')).toBe('иг');
    expect(url.searchParams.get('limit')).toBe('8');
  });

  it('clears the loading and open state once the query shrinks below two characters', async () => {
    const fetchMock = stubFetch([{ id: 1, last_name: 'Игрок' }]);
    vi.stubGlobal('fetch', fetchMock);
    render(<PlayerSearchSelect placeholder="Поиск игрока" onSelect={() => {}} />);

    const input = screen.getByPlaceholderText('Поиск игрока');
    fireEvent.change(input, { target: { value: 'иг' } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await screen.findByRole('option', { name: 'Игрок' });

    fireEvent.change(input, { target: { value: 'и' } });

    await waitFor(() => expect(input).toHaveAttribute('aria-expanded', 'false'));
    expect(screen.queryByText('Поиск игроков')).not.toBeInTheDocument();
  });
});
