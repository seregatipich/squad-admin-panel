// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/settings/clan-guard'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import ClanGuardSettingsPage from './page';

function mockFetch() {
  return vi.fn((input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith('/api/v1/settings/clan-guard')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ enabled: true, grace_period_seconds: 300, updated_at: null }),
          { status: 200 },
        ),
      );
    }
    if (url.endsWith('/api/v1/me')) {
      return Promise.resolve(
        new Response(JSON.stringify({ can_manage_clans: true }), { status: 200 }),
      );
    }
    return Promise.reject(new Error(`unexpected fetch: ${url}`));
  });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ClanGuardSettingsPage', () => {
  it('is a valid React component', () => {
    expect(ClanGuardSettingsPage).toBeDefined();
    expect(typeof ClanGuardSettingsPage).toBe('function');
  });

  it('loads settings and renders the kill-switch and grace-period field', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<ClanGuardSettingsPage />);
    expect(await screen.findByText('Защита клан-тегов')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByLabelText('Механизм защиты клан-тегов')).toBeChecked();
    });
    expect(screen.getByDisplayValue('300')).toBeInTheDocument();
  });

  it('keeps the badge on the saved state and warns about unsaved changes until Save succeeds', async () => {
    vi.stubGlobal('fetch', mockFetch());
    render(<ClanGuardSettingsPage />);
    await waitFor(() => {
      expect(screen.getByLabelText('Механизм защиты клан-тегов')).toBeChecked();
    });
    expect(screen.getByText('Механизм активен')).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByLabelText('Механизм защиты клан-тегов'));

    // The switch flips, but the badge must still reflect the saved (server) state
    // and the page must surface that the change has not been saved yet.
    expect(screen.getByText('Механизм активен')).toBeInTheDocument();
    expect(screen.getByText(/несохранённые изменения/i)).toBeInTheDocument();
  });

  it('shows an error banner instead of an endless skeleton when /api/v1/me fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/v1/settings/clan-guard')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ enabled: true, grace_period_seconds: 300, updated_at: null }),
              { status: 200 },
            ),
          );
        }
        if (url.endsWith('/api/v1/me')) {
          return Promise.resolve(new Response(null, { status: 500 }));
        }
        return Promise.reject(new Error(`unexpected fetch: ${url}`));
      }),
    );
    render(<ClanGuardSettingsPage />);
    expect(
      await screen.findByText('Не удалось загрузить данные пользователя: 500'),
    ).toBeInTheDocument();
  });

  it('shows an error banner instead of an unhandled rejection on a network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('network down'))),
    );
    render(<ClanGuardSettingsPage />);
    expect(
      await screen.findByText('Не удалось загрузить настройки: ошибка сети.'),
    ).toBeInTheDocument();
  });

  it('keeps the typed grace period when Повторить re-reads after a failed save', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/api/v1/settings/clan-guard') && init?.method === 'PATCH') {
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'db_down' }), { status: 500 }),
          );
        }
        if (url.endsWith('/api/v1/settings/clan-guard')) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ enabled: true, grace_period_seconds: 300, updated_at: null }),
              { status: 200 },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ can_manage_clans: true }), { status: 200 }),
        );
      }),
    );
    render(<ClanGuardSettingsPage />);
    const user = userEvent.setup();
    const grace = await screen.findByDisplayValue('300');
    await user.clear(grace);
    await user.type(grace, '120');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText(/Сервер вернул ошибку \(код 500\)/)).toBeInTheDocument();
    expect(screen.queryByText(/db_down/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Повторить' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Повторить' })).toBeNull());
    expect(screen.getByLabelText('Грейс-период (сек.)')).toHaveValue(120);
  });
});
