import { describe, expect, it } from 'vitest';
import { ru } from '@/i18n/dictionaries/ru';
import { flattenNavItems, NAV_GROUPS } from './nav';
import { PassThroughLayout, pageTitle, TITLE_TEMPLATE } from './page-title';

describe('pageTitle', () => {
  it('takes the page name from the dictionary', () => {
    expect(pageTitle('nav.teamkills')).toEqual({ title: 'Тимкиллы' });
  });

  it('keeps the menu label and the tab title of a navigation page identical', () => {
    for (const item of flattenNavItems(NAV_GROUPS)) {
      if (!item.labelKey) continue;
      expect(pageTitle(item.labelKey).title).toBe(item.label);
    }
  });
});

describe('TITLE_TEMPLATE', () => {
  it('appends the application name to the page title', () => {
    expect(TITLE_TEMPLATE).toBe(`%s — ${ru['app.title']}`);
  });
});

describe('PassThroughLayout', () => {
  it('returns its children untouched', () => {
    const children = 'страница';
    expect(PassThroughLayout({ children })).toBe(children);
  });
});
