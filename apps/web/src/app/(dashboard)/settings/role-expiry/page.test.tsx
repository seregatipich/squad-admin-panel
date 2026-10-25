// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/settings/role-expiry'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

import RoleExpirySettingsPage from './page';

const SAVED = {
  windows_days: [7, 3, 1],
  warn_in_game: true,
  updated_at: null,
  updated_by_player_id: null,
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

function stubApi(permissions: string[], calls: Call[] = []) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith('/api/v1/settings/role-expiry') && method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Promise.resolve(
          new Response(JSON.stringify({ ...SAVED, ...body }), { status: 200 }),
        );
      }
      if (url.endsWith('/api/v1/settings/role-expiry')) {
        return Promise.resolve(new Response(JSON.stringify(SAVED), { status: 200 }));
      }
      if (url.endsWith('/api/v1/me')) {
        return Promise.resolve(new Response(JSON.stringify({ permissions }), { status: 200 }));
      }
      return Promise.reject(new Error(`unexpected fetch: ${url}`));
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RoleExpirySettingsPage', () => {
  it('loads both settings from /api/v1/settings/role-expiry', async () => {
    stubApi(['user:manage_roles']);
    render(<RoleExpirySettingsPage />);
    expect(await screen.findByDisplayValue('7, 3, 1')).toBeInTheDocument();
    expect(screen.getByLabelText('Предупреждать игрока в игре')).toBeChecked();
  });

  it('saves the parsed windows and the warn flag with PUT', async () => {
    const calls = stubApi(['user:manage_roles']);
    render(<RoleExpirySettingsPage />);
    const user = userEvent.setup();
    const field = await screen.findByDisplayValue('7, 3, 1');
    await user.clear(field);
    await user.type(field, '14, 2');
    await user.click(screen.getByLabelText('Предупреждать игрока в игре'));
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Настройки напоминаний сохранены.')).toBeInTheDocument();
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      windows_days: [14, 2],
      warn_in_game: false,
    });
  });

  it('refuses invalid windows without calling the API', async () => {
    const calls = stubApi(['user:manage_roles']);
    render(<RoleExpirySettingsPage />);
    const user = userEvent.setup();
    const field = await screen.findByDisplayValue('7, 3, 1');
    await user.clear(field);
    await user.type(field, '0, 120');
    await user.click(screen.getByRole('button', { name: 'Сохранить' }));

    expect(await screen.findByText('Исправьте выделенное поле.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  it('is read-only without user:manage_roles', async () => {
    stubApi([]);
    render(<RoleExpirySettingsPage />);
    expect(await screen.findByText('Только просмотр')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByDisplayValue('7, 3, 1')).toBeDisabled());
    expect(screen.queryByRole('button', { name: 'Сохранить' })).toBeNull();
  });
});
