// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => ({ value: 'x' }), has: () => true }),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: vi.fn(() => ({ push: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/logs'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/lib/dal', () => ({
  requireSession: vi.fn().mockResolvedValue({
    steam_id64: '1',
    canonical_name: 'T',
    permissions: ['servers.view'],
  }),
  forwardedCookieHeader: vi.fn().mockResolvedValue('__Host-sid=x'),
}));
vi.mock('@/lib/api', () => ({ apiFetch: vi.fn().mockResolvedValue([]) }));
vi.mock('@/components/LogList', () => ({ LogList: () => null }));

import { apiFetch } from '@/lib/api';
import LogsPage from './page';

afterEach(cleanup);

describe('LogsPage', () => {
  it('is a valid React component', () => {
    expect(LogsPage).toBeDefined();
    expect(typeof LogsPage).toBe('function');
  });

  it('tells the operator when the server list could not be loaded', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('HTTP 500'));
    render(await LogsPage());
    expect(screen.getByText('Не удалось загрузить список серверов')).toBeInTheDocument();
  });

  it('shows no notice when the server list loads', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce({ items: [] });
    render(await LogsPage());
    expect(screen.queryByText('Не удалось загрузить список серверов')).not.toBeInTheDocument();
  });
});
