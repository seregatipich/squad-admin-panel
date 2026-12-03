import { beforeAll, describe, expect, it, vi } from 'vitest';

let isRouteHidden: typeof import('./features').isRouteHidden;
let nav: typeof import('./nav');

beforeAll(async () => {
  vi.stubEnv('SAP_SHOW_ALL_SECTIONS', '');
  vi.resetModules();
  ({ isRouteHidden } = await import('./features'));
  nav = await import('./nav');
});

describe('isRouteHidden', () => {
  it('hides a section and the pages under it, not its neighbours', () => {
    expect(isRouteHidden('/settings/backup')).toBe(true);
    expect(isRouteHidden('/settings/backup/42?tab=x')).toBe(true);
    expect(isRouteHidden('/settings/backupx')).toBe(false);
    expect(isRouteHidden('/servers')).toBe(false);
    expect(isRouteHidden('/dashboard')).toBe(false);
  });

  it('matches server sections of any server id', () => {
    expect(isRouteHidden('/servers/01a2/settings')).toBe(false);
    expect(isRouteHidden('/servers/01a2/monitoring')).toBe(false);
    expect(isRouteHidden('/servers/01a2/schedule')).toBe(false);
    expect(isRouteHidden('/servers/new')).toBe(false);
    expect(isRouteHidden('/servers/01a2/settings/x')).toBe(false);
    expect(isRouteHidden('/servers/01a2')).toBe(false);
    expect(isRouteHidden('/servers/01a2/configs')).toBe(false);
    expect(isRouteHidden('/all-players/42')).toBe(false);
    expect(isRouteHidden('/all-players')).toBe(false);
  });

  it('hides the screens whose API calls the backend answers with 400', () => {
    for (const path of ['/upload/tok']) {
      expect(isRouteHidden(path)).toBe(true);
    }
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
