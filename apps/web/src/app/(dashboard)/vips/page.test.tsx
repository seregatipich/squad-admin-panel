// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => ({ value: 'x' }), has: () => true }),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/vips'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/lib/dal', () => ({
  requireSession: vi.fn().mockResolvedValue({
    steam_id64: '1',
    canonical_name: 'T',
    permissions: ['user:view'],
  }),
  SESSION_COOKIE: '__Host-sid',
}));
vi.mock('@/lib/api', () => ({ apiFetch: vi.fn().mockResolvedValue([]) }));

import { apiFetch } from '@/lib/api';
import VipsPage from './page';

beforeEach(() => {
  vi.mocked(apiFetch).mockReset().mockResolvedValue([]);
});
afterEach(cleanup);

describe('VipsPage', () => {
  it('is a valid React component', () => {
    expect(VipsPage).toBeDefined();
    expect(typeof VipsPage).toBe('function');
  });

  it('renders the roster table for a permitted user with no assignments', async () => {
    const element = await VipsPage({ searchParams: Promise.resolve({}) });
    expect(element).toBeDefined();
  });

  it('gives the page exactly one heading and an "nothing granted yet" empty state', async () => {
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'VIP-роли' })).toBeInTheDocument();
    const empty = screen.getByText('Ролей никому не выдано');
    expect(empty.closest('[data-variant]')).toHaveAttribute('data-variant', 'initial');
  });

  it('distinguishes an empty filter result and offers a reset link', async () => {
    render(await VipsPage({ searchParams: Promise.resolve({ expiring_soon: 'true' }) }));

    const empty = screen.getByText('Ничего не нашлось');
    expect(empty.closest('[data-variant]')).toHaveAttribute('data-variant', 'filtered');
    for (const reset of screen.getAllByRole('link', { name: 'Сбросить фильтр' })) {
      expect(reset).toHaveAttribute('href', '/vips');
    }
  });

  it('keeps the filter form usable without client JS', async () => {
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByLabelText('Роль')).toHaveAttribute('name', 'role_id');
    expect(screen.getByLabelText('Истекают скоро')).toHaveAttribute('name', 'expiring_soon');
    expect(screen.getByRole('button', { name: 'Применить' })).toHaveAttribute('type', 'submit');
  });

  it('shows an error banner, not the empty registry, when the assignments request fails', async () => {
    vi.mocked(apiFetch).mockImplementation(async (path: string) => {
      if (path.startsWith('/api/v1/role-assignments')) throw new Error('API 500');
      return [];
    });
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText('Не удалось загрузить реестр.')).toBeInTheDocument();
    expect(screen.queryByText('Ролей никому не выдано')).not.toBeInTheDocument();
  });

  it('uses the first value when a query key is repeated', async () => {
    render(
      await VipsPage({
        searchParams: Promise.resolve({ role_id: ['role-a', 'role-b'] }),
      }),
    );

    expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
      '/api/v1/role-assignments?role_id=role-a',
      expect.anything(),
    );
  });

  it('shows "Был(а)" in UTC regardless of the server time zone (#747)', async () => {
    const originalTz = process.env.TZ;
    process.env.TZ = 'Asia/Tokyo';
    try {
      vi.mocked(apiFetch).mockImplementation(async (path: string) => {
        if (!path.startsWith('/api/v1/role-assignments')) return [];
        return [
          {
            id: 'a1',
            steam_id64: '76561198000000001',
            eos_id: null,
            canonical_name: 'Player',
            role: { id: 'r1', name: 'VIP', color: 'gray' },
            role_expires_at: null,
            role_comment: null,
            last_seen_at: '2026-07-01T23:30:00.000Z',
          },
        ];
      });
      render(await VipsPage({ searchParams: Promise.resolve({}) }));

      expect(screen.getByText('01.07.2026, 23:30:00')).toBeInTheDocument();
      expect(screen.getByText('Был(а) (UTC)')).toBeInTheDocument();
    } finally {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    }
  });

  // Regression: the «Истекают скоро» filter used the API's fixed 7-day window
  // while the badge used the configured reminder windows.
  it('asks for the widest configured reminder window when filtering expiring roles', async () => {
    vi.mocked(apiFetch).mockImplementation(async (path: string) => {
      if (path === '/api/v1/settings/economy') return { vip_expiry_windows_days: [14, 3, 1] };
      return [];
    });
    await VipsPage({ searchParams: Promise.resolve({ expiring_soon: 'true' }) });

    expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
      '/api/v1/role-assignments?expiring_soon=true&within_days=14',
      expect.anything(),
    );
  });

  it('falls back to the default reminder windows when the economy settings are unavailable', async () => {
    vi.mocked(apiFetch).mockImplementation(async (path: string) => {
      if (path === '/api/v1/settings/economy') throw new Error('API 500');
      return [];
    });
    await VipsPage({ searchParams: Promise.resolve({ expiring_soon: 'true' }) });

    expect(vi.mocked(apiFetch)).toHaveBeenCalledWith(
      '/api/v1/role-assignments?expiring_soon=true&within_days=7',
      expect.anything(),
    );
  });

  it('warns that the registry was cut when a full page comes back', async () => {
    const row = (index: number) => ({
      id: `a${index}`,
      steam_id64: null,
      eos_id: `eos-${index}`,
      canonical_name: `Player ${index}`,
      role: { id: 'r1', name: 'VIP', color: 'gray' },
      role_expires_at: null,
      role_comment: null,
      last_seen_at: '2026-07-01T23:30:00.000Z',
    });
    vi.mocked(apiFetch).mockImplementation(async (path: string) => {
      if (!path.startsWith('/api/v1/role-assignments')) return [];
      return Array.from({ length: 1000 }, (_, index) => row(index));
    });
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText('Показаны первые 1000 игроков.')).toBeInTheDocument();
    expect(screen.getByText('Игроков: 1000+')).toBeInTheDocument();
  }, 30_000);

  it('shows no truncation warning for a short registry', async () => {
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.queryByText(/Показаны первые/)).not.toBeInTheDocument();
  });
});
