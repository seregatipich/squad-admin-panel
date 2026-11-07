// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { navSectionIcon } from '@/components/ui/nav-icons';
import { NAV_GROUPS } from '@/lib/nav';

const mockUsePathname = vi.fn(() => '/dashboard');
const mockUseSearchParams = vi.fn(() => new URLSearchParams());
vi.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
  useSearchParams: () => mockUseSearchParams(),
}));
const mockUseIsMobile = vi.fn(() => false);
vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => mockUseIsMobile(),
}));
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn(() => Promise.resolve({ total: 0 })),
  apiResult: vi.fn(),
}));

import { apiFetch } from '@/lib/api';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { DashboardShell } from './DashboardShell';

afterEach(() => {
  cleanup();
  mockUsePathname.mockReturnValue('/dashboard');
  mockUseSearchParams.mockReturnValue(new URLSearchParams());
  mockUseIsMobile.mockReturnValue(false);
});

function renderShell(permissions: string[]) {
  return render(
    <DashboardShell permissions={permissions} displayName="Alice" groups={NAV_GROUPS}>
      <p>страница</p>
    </DashboardShell>,
  );
}

/** The open page is also a link in the header breadcrumb, so the sidebar one is the one with an href. */
function sidebarLink(name: string) {
  const link = screen
    .getAllByRole('link', { name })
    .find((element) => element.hasAttribute('href'));
  if (!link) throw new Error(`нет ссылки «${name}» в боковой панели`);
  return link;
}

