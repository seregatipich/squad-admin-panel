// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RETURN_TO_KEY } from '@/lib/return-to';
import LoginPage from './page';

beforeEach(() => {
  // /api/v1/me returns 401 so the page stays on the login screen.
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('unauthorized', { status: 401 }))),
  );
  window.history.replaceState({}, '', '/login');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe('LoginPage', () => {
  it('checks the session without the browser cache and survives a network failure', async () => {
    const fetchMock = vi.fn(() => Promise.reject(new Error('offline')));
    vi.stubGlobal('fetch', fetchMock);
    render(<LoginPage />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/me',
      expect.objectContaining({ credentials: 'include', cache: 'no-store' }),
    );
    expect(screen.getByRole('link', { name: 'Войти через Steam' })).toBeInTheDocument();
  });

  it('remembers a same-origin next path for after the Steam login', async () => {
    window.history.replaceState({}, '', '/login?next=%2Fservers%2Fabc%3Ftab%3Devents');
    render(<LoginPage />);
    await waitFor(() =>
      expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBe('/servers/abc?tab=events'),
    );
  });

  it('drops an off-site next', async () => {
    window.history.replaceState({}, '', '/login?next=%2F%2Fevil.example');
    render(<LoginPage />);
    await screen.findByRole('link', { name: 'Войти через Steam' });
    expect(window.sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it('links to the first-run setup', async () => {
    render(<LoginPage />);
    expect(await screen.findByRole('link', { name: 'Назначить владельца' })).toHaveAttribute(
      'href',
      '/setup',
    );
  });

  it('renders the sign-in call to action in Russian', async () => {
    render(<LoginPage />);
    expect(
      screen.getByRole('heading', { name: 'Squad — панель администратора' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Войти через Steam' })).toBeInTheDocument();
    expect(screen.queryByText(/единственный способ входа/i)).not.toBeInTheDocument();
  });

  it('localizes the auth_failed error banner', async () => {
    window.history.replaceState({}, '', '/login?error=auth_failed');
    render(<LoginPage />);
    await waitFor(() =>
      expect(
        screen.getByText('Не удалось проверить вход через Steam. Попробуйте ещё раз.'),
      ).toBeInTheDocument(),
    );
  });

  it('shows the logout_failed banner and does not probe the session', async () => {
    window.history.replaceState({}, '', '/login?error=logout_failed');
    render(<LoginPage />);
    await waitFor(() =>
      expect(screen.getByText(/Не удалось завершить сессию на сервере/)).toBeInTheDocument(),
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('interpolates the Steam ID into the not_authorized error', async () => {
    window.history.replaceState({}, '', '/login?error=not_authorized&steam_id64=76561198000000001');
    render(<LoginPage />);
    await waitFor(() =>
      expect(
        screen.getByText(
          'Steam ID 76561198000000001 не имеет доступа к панели. Обратитесь к администратору.',
        ),
      ).toBeInTheDocument(),
    );
  });

  it('does not render a language selector', () => {
    render(<LoginPage />);
    // Nothing else on this page uses role="group" (the removed LocaleSwitch rendered a <fieldset>), so its absence guards against the selector coming back.
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });
});
