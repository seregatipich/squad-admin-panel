/** Cookie the root layout reads so the first paint matches the saved theme. */
export const THEME_COOKIE = 'squad-theme';

export type PanelTheme = 'dark' | 'light';

/** Anything other than an explicit light choice stays on the night console. */
export function parseTheme(value: string | null | undefined): PanelTheme {
  return value === 'light' ? 'light' : 'dark';
}

/** Class on `<html>`. Light mode is the absence of `dark`, matching `html:not(.dark)`. */
export function themeDocumentClass(theme: PanelTheme): 'dark' | undefined {
  return theme === 'dark' ? 'dark' : undefined;
}

/** `document.cookie` assignment. Not `Secure`: the dev server is plain HTTP. */
export function themeCookieHeader(theme: PanelTheme): string {
  return `${THEME_COOKIE}=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
}

/** Apply a theme immediately and persist it for the next document. */
export function applyTheme(theme: PanelTheme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  // Cookie Store is async and missing in some browsers; the next request must
  // already carry the choice, so the assignment is the document cookie.
  // biome-ignore lint/suspicious/noDocumentCookie: synchronous cookie the root layout reads
  document.cookie = themeCookieHeader(theme);
}
