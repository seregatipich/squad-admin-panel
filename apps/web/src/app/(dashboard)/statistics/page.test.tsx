import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => ({ value: 'x' }), has: () => true }),
}));

const redirect = vi.fn();
vi.mock('next/navigation', () => ({
  redirect: (...args: unknown[]) => redirect(...args),
  useRouter: vi.fn(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() })),
  usePathname: vi.fn(() => '/statistics'),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

const requireSession = vi.fn();
vi.mock('@/lib/dal', () => ({
  requireSession: () => requireSession(),
  SESSION_COOKIE: '__Host-sid',
}));
vi.mock('./StatisticsBrowser', () => ({ StatisticsBrowser: () => null }));

import StatisticsPage from './page';

describe('StatisticsPage', () => {
  it('renders the charts for a holder of events:view', async () => {
    redirect.mockClear();
    requireSession.mockResolvedValue({ permissions: ['events:view'] });

    const element = await StatisticsPage();

    expect(element).toBeDefined();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('renders the match summary for a holder of server:view', async () => {
    redirect.mockClear();
    requireSession.mockResolvedValue({ permissions: ['server:view'] });

    const element = await StatisticsPage();

    expect(element).toBeDefined();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('redirects a session with neither permission to the dashboard', async () => {
    redirect.mockClear();
    requireSession.mockResolvedValue({ permissions: ['player:view'] });

    await StatisticsPage();

    expect(redirect).toHaveBeenCalledWith('/dashboard');
  });
});
