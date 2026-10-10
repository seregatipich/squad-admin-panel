// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { PALETTE_OPEN_EVENT } from '@/lib/commandPalette';
import { NAV_GROUPS } from '@/lib/nav';

const mockUsePathname = vi.fn(() => '/dashboard');
vi.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
type LiveHandler = (event: { type: string; ts: string; data: Record<string, unknown> }) => void;
const liveHandlers = new Map<string, LiveHandler>();
vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: vi.fn((type: string, handler: LiveHandler) => {
    liveHandlers.set(type, handler);
  }),
}));

function emit(type: string) {
  act(() => {
    liveHandlers.get(type)?.({ type, ts: new Date().toISOString(), data: {} });
  });
}

// The bar fetches a pending-reports count on mount; each test decides the total.
// jsdom не реализует ResizeObserver, а раскладка панели опирается на него.
// Вёрстки в jsdom тоже нет — все ширины равны нулю, поэтому в тестах панель
// всегда считает, что помещается целиком. Само решение о переполнении
// проверяется отдельно, на чистой функции: `lib/nav-overflow.test.ts`.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const fetchMock = vi.fn(() =>
  Promise.resolve(new Response(JSON.stringify({ total: 0 }), { status: 200 })),
);
vi.stubGlobal('fetch', fetchMock);

import { TopNav } from './TopNav';

const ALL_PERMISSIONS = [
  'server:view',
  'server:install',
  'user:view',
  'balancer:view',
  'mod:unban',
  'role:view',
  'role:edit',
  'host:view',
  'host:manage',
  'player:view_ips',
  'whitelist:view',
  'integration:manage',
];

function renderNav(props: Partial<Parameters<typeof TopNav>[0]> = {}) {
  return render(
    <LocaleProvider>
      <TopNav permissions={ALL_PERMISSIONS} displayName="Alice" groups={NAV_GROUPS} {...props} />
    </LocaleProvider>,
  );
}

afterEach(() => {
  cleanup();
  mockUsePathname.mockReturnValue('/dashboard');
  fetchMock.mockClear();
  liveHandlers.clear();
});

