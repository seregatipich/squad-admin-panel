// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PublicPageCard from './PublicPageCard';

function mockPatch(response: () => Promise<Response>) {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/settings') && init?.method === 'PATCH') return response();
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PublicPageCard', () => {
  it('names the current visibility in words next to the switch', () => {
    vi.stubGlobal(
      'fetch',
      mockPatch(() => Promise.resolve(new Response('{}', { status: 200 }))),
    );
    render(<PublicPageCard clanId="clan-1" initialPublic={false} onSaved={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Публичная страница клана' })).toBeInTheDocument();
    expect(screen.getByText('Скрытый')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Публичная страница клана' })).not.toBeChecked();
  });

  it('PATCHes is_public to /api/v1/clans/:id/settings and reports the save', async () => {
    vi.stubGlobal(
      'fetch',
      mockPatch(() =>
        Promise.resolve(new Response(JSON.stringify({ is_public: true }), { status: 200 })),
      ),
    );
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<PublicPageCard clanId="clan-1" initialPublic={false} onSaved={onSaved} />);
    await user.click(screen.getByRole('switch', { name: 'Публичная страница клана' }));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/v1/clans/clan-1/settings',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ is_public: true }) }),
      );
    });
    expect(await screen.findByText('Публичный')).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('keeps the previous state and shows the reason when the API refuses', async () => {
    vi.stubGlobal(
      'fetch',
      mockPatch(() => Promise.resolve(new Response('{"error":"forbidden"}', { status: 403 }))),
    );
    const onSaved = vi.fn();
    const user = userEvent.setup();
    render(<PublicPageCard clanId="clan-1" initialPublic={true} onSaved={onSaved} />);
    await user.click(screen.getByRole('switch', { name: 'Публичная страница клана' }));

    expect(await screen.findByText(/Не удалось изменить видимость/)).toBeInTheDocument();
    expect(screen.getByText('Публичный')).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });
});