describe('DashboardShell', () => {
  it('shows the pages a session may open and hides the rest', () => {
    renderShell(['server:view']);

    expect(sidebarLink('Панель')).toHaveAttribute('href', '/dashboard');
    expect(screen.getByRole('link', { name: 'Все серверы' })).toHaveAttribute('href', '/servers');
    expect(screen.queryByRole('link', { name: 'Создать сервер' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Логи' })).not.toBeInTheDocument();
  });

  it('marks the current page and not a shorter sibling', () => {
    mockUsePathname.mockReturnValue('/servers/new');
    renderShell(['server:view', 'server:install']);

    expect(sidebarLink('Создать сервер')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Все серверы' })).not.toHaveAttribute('aria-current');
  });

  it('does not ask for the removed reports queue', () => {
    renderShell([]);

    const urls = vi.mocked(apiFetch).mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes('/api/v1/reports'))).toBe(false);
    const types = vi.mocked(useLiveSubscription).mock.calls.map((call) => call[0]);
    expect(types).not.toContain('report.created');
    expect(types).not.toContain('report.updated');
    expect(screen.queryByText(/Жалоб в очереди/)).not.toBeInTheDocument();
  });

  it('keeps the operator menu on the signed-in name in the header', () => {
    renderShell([]);

    const header = document.querySelector('header.sticky');
    expect(
      within(header as HTMLElement).getByRole('button', { name: 'Меню пользователя: Alice' }),
    ).toBeInTheDocument();
    expect(document.querySelector('[data-slot="sidebar-footer"]')).toBeNull();
  });

  it('switches the document between the night console and the day palette', () => {
    document.documentElement.classList.add('dark');
    renderShell([]);

    fireEvent.click(screen.getByRole('button', { name: 'Светлая тема' }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.cookie).toContain('squad-theme=light');
    expect(screen.getByRole('button', { name: 'Тёмная тема' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Тёмная тема' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.cookie).toContain('squad-theme=dark');
  });

  it('gives every nested section an icon, so the collapsed rail is not clipped text', () => {
    const sections = NAV_GROUPS.flatMap((group) => group.items.filter((item) => item.children));
    expect(sections.map((section) => section.label)).toEqual([
      'Статистика',
      'Разбор',
      'Панель',
      'Модерация',
      'Игра',
      'Автоматика',
    ]);
    for (const section of sections) {
      expect(navSectionIcon(section.label), section.label).not.toBeNull();
    }
  });

  it('opens a nested section as a menu of its pages when the sidebar is collapsed', async () => {
    renderShell([]);

    const expanded = screen.getByRole('button', { name: 'Статистика' });
    expect(expanded).toHaveTextContent('Статистика');
    expect(expanded.querySelector('.sr-only')).toBeNull();

    const toggles = screen.getAllByRole('button', { name: 'Боковая панель' });
    const collapse = toggles.at(-1);
    if (!collapse) throw new Error('нет кнопки боковой панели');
    fireEvent.click(collapse);

    const collapsed = screen.getByRole('button', { name: 'Статистика' });
    expect(collapsed.querySelector('svg')).toBeTruthy();
    expect(collapsed.querySelector('span')).toHaveClass('sr-only');
    expect(document.querySelector('[data-slot="sidebar"]')).toHaveAttribute(
      'data-collapsible',
      'icon',
    );

    fireEvent.click(collapsed);
    expect(screen.getByRole('menuitem', { name: 'Лидерборды' })).toHaveAttribute(
      'href',
      '/leaderboards',
    );
    expect(screen.getByRole('menuitem', { name: 'Статистика' })).toHaveAttribute(
      'href',
      '/statistics',
    );
  });

  it('names the open page in the header breadcrumb', () => {
    mockUsePathname.mockReturnValue('/settings/integrations/discord');
    renderShell(['integration:manage']);

    const trail = screen.getByRole('navigation', { name: 'Вы здесь' });
    expect(within(trail).getByRole('link', { name: 'Настройки' })).toHaveAttribute(
      'href',
      '/settings',
    );
    expect(within(trail).getByText('Автоматика')).toBeInTheDocument();
    expect(within(trail).getByText('Discord')).toHaveAttribute('aria-current', 'page');
  });

  it('puts the server section after the servers crumb', () => {
    mockUsePathname.mockReturnValue('/servers/abc/monitoring');
    renderShell(['server:view']);

    const trail = screen.getByRole('navigation', { name: 'Вы здесь' });
    expect(within(trail).getByRole('link', { name: 'Серверы' })).toHaveAttribute(
      'href',
      '/servers',
    );
    expect(within(trail).getByText('Мониторинг')).toHaveAttribute('aria-current', 'page');
  });

  it('names a chosen statistics server between Серверы and Статистика', () => {
    mockUsePathname.mockReturnValue('/statistics');
    mockUseSearchParams.mockReturnValue(new URLSearchParams('server=abc'));
    renderShell(['server:view', 'events:view']);

    const trail = screen.getByRole('navigation', { name: 'Вы здесь' });
    expect(within(trail).getByRole('link', { name: 'Серверы' })).toHaveAttribute(
      'href',
      '/servers',
    );
    expect(within(trail).getByText('Статистика')).toHaveAttribute('aria-current', 'page');
    expect(within(trail).queryByText('Инструменты')).not.toBeInTheDocument();
  });

  it('spans the header across the viewport and keeps the wordmark above the sidebar', () => {
    renderShell([]);

    const header = document.querySelector('header.sticky');
    expect(header).toHaveClass('w-full');
    expect(header).toHaveClass('h-(--sidebar-top)');
    expect(header?.className).not.toContain('max-w-[1600px]');
    expect(header?.className).not.toContain('sm:px-6');
    expect(header?.closest('[data-slot="sidebar-inset"]')).toBeNull();

    const brand = header?.querySelector('[data-slot="shell-brand"]');
    expect(brand).toHaveClass('md:w-(--sidebar-width)');
    expect(brand).toHaveClass('border-r');
    expect(header?.querySelector('[data-slot="shell-trail"]')).toHaveClass('sm:pl-6');

    const wordmark = within(header as HTMLElement).getByRole('link', { name: 'Squad' });
    expect(wordmark).toHaveTextContent('Squad');
    expect(wordmark).toHaveClass('shrink-0');
    expect(document.querySelector('[data-slot="sidebar-header"]')).toBeNull();

    const wrapper = document.querySelector('[data-slot="sidebar-wrapper"]');
    expect(wrapper).toHaveStyle({ '--sidebar-top': '3rem' });
    expect(document.querySelector('[data-slot="sidebar-container"]')?.className ?? '').toContain(
      'top-(--sidebar-top)',
    );

    expect(screen.queryByRole('button', { name: 'Открыть меню' })).not.toBeInTheDocument();

    const search = screen.getByRole('button', { name: 'Поиск по панели' });
    expect(search).toHaveClass('size-8');
    expect(search).toHaveClass('lg:w-60');
    expect(search).not.toHaveClass('w-60');
    expect(search).toHaveClass('font-normal');

    const toggles = screen.getAllByRole('button', { name: 'Боковая панель' });
    const collapse = toggles.at(-1);
    if (!collapse) throw new Error('нет кнопки боковой панели');
    fireEvent.click(collapse);
    expect(document.querySelector('[data-slot="sidebar"]')).toHaveAttribute(
      'data-collapsible',
      'icon',
    );
    expect(within(header as HTMLElement).getByRole('link', { name: 'Squad' })).toHaveTextContent(
      'Squad',
    );
    expect(wordmark.querySelector('.sr-only')).toBeNull();
    expect(header?.querySelector('[data-slot="shell-brand"]')).toHaveClass('w-auto');
    expect(header?.querySelector('[data-slot="shell-brand"]')).not.toHaveClass(
      'md:w-(--sidebar-width)',
    );
  });

  it('keeps a narrow header to the menu, the mark, the open page and icon actions', () => {
    mockUseIsMobile.mockReturnValue(true);
    mockUsePathname.mockReturnValue('/settings/integrations/discord');
    renderShell(['integration:manage']);

    const header = document.querySelector('header.sticky') as HTMLElement;
    const brand = header.querySelector('[data-slot="shell-brand"]') as HTMLElement;
    const menu = within(header).getByRole('button', { name: 'Открыть меню' });
    expect(menu).toHaveClass('rounded-ctl');
    expect(menu).toHaveClass('h-7');
    expect(brand.firstElementChild).toBe(menu);

    const wordmark = within(brand).getByRole('link', { name: 'Squad' });
    expect(wordmark.querySelector('[data-slot="shell-word"]')).toHaveClass('hidden', 'sm:inline');
    expect(brand).toHaveClass('border-r');

    const trail = within(header).getByRole('navigation', { name: 'Вы здесь' });
    expect(within(trail).getByText('Discord')).toHaveAttribute('aria-current', 'page');
    expect(within(trail).queryByRole('link', { name: 'Настройки' })).not.toBeInTheDocument();
    expect(within(trail).queryByText('Автоматика')).not.toBeInTheDocument();

    expect(within(header).getByRole('button', { name: 'Поиск по панели' })).toHaveClass('size-8');
    expect(header.querySelector('[data-slot="shell-account-name"]')).toHaveClass(
      'hidden',
      'lg:inline',
    );
  });

  it('closes the mobile sidebar when a page is chosen and when the route changes', () => {
    mockUseIsMobile.mockReturnValue(true);
    const view = renderShell(['server:view']);

    fireEvent.click(screen.getByRole('button', { name: 'Открыть меню' }));
    const sheet = () => document.querySelector('[data-slot="sidebar"][data-mobile="true"]');
    expect(sheet()).toHaveAttribute('data-open');

    fireEvent.click(screen.getByRole('button', { name: 'Статистика' }));
    expect(sheet()).toHaveAttribute('data-open');
    expect(screen.getByRole('link', { name: 'Лидерборды' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Все серверы' }));
    expect(sheet()).not.toHaveAttribute('data-open');

    fireEvent.click(screen.getByRole('button', { name: 'Открыть меню' }));
    expect(sheet()).toHaveAttribute('data-open');
    mockUsePathname.mockReturnValue('/servers');
    view.rerender(
      <DashboardShell permissions={['server:view']} displayName="Alice" groups={NAV_GROUPS}>
        <p>страница</p>
      </DashboardShell>,
    );
    expect(sheet()).not.toHaveAttribute('data-open');
  });

  it('keeps the server switcher in the narrow trail and drops the parent crumb', () => {
    mockUseIsMobile.mockReturnValue(true);
    mockUsePathname.mockReturnValue('/servers/abc/monitoring');
    renderShell(['server:view']);

    const trail = screen.getByRole('navigation', { name: 'Вы здесь' });
    expect(within(trail).queryByRole('link', { name: 'Серверы' })).not.toBeInTheDocument();
    expect(within(trail).getByText('Мониторинг')).toHaveAttribute('aria-current', 'page');
  });

  it('shortens the trail below 1024px while the sidebar stays on the page', () => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      ({
        matches: query.includes('max-width: 1023px'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
      }) as unknown as MediaQueryList;
    mockUsePathname.mockReturnValue('/settings/integrations/discord');
    try {
      renderShell(['integration:manage']);
      const trail = screen.getByRole('navigation', { name: 'Вы здесь' });
      expect(within(trail).getByText('Discord')).toHaveAttribute('aria-current', 'page');
      expect(within(trail).queryByRole('link', { name: 'Настройки' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Открыть меню' })).not.toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });
});
