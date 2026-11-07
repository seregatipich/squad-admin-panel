import { describe, expect, it } from 'vitest';
import { NAV_GROUPS } from './nav';
import { inServerContext, serverIdFromPath, shellTrail } from './shell-trail';

describe('shellTrail', () => {
  it('names a top-level page with no section', () => {
    expect(shellTrail('/dashboard', NAV_GROUPS)).toEqual({
      leading: [{ label: 'Панель' }],
      trailing: [],
      serverId: null,
    });
  });

  it('links the section root and marks the open page', () => {
    expect(shellTrail('/servers/new', NAV_GROUPS)).toEqual({
      leading: [{ label: 'Серверы', href: '/servers' }, { label: 'Создать сервер' }],
      trailing: [],
      serverId: null,
    });
  });

  it('does not repeat a column when it shares the page name', () => {
    expect(shellTrail('/statistics', NAV_GROUPS)).toEqual({
      leading: [{ label: 'Инструменты' }, { label: 'Статистика' }],
      trailing: [],
      serverId: null,
    });
  });

  it('names one statistics server the way a server section is named', () => {
    expect(shellTrail('/statistics', NAV_GROUPS, 'server=abc')).toEqual({
      leading: [{ label: 'Серверы', href: '/servers' }],
      trailing: [{ label: 'Статистика' }],
      serverId: 'abc',
    });
    expect(shellTrail('/statistics', NAV_GROUPS, '?server=abc').serverId).toBe('abc');
  });

  it('keeps a column that has no page of its own', () => {
    expect(shellTrail('/settings/integrations/discord', NAV_GROUPS)).toEqual({
      leading: [
        { label: 'Настройки', href: '/settings' },
        { label: 'Автоматика' },
        { label: 'Discord' },
      ],
      trailing: [],
      serverId: null,
    });
  });

  it('treats the settings index as the section itself', () => {
    expect(shellTrail('/settings', NAV_GROUPS)).toEqual({
      leading: [{ label: 'Настройки' }],
      trailing: [],
      serverId: null,
    });
  });

  it('splits a server page around the switcher and names the section', () => {
    expect(shellTrail('/servers/abc/monitoring', NAV_GROUPS)).toEqual({
      leading: [{ label: 'Серверы', href: '/servers' }],
      trailing: [{ label: 'Мониторинг' }],
      serverId: 'abc',
    });
    expect(shellTrail('/servers/abc', NAV_GROUPS).trailing).toEqual([{ label: 'Обзор' }]);
  });

  it('does not treat the create form or the archive as a server', () => {
    expect(serverIdFromPath('/servers/new')).toBeNull();
    expect(serverIdFromPath('/servers/archive')).toBeNull();
    expect(shellTrail('/servers/archive', NAV_GROUPS).serverId).toBeNull();
  });

  it('links back to the list when the path is deeper than the menu entry', () => {
    expect(shellTrail('/clans/7/roster', NAV_GROUPS).leading).toEqual([
      { label: 'Сообщество' },
      { label: 'Кланы', href: '/clans' },
    ]);
  });

  it('is empty when nothing in the tree owns the path', () => {
    expect(shellTrail('/nowhere', NAV_GROUPS)).toEqual({
      leading: [],
      trailing: [],
      serverId: null,
    });
  });
});

describe('inServerContext', () => {
  it('is true only on open server pages', () => {
    expect(inServerContext('/dashboard')).toBe(false);
    expect(inServerContext('/servers/abc/configs')).toBe(true);
    expect(inServerContext('/statistics')).toBe(false);
    expect(inServerContext('/statistics', 'server=abc')).toBe(true);
    expect(inServerContext('/chat')).toBe(false);
    expect(inServerContext('/servers')).toBe(false);
    expect(inServerContext('/settings/account')).toBe(false);
  });
});
