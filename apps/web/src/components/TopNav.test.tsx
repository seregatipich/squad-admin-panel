// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PALETTE_OPEN_EVENT } from '@/lib/commandPalette';
import { NAV_GROUPS } from '@/lib/nav';
import { setPathname } from '@/test-navigation';

import { TopNav } from './TopNav';
import styles from './TopNav.module.css';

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

function renderNav(props: Partial<Parameters<typeof TopNav>[0]> = {}) {
  return render(
    <TopNav permissions={ALL_PERMISSIONS} displayName="Alice" groups={NAV_GROUPS} {...props} />,
  );
}

// jsdom не реализует ResizeObserver и раскладку: ширины нулевые, и панель считает, что помещается
// целиком. Переполнение проверяется на чистой функции (`lib/nav-overflow.test.ts`). Заглушку снимаем
// после теста: файл идёт в общем воркере, и она не должна доживать до следующего файла.
beforeEach(() => {
  setPathname('/dashboard');
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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

  it('marks the owning entry active for a nested page', () => {
    setPathname('/settings/integrations/discord');
    renderNav();
    // The active section carries the mockup's green frame class; the others only the base one.
    expect(screen.getByRole('button', { name: /^Настройки/ }).classList).toContain(styles.nvOn);
    expect(screen.getByRole('button', { name: /^Игроки/ }).classList).not.toContain(styles.nvOn);
  });

  it('marks the dashboard link as the current page via aria-current', () => {
    renderNav();
    expect(screen.getByRole('link', { name: 'Дашборд' })).toHaveAttribute('aria-current', 'page');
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
});
