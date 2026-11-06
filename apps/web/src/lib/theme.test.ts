import { describe, expect, it } from 'vitest';
import { parseTheme, THEME_COOKIE, themeCookieHeader, themeDocumentClass } from './theme';

describe('parseTheme', () => {
  it('keeps an explicit light choice and treats everything else as dark', () => {
    expect(parseTheme('light')).toBe('light');
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme(undefined)).toBe('dark');
    expect(parseTheme('x')).toBe('dark');
  });
});

describe('themeDocumentClass', () => {
  it('marks the night console with the dark class and leaves the day palette unmarked', () => {
    expect(themeDocumentClass('dark')).toBe('dark');
    expect(themeDocumentClass('light')).toBeUndefined();
  });
});

describe('themeCookieHeader', () => {
  it('stores the choice for a year on every path', () => {
    expect(themeCookieHeader('light')).toBe(
      `${THEME_COOKIE}=light; Path=/; Max-Age=31536000; SameSite=Lax`,
    );
  });
});
