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
vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn().mockResolvedValue([]),
  apiFetchWithMeta: vi.fn(),
}));

import { formatAbsolute } from '@/components/ui';
import { apiFetch, apiFetchWithMeta } from '@/lib/api';
import VipsPage from './page';

function assignmentsAnswer(rows: unknown[], total?: number) {
  const headers = new Headers();
  if (total !== undefined) headers.set('x-total-count', String(total));
  return { data: rows, headers };
}

function roleAssignmentRow(index: number, lastSeenAt = '2026-07-01T23:30:00.000Z') {
  return {
    id: `a${index}`,
    steam_id64: null,
    eos_id: `eos-${index}`,
    canonical_name: `Player ${index}`,
    role: { id: 'r1', name: 'VIP', color: 'gray' },
    role_expires_at: null,
    role_comment: null,
    last_seen_at: lastSeenAt,
  };
}

beforeEach(() => {
  vi.mocked(apiFetch).mockReset().mockResolvedValue([]);
  vi.mocked(apiFetchWithMeta).mockReset().mockResolvedValue(assignmentsAnswer([], 0));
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
    vi.mocked(apiFetchWithMeta).mockRejectedValue(new Error('API 500'));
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

    expect(vi.mocked(apiFetchWithMeta)).toHaveBeenCalledWith(
      '/api/v1/role-assignments?role_id=role-a',
      expect.anything(),
    );
  });

  it('shows "Был(а)" in the viewer\'s local time with the UTC instant in a tooltip', async () => {
    vi.mocked(apiFetchWithMeta).mockResolvedValue(assignmentsAnswer([roleAssignmentRow(1)], 1));
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    // A vitest worker cannot move its time zone, so the local text is the
    // environment's own formatting of the same instant.
    const time = screen.getByText(formatAbsolute('2026-07-01T23:30:00.000Z', 'ru-RU') as string);
    expect(time.tagName).toBe('TIME');
    expect(time).toHaveAttribute('title', '01.07.2026, 23:30:00 UTC');
    expect(screen.getByText('Был(а)')).toBeInTheDocument();
  });

  // Regression: the «Истекают скоро» filter used the API's fixed 7-day window
  // while the badge used the configured reminder windows.
  it('asks for the widest configured reminder window when filtering expiring roles', async () => {
    vi.mocked(apiFetch).mockImplementation(async (path: string) => {
      if (path === '/api/v1/settings/role-expiry') return { windows_days: [14, 3, 1] };
      return [];
    });
    await VipsPage({ searchParams: Promise.resolve({ expiring_soon: 'true' }) });

    expect(vi.mocked(apiFetchWithMeta)).toHaveBeenCalledWith(
      '/api/v1/role-assignments?expiring_soon=true&within_days=14',
      expect.anything(),
    );
  });

  it('falls back to the default reminder windows when the role-expiry settings are unavailable', async () => {
    vi.mocked(apiFetch).mockImplementation(async (path: string) => {
      if (path === '/api/v1/settings/role-expiry') throw new Error('API 500');
      return [];
    });
    await VipsPage({ searchParams: Promise.resolve({ expiring_soon: 'true' }) });

    expect(vi.mocked(apiFetchWithMeta)).toHaveBeenCalledWith(
      '/api/v1/role-assignments?expiring_soon=true&within_days=7',
      expect.anything(),
    );
  });

  it('shows the real total and a truncation notice when the registry is longer than the page', async () => {
    vi.mocked(apiFetchWithMeta).mockResolvedValue(
      assignmentsAnswer(
        Array.from({ length: 1000 }, (_, index) => roleAssignmentRow(index)),
        1500,
      ),
    );
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText('Показаны первые 1000 из 1500 игроков.')).toBeInTheDocument();
    expect(screen.getByText('Игроков: 1500')).toBeInTheDocument();
  }, 30_000);

  it('shows no truncation notice for a registry that exactly fills a page', async () => {
    vi.mocked(apiFetchWithMeta).mockResolvedValue(
      assignmentsAnswer(
        Array.from({ length: 1000 }, (_, index) => roleAssignmentRow(index)),
        1000,
      ),
    );
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.queryByText(/Показаны первые/)).not.toBeInTheDocument();
    expect(screen.getByText('Игроков: 1000')).toBeInTheDocument();
  }, 30_000);

  it('falls back to the row count when the total header is missing', async () => {
    vi.mocked(apiFetchWithMeta).mockResolvedValue(
      assignmentsAnswer([roleAssignmentRow(1), roleAssignmentRow(2)]),
    );
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText('Игроков: 2')).toBeInTheDocument();
    expect(screen.queryByText(/Показаны первые/)).not.toBeInTheDocument();
  });

  it('shows no truncation warning for a short registry', async () => {
    render(await VipsPage({ searchParams: Promise.resolve({}) }));

    expect(screen.queryByText(/Показаны первые/)).not.toBeInTheDocument();
  });
});