describe('TopNav', () => {
  it('renders the dashboard as a direct bar link and every other entry as a menu button', () => {
    renderNav();
    expect(screen.getByRole('link', { name: 'Дашборд' })).toHaveAttribute('href', '/dashboard');
    for (const label of ['Серверы', 'Игроки', 'Инструменты', 'Сообщество', 'Аудит', 'Настройки']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${label}`) })).toBeInTheDocument();
    }
  });

  it('keeps a dropdown closed until its trigger is clicked, and closes it again', () => {
    renderNav();
    const trigger = screen.getByRole('button', { name: /^Игроки/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menuitem', { name: /Все игроки/ })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: /Все игроки/ })).toHaveAttribute(
      'href',
      '/all-players',
    );

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menuitem', { name: /Все игроки/ })).not.toBeInTheDocument();
  });

  it('closes an open menu on Escape and on a click outside the bar', () => {
    renderNav();
    const trigger = screen.getByRole('button', { name: /^Игроки/ });

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('renders «Настройки» as a mega-menu with a column header per section', () => {
    renderNav();
    fireEvent.click(screen.getByRole('button', { name: /^Настройки/ }));
    for (const column of ['Панель', 'Модерация', 'Игра', 'Автоматика']) {
      expect(screen.getByText(column)).toBeInTheDocument();
    }
    expect(screen.getByRole('menuitem', { name: /Группы/ })).toHaveAttribute(
      'href',
      '/settings/groups',
    );
  });

  it('hides items the user has no permission for, and the whole entry when nothing is left', () => {
    renderNav({ permissions: [] });
    // Every «Аудит» item but the audit log itself is gated; the entry survives.
    fireEvent.click(screen.getByRole('button', { name: /^Аудит/ }));
    expect(screen.getByRole('menuitem', { name: /Журнал действий/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Логи/ })).not.toBeInTheDocument();

    // Every «Серверы» item is gated on server permissions — the entry goes.
    expect(screen.queryByRole('button', { name: /^Серверы/ })).not.toBeInTheDocument();
  });

  it('hides the bonus leaderboard while the economy module is off (ECON-5, #165)', () => {
    renderNav({ economyEnabled: false });
    fireEvent.click(screen.getByRole('button', { name: /^Инструменты/ }));
    expect(screen.queryByRole('menuitem', { name: /Бонусы/ })).not.toBeInTheDocument();

    cleanup();
    renderNav({ economyEnabled: true });
    fireEvent.click(screen.getByRole('button', { name: /^Инструменты/ }));
    expect(screen.getByRole('menuitem', { name: /Бонусы/ })).toHaveAttribute(
      'href',
      '/leaderboards/bonuses',
    );
  });

  it('marks the owning entry active for a nested page', () => {
    mockUsePathname.mockReturnValue('/settings/integrations/discord');
    renderNav();
    // `classList` rather than a substring match: every trigger carries
    // `hover:bg-raised/60`, which contains the active class as a substring.
    expect(screen.getByRole('button', { name: /^Настройки/ }).classList).toContain('bg-raised');
    expect(screen.getByRole('button', { name: /^Игроки/ }).classList).not.toContain('bg-raised');
  });

  it('marks the dashboard link as the current page via aria-current', () => {
    renderNav();
    expect(screen.getByRole('link', { name: 'Дашборд' })).toHaveAttribute('aria-current', 'page');
  });

  it('badges the pending-reports queue on the closed «Инструменты» trigger and on «Жалобы»', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ total: 4 }), { status: 200 }));
    renderNav();

    const trigger = await screen.findByRole('button', { name: /^Инструменты/ });
    await waitFor(() => expect(trigger).toHaveTextContent('4'));

    fireEvent.click(trigger);
    // Open, the count moves onto the item it actually describes.
    expect(screen.getByRole('menuitem', { name: /Жалобы/ })).toHaveTextContent('4');
    expect(trigger).not.toHaveTextContent('4');
  });

  it('caps the pending-reports badge at 99+', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ total: 250 }), { status: 200 }));
    renderNav();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Инструменты/ })).toHaveTextContent('99+'),
    );
  });

  it('asks the command palette to open when the search field is clicked', () => {
    const onOpen = vi.fn();
    window.addEventListener(PALETTE_OPEN_EVENT, onOpen);
    renderNav();
    fireEvent.click(screen.getByRole('button', { name: /Поиск по панели/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    window.removeEventListener(PALETTE_OPEN_EVENT, onOpen);
  });

  it('puts the profile, tokens and logout behind the user menu', () => {
    renderNav({ displayName: 'seregatipich' });
    const trigger = screen.getByRole('button', { name: 'Меню пользователя' });
    expect(trigger).toHaveTextContent('seregatipich');
    expect(screen.queryByRole('menuitem', { name: 'Профиль' })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByRole('menuitem', { name: 'Профиль' })).toHaveAttribute(
      'href',
      '/settings/account',
    );
    expect(screen.getByRole('menuitem', { name: 'API-токены' })).toHaveAttribute(
      'href',
      '/settings/tokens',
    );
    expect(screen.getByRole('menuitem', { name: 'Выйти' })).toBeInTheDocument();
  });

  it('walks an open menu with the keyboard and returns focus on Escape', () => {
    renderNav();
    const trigger = screen.getByRole('button', { name: /^Игроки/ });

    // Стрелка вниз и открывает меню, и ставит фокус на первый пункт: до этого
    // выпадающие списки панели вообще не отвечали на клавиатуру.
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const items = screen.getAllByRole('menuitem');
    expect(items[0]).toHaveFocus();

    fireEvent.keyDown(items[0]!, { key: 'ArrowDown' });
    expect(items[1]).toHaveFocus();

    fireEvent.keyDown(items[1]!, { key: 'Home' });
    expect(items[0]).toHaveFocus();

    fireEvent.keyDown(items[0]!, { key: 'Escape' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('exposes each dropdown as a menu rather than a list of links', () => {
    renderNav();
    const trigger = screen.getByRole('button', { name: /^Игроки/ });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');

    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('switches the open menu when the pointer crosses to another trigger', () => {
    renderNav();
    fireEvent.click(screen.getByRole('button', { name: /^Игроки/ }));
    expect(screen.getByRole('menuitem', { name: /Все игроки/ })).toBeInTheDocument();

    // С открытой панелью бар ведёт себя как строка меню: наведение на соседа
    // переключает его без клика. С закрытой — ничего не открывается.
    const tools = screen.getByRole('button', { name: /^Инструменты/ });
    fireEvent.mouseEnter(tools.closest('li') as HTMLElement);
    expect(tools).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: /Жалобы/ })).toBeInTheDocument();
  });

  it('does not open a menu when the pointer crosses a closed bar', () => {
    renderNav();
    const tools = screen.getByRole('button', { name: /^Инструменты/ });
    fireEvent.mouseEnter(tools.closest('li') as HTMLElement);
    expect(tools).toHaveAttribute('aria-expanded', 'false');
  });

  it('underlines the active section trigger in the section tone', () => {
    mockUsePathname.mockReturnValue('/clans');
    renderNav();
    expect(screen.getByRole('button', { name: /^Сообщество/ }).classList).toContain(
      'shadow-[inset_0_-2px_0_#fe7cd8]',
    );
    expect(screen.getByRole('button', { name: /^Игроки/ }).className).not.toContain('inset_0_-2px');
  });

  it('stripes an open dropdown with the accent of its section', () => {
    renderNav();
    fireEvent.click(screen.getByRole('button', { name: /^Сообщество/ }));
    const strip = screen.getByRole('menu').querySelector('[aria-hidden="true"]');
    expect(strip?.getAttribute('style')).toContain('#fe7cd8');
  });

  it('lays the three-section «Инструменты» menu out in three columns', () => {
    renderNav();
    fireEvent.click(screen.getByRole('button', { name: /^Инструменты/ }));
    expect(screen.getByRole('menu').className).toContain('grid-cols-3');
  });

  it('no longer renders a locale switcher in the bar', () => {
    renderNav();
    expect(screen.queryByRole('group', { name: 'Язык' })).not.toBeInTheDocument();
  });

  it('keeps the overflow trigger out of the way while every entry fits', () => {
    renderNav();
    // Кнопка остаётся в разметке — измерение опирается на её ширину, — но при
    // полной панели она не должна попадаться ни глазу, ни скринридеру.
    const more = screen.queryByRole('button', { name: /^Ещё/ });
    if (more) expect(more.closest('li')).toHaveClass('invisible');
  });

  it('never puts the bar into a horizontal scroller', () => {
    const { container } = renderNav();
    const row = container.querySelector('nav ul');
    // Уехавший за край пункт недостижим, а единственным намёком на него была
    // полоска прокрутки — этого в панели больше нет.
    expect(row?.className).not.toContain('overflow-x-auto');
    expect(row?.className).not.toContain('overflow-auto');
  });

  // #796: bulk-resolve emits one report.updated per report; each used to fire
  // its own count request, and whichever answered last won.
  it('coalesces a burst of report events into one count request', async () => {
    renderNav();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    for (let i = 0; i < 10; i += 1) emit('report.updated');
    emit('report.created');

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the newest pending count when an older response arrives last', async () => {
    renderNav();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const pending: Array<(total: number) => void> = [];
    const deferred = () =>
      new Promise<Response>((resolve) => {
        pending.push((total) => resolve(new Response(JSON.stringify({ total }), { status: 200 })));
      });
    fetchMock.mockImplementationOnce(deferred).mockImplementationOnce(deferred);
    emit('report.created');
    await waitFor(() => expect(pending).toHaveLength(1), { timeout: 2000 });
    emit('report.updated');
    await waitFor(() => expect(pending).toHaveLength(2), { timeout: 2000 });

    await act(async () => {
      pending[1]?.(3);
      await new Promise((resolve) => setTimeout(resolve, 20));
      pending[0]?.(7);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const trigger = screen.getByRole('button', { name: /^Инструменты/ });
    expect(trigger).toHaveTextContent('3');
    expect(trigger).not.toHaveTextContent('7');
  });
});
