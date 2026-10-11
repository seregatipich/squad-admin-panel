// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { NAV_GROUPS } from '@/lib/nav';

const customizerEvaluated = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: () => undefined }));
vi.mock('@/components/ThemeCustomizer', () => {
  customizerEvaluated();
  return {
    ThemeCustomizer: () => <button type="button">Оформление панели (загружено)</button>,
  };
});
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
vi.stubGlobal(
  'fetch',
  vi.fn(() => Promise.resolve(new Response(JSON.stringify({ total: 0 }), { status: 200 }))),
);

import { TopNav } from './TopNav';

afterEach(cleanup);

describe('TopNav theme button', () => {
  it('shows an inert button first and swaps in the customizer once its chunk has loaded', async () => {
    render(
      <LocaleProvider>
        <TopNav permissions={['server:view']} displayName="Alice" groups={NAV_GROUPS} />
      </LocaleProvider>,
    );

    expect(customizerEvaluated).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Оформление панели' })).toBeDisabled();

    expect(
      await screen.findByRole('button', { name: 'Оформление панели (загружено)' }),
    ).toBeInTheDocument();
    await waitFor(() => expect(customizerEvaluated).toHaveBeenCalledTimes(1));
  });
});
