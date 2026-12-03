import { beforeAll, describe, expect, it, vi } from 'vitest';

let isRouteHidden: typeof import('./features').isRouteHidden;
let isFeatureEnabled: typeof import('./features').isFeatureEnabled;
let FEATURES: typeof import('./features').FEATURES;
let nav: typeof import('./nav');

beforeAll(async () => {
  vi.stubEnv('SAP_SHOW_ALL_SECTIONS', '');
  vi.resetModules();
  ({ isRouteHidden, isFeatureEnabled, FEATURES } = await import('./features'));
  nav = await import('./nav');
});

describe('isRouteHidden', () => {
  it('hides a section and the pages under it, not its neighbours', () => {
    expect(isRouteHidden('/clans')).toBe(true);
    expect(isRouteHidden('/clans/42?tab=roster')).toBe(true);
    expect(isRouteHidden('/clansx')).toBe(false);
    expect(isRouteHidden('/servers')).toBe(false);
    expect(isRouteHidden('/dashboard')).toBe(false);
  });

  it('matches server sections of any server id', () => {
    expect(isRouteHidden('/servers/01a2/settings')).toBe(true);
    expect(isRouteHidden('/servers/01a2/settings/x')).toBe(true);
    expect(isRouteHidden('/servers/01a2')).toBe(false);
    expect(isRouteHidden('/servers/01a2/configs')).toBe(false);
    expect(isRouteHidden('/all-players/76561198000000001')).toBe(true);
    expect(isRouteHidden('/all-players')).toBe(false);
  });

  it('hides the screens whose API calls the backend answers with 400', () => {
    for (const path of [
      '/matches',
      '/matches/9?x=1',
      '/external-bans',
      '/leaderboards',
      '/upload/tok',
    ]) {
      expect(isRouteHidden(path)).toBe(true);
    }
    expect(isRouteHidden('/matchesx')).toBe(false);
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

describe('isFeatureEnabled', () => {
  it('keeps playerEvidence off until media and timecodes exist on the backend', () => {
    expect(FEATURES.playerEvidence).toBe(false);
    expect(isFeatureEnabled('playerEvidence')).toBe(false);
  });
});
