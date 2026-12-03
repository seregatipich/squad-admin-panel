import { describe, expect, it } from 'vitest';
import { ru } from '@/i18n/dictionaries/ru';
import {
  activeNavGroupLabel,
  flattenNavItems,
  isNavHrefActive,
  NAV_ALL,
  NAV_EXTRA,
  NAV_GROUPS,
  SETTINGS_COLUMNS,
  visibleNavGroups,
} from './nav';
import { toMe } from './session-model';

describe('analytics and ban-list gates use real backend codes', () => {
  const me = toMe(
    {
      kind: 'session',
      player: { id: 1, steam_id: null, eos_id: null, name: 'M' },
      session: {
        id: 's',
        login_at: '2026-12-03T06:00:00Z',
        dangerous_until: '2026-12-03T06:15:00Z',
      },
      service_account: null,
      discord: null,
    },
    {
      permissions: [{ permission: 'matches:read', servers: null }],
      reauth_required: [],
      roles: [],
    },
  );
  const hrefs = (permissions: readonly string[]) =>
    flattenNavItems(visibleNavGroups(NAV_GROUPS, permissions)).map((item) => item.href);

  it('shows matches and leaderboards to a holder of matches:read, not external bans', () => {
    expect(me.permissions).toContain('matches:read');
    const shown = hrefs(me.permissions);
    expect(shown).toEqual(expect.arrayContaining(['/matches', '/leaderboards']));
    expect(shown).not.toContain('/external-bans');
  });

  it('hides all three from someone with only the old events:view', () => {
    const shown = hrefs(['events:view']);
    expect(shown).not.toContain('/matches');
    expect(shown).not.toContain('/leaderboards');
    expect(shown).not.toContain('/external-bans');
  });
});

