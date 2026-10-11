// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

const analyticsModuleEvaluated = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  usePathname: vi.fn(() => '/reports'),
  useRouter: vi.fn(() => ({ replace: vi.fn() })),
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: () => undefined }));
vi.mock('./ReportsAnalytics', () => {
  analyticsModuleEvaluated();
  return { ReportsAnalytics: () => <p>аналитика жалоб</p> };
});

import { ReportsBrowser } from './ReportsBrowser';

describe('ReportsBrowser analytics chunk', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('loads the analytics module (recharts) only once the analytics view is opened', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).startsWith('/api/v1/reports?')
          ? new Response(JSON.stringify({ items: [], total: 0 }))
          : new Response(JSON.stringify({})),
      ),
    );
    render(<ReportsBrowser />);
    expect(analyticsModuleEvaluated).not.toHaveBeenCalled();

    await userEvent.click(await screen.findByRole('tab', { name: 'Аналитика' }));

    expect(await screen.findByText('аналитика жалоб')).toBeInTheDocument();
    expect(analyticsModuleEvaluated).toHaveBeenCalledTimes(1);
  });
});
