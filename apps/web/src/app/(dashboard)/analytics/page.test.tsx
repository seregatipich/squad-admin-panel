import { describe, expect, it, vi } from 'vitest';

const redirect = vi.fn();
vi.mock('next/navigation', () => ({
  redirect: (...args: unknown[]) => redirect(...args),
}));

import AnalyticsPage from './page';

describe('AnalyticsPage', () => {
  it('sends /analytics to /statistics and keeps the server and the period', async () => {
    redirect.mockClear();

    await AnalyticsPage({
      searchParams: Promise.resolve({ server: 's1', days: '30', extra: 'no' }),
    });

    expect(redirect).toHaveBeenCalledWith('/statistics?server=s1&days=30');
  });

  it('sends a bare /analytics to /statistics', async () => {
    redirect.mockClear();

    await AnalyticsPage({ searchParams: Promise.resolve({}) });

    expect(redirect).toHaveBeenCalledWith('/statistics');
  });
});
