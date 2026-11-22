import { describe, expect, it } from 'vitest';
import { parseSidebarOpen, sidebarCookieHeader } from './sidebar-state';

describe('sidebar state cookie', () => {
  it('stays expanded unless collapsed was saved', () => {
    expect(parseSidebarOpen(undefined)).toBe(true);
    expect(parseSidebarOpen('true')).toBe(true);
    expect(parseSidebarOpen('garbage')).toBe(true);
    expect(parseSidebarOpen('false')).toBe(false);
  });

  it('writes a year-long, site-wide cookie', () => {
    expect(sidebarCookieHeader(false)).toBe(
      'sidebar_state=false; Path=/; Max-Age=31536000; SameSite=Lax',
    );
  });
});
