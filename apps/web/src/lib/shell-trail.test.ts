import { describe, expect, it } from 'vitest';
import { NAV_ALL } from './nav';
import { inServerContext, serverIdFromPath, shellTrail } from './shell-trail';

describe('shellTrail', () => {
  it('names a top-level page with no section', () => {
    expect(shellTrail('/dashboard', NAV_ALL)).toEqual({
      leading: [{ label: 'Панель' }],
      trailing: [],
      serverId: null,
    });
  });

  it('links the section root and marks the open page', () => {
    expect(shellTrail('/servers/new', NAV_ALL)).toEqual({
      leading: [{ label: 'Серверы', href: '/servers' }, { label: 'Создать сервер' }],
      trailing: [],
      serverId: null,
    });
  });

  it('does not repeat a column when it shares the page name', () => {
    expect(shellTrail('/statistics', NAV_ALL)).toEqual({
      leading: [{ label: 'Аналитика' }, { label: 'Статистика' }],
      trailing: [],
      serverId: null,
    });
  });

  it('names one statistics server the way a server section is named', () => {
    expect(shellTrail('/statistics', NAV_ALL, 'server=abc')).toEqual({
      leading: [{ label: 'Серверы', href: '/servers' }],
      trailing: [{ label: 'Статистика' }],
      serverId: 'abc',
    });
    expect(shellTrail('/statistics', NAV_ALL, '?server=abc').serverId).toBe('abc');
  });

  it('keeps a column that has no page of its own', () => {
    expect(shellTrail('/settings/integrations/discord', NAV_ALL)).toEqual({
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
    expect(shellTrail('/settings', NAV_ALL)).toEqual({
      leading: [{ label: 'Настройки' }],
      trailing: [],
      serverId: null,
    });
  });

  it('splits a server page around the switcher and names the section', () => {
    expect(shellTrail('/servers/abc/monitoring', NAV_ALL)).toEqual({
      leading: [{ label: 'Серверы', href: '/servers' }],
      trailing: [{ label: 'Мониторинг' }],
      serverId: 'abc',
    });
    expect(shellTrail('/servers/abc', NAV_ALL).trailing).toEqual([{ label: 'Обзор' }]);
  });

  it('names the open phone overview tab instead of «Обзор» in the narrow header', () => {
    expect(shellTrail('/servers/abc', NAV_ALL, 'tab=chat', true).trailing).toEqual([
      { label: 'Чат' },
    ]);
    expect(shellTrail('/servers/abc', NAV_ALL, 'tab=map', true).trailing).toEqual([
      { label: 'Карта' },
    ]);
    // Default tab, an unknown tab and the wide header keep «Обзор».
    expect(shellTrail('/servers/abc', NAV_ALL, '', true).trailing).toEqual([{ label: 'Обзор' }]);
    expect(shellTrail('/servers/abc', NAV_ALL, 'tab=zzz', true).trailing).toEqual([
      { label: 'Обзор' },
    ]);
    expect(shellTrail('/servers/abc', NAV_ALL, 'tab=chat', false).trailing).toEqual([
      { label: 'Обзор' },
    ]);
    // A section page ignores a stray `tab`.
    expect(shellTrail('/servers/abc/events', NAV_ALL, 'tab=chat', true).trailing).toEqual([
      { label: 'События' },
    ]);
  });

  it('does not treat the create form or the archive as a server', () => {
    expect(serverIdFromPath('/servers/new')).toBeNull();
    expect(serverIdFromPath('/servers/archive')).toBeNull();
    expect(shellTrail('/servers/archive', NAV_ALL).serverId).toBeNull();
  });

  it('links back to the list when the path is deeper than the menu entry', () => {
    expect(shellTrail('/clans/7/roster', NAV_ALL).leading).toEqual([
      { label: 'Сообщество' },
      { label: 'Кланы', href: '/clans' },
    ]);
  });

  it('is empty when nothing in the tree owns the path', () => {
    expect(shellTrail('/nowhere', NAV_ALL)).toEqual({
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