describe('NAV_GROUPS', () => {
  it.each([
    ['/settings/alerts', 'trigger:view'],
    ['/settings/automation', 'trigger:view'],
    ['/matches', 'matches:read'],
    ['/leaderboards', 'matches:read'],
    ['/external-bans', 'bans:read'],
    ['/settings/seasons', 'matches:read'],
    ['/settings/ban-sources', 'bans:read'],
    ['/settings/groups', 'roles:read'],
    ['/settings/chat-flags', 'bans:rules_manage'],
    ['/settings/alt-detection', 'alts:read'],
    ['/settings/remote-lists', 'servers:read'],
  ])('gates %s on %s, which its API requires', (href, permission) => {
    const item = flattenNavItems(NAV_ALL).find((entry) => entry.href === href);
    expect(item?.permission).toBe(permission);
  });

  it('contains the dashboard as the first item', () => {
    expect(NAV_GROUPS[0]?.items[0]).toEqual({
      href: '/dashboard',
      label: 'Панель',
      labelKey: 'nav.dashboard',
    });
  });

  it('has unique hrefs across every group, the sidebar and the extra pages together', () => {
    const hrefs = flattenNavItems(NAV_ALL).map((item) => item.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it('gives every item, child item, and labeled group a labelKey', () => {
    for (const group of NAV_GROUPS) {
      if (group.label) expect(group.labelKey, `group ${group.label}`).toBeDefined();
      for (const item of group.items) {
        expect(item.labelKey, `item ${item.label}`).toBeDefined();
        for (const child of item.children ?? []) {
          expect(child.labelKey, `child ${child.label}`).toBeDefined();
        }
      }
    }
  });

  it('lays the sidebar out as the redesign spec §3.2 tree', () => {
    expect(
      NAV_GROUPS.map((group) => [group.label ?? null, group.items.map((item) => item.href)]),
    ).toEqual([
      [null, ['/dashboard']],
      ['Серверы', ['/servers', '/servers/archive']],
      [
        'Модерация',
        [
          '/all-players',
          '/chat',
          '/suspects',
          '/moderation/teamkills',
          '/banned-names',
          '/external-bans',
          '/notes',
        ],
      ],
      ['Сообщество', ['/clans', '/users']],
      ['Аналитика', ['/leaderboards', '/matches']],
      ['Журналы', ['/combat-log', '/events', '/audit', '/logs']],
      ['Система', ['/settings']],
    ]);
  });

  it('uses the renamed labels (spec 4a)', () => {
    const label = (href: string) =>
      flattenNavItems(NAV_GROUPS).find((item) => item.href === href)?.label;
    expect(label('/all-players')).toBe('Игроки');
    expect(label('/suspects')).toBe('Под наблюдением');
    expect(label('/banned-names')).toBe('Баны ников');
    expect(label('/events')).toBe('Журнал событий');
    expect(label('/users')).toBe('Роли игроков');
  });

  it('folds only «Журналы» and has no nested sections in the sidebar', () => {
    expect(NAV_GROUPS.filter((group) => group.collapsible).map((group) => group.label)).toEqual([
      'Журналы',
    ]);
    expect(NAV_GROUPS.flatMap((group) => group.items).some((item) => item.children)).toBe(false);
  });

  it('offers creating a server as the «Серверы» [+], gated on server:install', () => {
    const servers = NAV_GROUPS.find((group) => group.label === 'Серверы');
    expect(servers?.action).toMatchObject({ href: '/servers/new', permission: 'server:install' });
    expect(visibleNavGroups(NAV_GROUPS, ['server:view'])[1]?.action).toBeUndefined();
    expect(visibleNavGroups(NAV_GROUPS, ['server:view', 'server:install'])[1]?.action?.href).toBe(
      '/servers/new',
    );
  });

  it('keeps the pages that left the sidebar findable in NAV_EXTRA', () => {
    const extra = flattenNavItems(NAV_EXTRA).map((item) => item.href);
    expect(extra).toContain('/servers/new');
    expect(extra).toContain('/users?segment=vip');
    expect(extra).toContain('/users?segment=staff');
    expect(extra).toContain('/settings/integrations/discord');
    expect(
      flattenNavItems(NAV_EXTRA).find((item) => item.href === '/users?segment=vip')?.permission,
    ).toBe('user:view');
  });

  it('finds «Роли игроков» by «персонал», «администрация» and «VIP», with no «Персонал» entry', () => {
    const roles = flattenNavItems(NAV_GROUPS).find((item) => item.href === '/users');
    expect(roles?.permission).toBe('user:view');
    expect(roles?.keywords).toEqual(['персонал', 'администрация', 'vip']);
    expect(flattenNavItems(NAV_ALL).some((item) => item.label === 'Персонал')).toBe(false);
  });

  it('has no reports entry', () => {
    const hrefs = flattenNavItems(NAV_GROUPS).map((item) => item.href);
    expect(hrefs).not.toContain('/reports');
  });

  it('splits the settings pages into the panel, moderation, game and automation columns', () => {
    expect(SETTINGS_COLUMNS.map((item) => item.label)).toEqual([
      'Панель',
      'Модерация',
      'Игра',
      'Автоматика',
    ]);
    for (const column of SETTINGS_COLUMNS) expect(column.href).toBeUndefined();
  });

  it('keeps «Модерация» pointing at the moderation/access-control settings pages', () => {
    const moderation = SETTINGS_COLUMNS.find((item) => item.label === 'Модерация');
    expect(moderation?.children?.map((c) => c.label)).toEqual([
      'Типы меток',
      'Флаги чата',
      'Альт-детект',
      'Whitelist',
      'Источники банов',
      'Списки для серверов',
    ]);
  });

  it('keeps every third-party integration page gated on integration:manage', () => {
    const integrations = flattenNavItems(NAV_ALL).filter((item) =>
      item.href?.startsWith('/settings/integrations/'),
    );
    expect(integrations.map((item) => item.href)).toEqual([
      '/settings/integrations/discord',
      '/settings/integrations/geoip',
    ]);
    for (const item of integrations) expect(item.permission).toBe('integration:manage');
  });

  it('gives «События» a hint that matches the technical event journal (BUG-8)', () => {
    const events = flattenNavItems(NAV_GROUPS).find((item) => item.href === '/events');
    expect(events?.hint).not.toMatch(/ивент|расписан/);
  });

  it('reads every label and hint from the Russian dictionary through its key', () => {
    for (const group of NAV_ALL) {
      if (group.labelKey) expect(group.label).toBe(ru[group.labelKey]);
      for (const item of group.items) {
        for (const entry of [item, ...(item.children ?? [])]) {
          expect(entry.labelKey, `labelKey of ${entry.label}`).toBeDefined();
          if (entry.labelKey) expect(entry.label).toBe(ru[entry.labelKey]);
          if (entry.hintKey) expect(entry.hint).toBe(ru[entry.hintKey]);
        }
      }
    }
  });
});

describe('visibleNavGroups', () => {
  it('drops pages the session cannot open, and sections that become empty', () => {
    const groups = visibleNavGroups(NAV_GROUPS, []);
    const hrefs = flattenNavItems(groups).map((item) => item.href);

    expect(hrefs).toContain('/dashboard');
    expect(hrefs).toContain('/audit');
    expect(hrefs).not.toContain('/servers');
    expect(hrefs).not.toContain('/logs');
    expect(groups.some((group) => group.label === 'Серверы')).toBe(false);
  });

  it('keeps a nested page only when its own permission is held', () => {
    const hrefs = flattenNavItems(visibleNavGroups(NAV_GROUPS, ['host:view'])).map(
      (item) => item.href,
    );
    expect(hrefs).toContain('/logs');
    expect(hrefs).not.toContain('/servers');
  });
});

describe('flattenNavItems', () => {
  it('drops group labels and concatenates items in order', () => {
    const flat = flattenNavItems([
      { items: [{ href: '/a', label: 'A' }] },
      { label: 'Group', items: [{ href: '/b', label: 'B', permission: 'x:view' }] },
    ]);
    expect(flat).toEqual([
      { href: '/a', label: 'A' },
      { href: '/b', label: 'B', permission: 'x:view' },
    ]);
  });

  it('expands a group item into its children instead of the group header itself', () => {
    const flat = flattenNavItems([
      {
        label: 'Group',
        items: [
          {
            label: 'Parent',
            children: [
              { href: '/a', label: 'A' },
              { href: '/b', label: 'B' },
            ],
          },
        ],
      },
    ]);
    expect(flat).toEqual([
      { href: '/a', label: 'A' },
      { href: '/b', label: 'B' },
    ]);
  });

  it('returns an empty list for no groups', () => {
    expect(flattenNavItems([])).toEqual([]);
  });
});

describe('isNavHrefActive', () => {
  it('matches the page itself and anything nested under it', () => {
    expect(isNavHrefActive('/servers', '/servers')).toBe(true);
    expect(isNavHrefActive('/servers/abc/monitoring', '/servers')).toBe(true);
  });

  it('does not match a sibling that merely shares a prefix', () => {
    expect(isNavHrefActive('/serversomething', '/servers')).toBe(false);
    expect(isNavHrefActive('/all-players', '/servers')).toBe(false);
  });

  it('never matches an item with no page of its own', () => {
    expect(isNavHrefActive('/servers', undefined)).toBe(false);
  });
});

describe('activeNavGroupLabel', () => {
  it('resolves a nested page to the top-bar entry that owns it', () => {
    expect(activeNavGroupLabel('/servers/01a0/monitoring')).toBe('Серверы');
    expect(activeNavGroupLabel('/settings/integrations/discord')).toBe('Настройки');
    expect(activeNavGroupLabel('/moderation/teamkills')).toBe('Модерация');
    expect(activeNavGroupLabel('/clans/7/roster')).toBe('Сообщество');
  });

  it('prefers the longest matching href when two entries share a prefix', () => {
    // `/settings/groups` must not lose to a shorter match.
    expect(activeNavGroupLabel('/settings/groups')).toBe('Настройки');
  });

  it('returns undefined for a bar link that belongs to no labeled entry', () => {
    expect(activeNavGroupLabel('/dashboard')).toBeUndefined();
  });

  it('returns null when no entry owns the path', () => {
    expect(activeNavGroupLabel('/nowhere')).toBeNull();
  });
});
