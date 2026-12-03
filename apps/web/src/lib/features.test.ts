import { beforeAll, describe, expect, it, vi } from 'vitest';

let isRouteHidden: typeof import('./features').isRouteHidden;
let matchesPrefix: typeof import('./features').matchesPrefix;
let HIDDEN_ROUTE_PREFIXES: typeof import('./features').HIDDEN_ROUTE_PREFIXES;
let nav: typeof import('./nav');

beforeAll(async () => {
  vi.stubEnv('SAP_SHOW_ALL_SECTIONS', '');
  vi.resetModules();
  ({ isRouteHidden, matchesPrefix, HIDDEN_ROUTE_PREFIXES } = await import('./features'));
  nav = await import('./nav');
});

describe('isRouteHidden', () => {
  it('hides nothing: the list is empty and the deleted sections have no page left', () => {
    expect(HIDDEN_ROUTE_PREFIXES).toEqual([]);
    for (const path of [
      '/settings/backup',
      '/settings/message-templates',
      '/settings/integrations/discord',
      '/dashboard',
      '/servers',
    ]) {
      expect(isRouteHidden(path)).toBe(false);
    }
  });

  it('matches a prefix and the pages under it, not its neighbours', () => {
    expect(matchesPrefix('/settings/backup', '/settings/backup')).toBe(true);
    expect(matchesPrefix('/settings/backup/42', '/settings/backup')).toBe(true);
    expect(matchesPrefix('/settings/backupx', '/settings/backup')).toBe(false);
    expect(matchesPrefix('/servers/01a2/settings', '/servers/*/settings')).toBe(true);
    expect(matchesPrefix('/servers/01a2/settings/x', '/servers/*/settings')).toBe(true);
    expect(matchesPrefix('/servers/01a2', '/servers/*/settings')).toBe(false);
    expect(matchesPrefix('/servers/new', '/servers/new')).toBe(true);
  });

  it('matches server sections of any server id', () => {
    expect(isRouteHidden('/servers/01a2/settings')).toBe(false);
    expect(isRouteHidden('/servers/01a2/monitoring')).toBe(false);
    expect(isRouteHidden('/servers/01a2/schedule')).toBe(false);
    expect(isRouteHidden('/servers/new')).toBe(false);
    expect(isRouteHidden('/servers/01a2/settings/x')).toBe(false);
    expect(isRouteHidden('/servers/01a2')).toBe(false);
    expect(isRouteHidden('/servers/01a2/configs')).toBe(false);
    expect(isRouteHidden('/players/42')).toBe(false);
    expect(isRouteHidden('/players')).toBe(false);
  });

  it('shows the screens whose API calls the backend answers', () => {
    expect(isRouteHidden('/upload/tok')).toBe(false);
    expect(isRouteHidden('/matches')).toBe(false);
    expect(isRouteHidden('/leaderboards')).toBe(false);
    expect(isRouteHidden('/external-bans')).toBe(false);
    expect(isRouteHidden('/settings/seasons')).toBe(false);
    expect(isRouteHidden('/settings/ban-sources')).toBe(false);
    expect(isRouteHidden('/settings/groups')).toBe(false);
    expect(isRouteHidden('/settings/chat-flags')).toBe(false);
    expect(isRouteHidden('/settings/alt-detection')).toBe(false);
    expect(isRouteHidden('/settings/remote-lists')).toBe(false);
    expect(isRouteHidden('/matches/9?x=1')).toBe(false);
  });

  it('keeps hidden sections out of the nav tree, ⌘K and the settings columns', () => {
    const hrefs = [
      ...nav.flattenNavItems(nav.NAV_ALL),
      ...nav.SETTINGS_COLUMNS.flatMap((column) => column.children ?? [column]),
    ].flatMap((item) => (item.href ? [item.href] : []));
    expect(hrefs.length).toBeGreaterThan(0);
    expect(hrefs.filter(isRouteHidden)).toEqual([]);
  });
});
