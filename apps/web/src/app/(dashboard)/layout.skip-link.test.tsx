// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => ({ value: 'x' }), has: () => true }),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  usePathname: () => '/dashboard',
}));
vi.mock('@/lib/dal', () => ({ requireSession: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }));
vi.mock('@/components/ForcedLogout', () => ({ ForcedLogout: () => null }));
vi.mock('@/components/connection-banner', () => ({ ConnectionBanner: () => null }));
vi.mock('@/components/RoleExpiryToast', () => ({ RoleExpiryToast: () => null }));
vi.mock('@/components/SeedNotificationToast', () => ({ SeedNotificationToast: () => null }));
vi.mock('@/components/TopNav', () => ({
  TopNav: () => <a href="/dashboard">Дашборд</a>,
}));
vi.mock('@/components/ServerBar', () => ({ ServerBar: () => null }));
vi.mock('@/components/CommandPalette', () => ({ CommandPalette: () => null }));
vi.mock('@/components/PanelDock', () => ({ PanelDock: () => null }));

import { apiFetch } from '@/lib/api';
import { requireSession } from '@/lib/dal';
import DashboardLayout from './layout';

beforeEach(() => {
  vi.mocked(requireSession).mockResolvedValue({
    player_id: 'player-1',
    steam_id64: '76561198000000001',
    canonical_name: 'TestUser',
    avatar_url: null,
    permissions: ['servers.view'],
    squad_permissions: [],
  });
  vi.mocked(apiFetch).mockResolvedValue({ setup_completed: true });
});
afterEach(cleanup);

describe('DashboardLayout skip link (WCAG 2.4.1)', () => {
  it('makes «Перейти к содержимому» the first focusable element, ahead of the navigation', async () => {
    render(await DashboardLayout({ children: <p>страница</p> }));

    await userEvent.tab();
    expect(screen.getByRole('link', { name: 'Перейти к содержимому' })).toHaveFocus();
  });

  it('points the skip link at the focusable main region', async () => {
    render(await DashboardLayout({ children: <p>страница</p> }));

    const main = screen.getByRole('main');
    expect(screen.getByRole('link', { name: 'Перейти к содержимому' })).toHaveAttribute(
      'href',
      `#${main.id}`,
    );
    expect(main.id).toBe('main-content');
    expect(main).toHaveAttribute('tabindex', '-1');
  });
});
