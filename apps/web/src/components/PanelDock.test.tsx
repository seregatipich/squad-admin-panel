// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { NAV_GROUPS } from '@/lib/nav';
import { PanelDock } from './PanelDock';
import { TopNav } from './TopNav';

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/use-live-bus', () => ({ useLiveSubscription: vi.fn() }));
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

afterEach(cleanup);

describe('PanelDock', () => {
  // Two <nav> landmarks with the same name are indistinguishable in a screen
  // reader's landmark list.
  it('gives the dock a landmark name distinct from the top navigation', () => {
    render(
      <LocaleProvider>
        <TopNav permissions={[]} displayName="Alice" groups={NAV_GROUPS} />
        <PanelDock permissions={[]} />
      </LocaleProvider>,
    );

    expect(screen.getAllByRole('navigation', { name: 'Основная навигация' })).toHaveLength(1);
    expect(screen.getAllByRole('navigation', { name: 'Быстрые переходы' })).toHaveLength(1);
  });

  // Below the `lg` breakpoint the visible «Поиск по панели» text is display:none,
  // which would leave the icon-only button without a name.
  it('names the search button without relying on its responsive text', () => {
    render(
      <LocaleProvider>
        <TopNav permissions={[]} displayName="Alice" groups={NAV_GROUPS} />
      </LocaleProvider>,
    );

    expect(screen.getByRole('button', { name: 'Поиск по панели' })).toHaveAttribute(
      'aria-label',
      'Поиск по панели',
    );
  });
});
