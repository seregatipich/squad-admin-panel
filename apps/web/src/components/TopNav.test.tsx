// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
// jsdom не реализует ResizeObserver и раскладку: ширины нулевые, и панель считает, что помещается
// целиком. Переполнение проверяется на чистой функции (`lib/nav-overflow.test.ts`).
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
  'mod:unban',
  'role:view',
  'role:edit',
  'host:view',
  'host:manage',
  'player:view_ips',
  'whitelist:view',
  'integration:manage',
];

/**
 * Fakes only the timers, so the bar's 400 ms count-refresh debounce is driven by
 * hand while the mocked fetches and React keep running on real microtasks.
 */
function fakeTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}

function advance(ms: number) {
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function renderNav(props: Partial<Parameters<typeof TopNav>[0]> = {}) {
  return render(
    <TopNav permissions={ALL_PERMISSIONS} displayName="Alice" groups={NAV_GROUPS} {...props} />,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

  it('switches to the neighbouring section on pointer enter only while a menu is open', () => {
    renderNav();
    const players = screen.getByRole('button', { name: /^Игроки/ });
    const tools = screen.getByRole('button', { name: /^Инструменты/ });

    // Nothing is open: pointing at a section opens nothing.
    fireEvent.mouseEnter(tools.closest('li') as HTMLElement);
    expect(tools).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(players);
    fireEvent.mouseEnter(tools.closest('li') as HTMLElement);
    expect(tools).toHaveAttribute('aria-expanded', 'true');
    expect(players).toHaveAttribute('aria-expanded', 'false');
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
    const trigger = screen.getByRole('button', { name: 'Меню пользователя: seregatipich' });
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

    // Стрелка вниз открывает меню и ставит фокус на первый пункт.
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
    // Уехавший за край пункт недостижим; полосы прокрутки быть не должно.
    expect(row?.className).not.toContain('overflow-x-auto');
    expect(row?.className).not.toContain('overflow-auto');
  });

  // Bulk-resolve emits one report.updated per report; they must cost a single count request.
  it('coalesces a burst of report events into one count request', async () => {
    renderNav();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fakeTimers();

    for (let i = 0; i < 10; i += 1) emit('report.updated');
    emit('report.created');

    await advance(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(700);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the newest pending count when an older response arrives last', async () => {
    renderNav();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fakeTimers();

    const pending: Array<(total: number) => void> = [];
    const deferred = () =>
      new Promise<Response>((resolve) => {
        pending.push((total) => resolve(new Response(JSON.stringify({ total }), { status: 200 })));
      });
    fetchMock.mockImplementationOnce(deferred).mockImplementationOnce(deferred);
    emit('report.created');
    await advance(1000);
    expect(pending).toHaveLength(1);
    emit('report.updated');
    await advance(1000);
    expect(pending).toHaveLength(2);

    await act(async () => {
      pending[1]?.(3);
      await vi.advanceTimersByTimeAsync(20);
      pending[0]?.(7);
      await vi.advanceTimersByTimeAsync(20);
    });

    const trigger = screen.getByRole('button', { name: /^Инструменты/ });
    expect(trigger).toHaveTextContent('3');
    expect(trigger).not.toHaveTextContent('7');
  });

  it('keeps the last pending count when a refresh fails instead of showing an empty queue', async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ total: 4 }), { status: 200 })),
    );
    renderNav();
    const trigger = await screen.findByRole('button', { name: /^Инструменты/ });
    await waitFor(() => expect(trigger).toHaveTextContent('4'));
    fakeTimers();

    fetchMock.mockImplementationOnce(() => Promise.resolve(new Response('nope', { status: 500 })));
    emit('report.created');
    await advance(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(50);

    expect(screen.getByRole('button', { name: /^Инструменты/ })).toHaveTextContent('4');
  });
});
