/**
 * Where to go back after a Steam login or re-login. The backend's callback
 * always lands on `/` (it has no `next` parameter), so the page is kept in
 * `sessionStorage` for the round trip and restored by the dashboard shell.
 *
 * Only a relative same-origin path is ever stored or followed, so a crafted
 * `/login?next=…` cannot turn the panel into an open redirect.
 */

/** `sessionStorage` key of the pending return path. */
export const RETURN_TO_KEY = 'squad:return-to';

/** Longest path accepted; anything longer is not a panel route. */
const MAX_RETURN_PATH = 2048;

/** Pages a return path must never point to: going back there loops. */
const AUTH_PAGES = ['/login', '/setup'];

/**
 * `true` when `value` is a relative same-origin path: it starts with a single
 * `/` (not `//`, which is protocol-relative), contains no backslash (browsers
 * read `/\evil` as `//evil`), no scheme, no control characters or whitespace,
 * and does not lead back to the login or setup page.
 */
export function isSafeReturnPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_RETURN_PATH) return false;
  if (!value.startsWith('/') || value.startsWith('//')) return false;
  if (value.includes('\\')) return false;
  // Control characters and whitespace: browsers strip tabs/newlines, turning `/\t/evil` into `//evil`.
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 0x20 || code === 0x7f || /\s/.test(char)) return false;
  }
  // An encoded slash or backslash right after the first `/` could be decoded into `//` by a later hop.
  if (/^\/(%2f|%5c)/i.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value, 'https://panel.invalid');
  } catch {
    return false;
  }
  if (url.origin !== 'https://panel.invalid') return false;
  return !AUTH_PAGES.some((page) => url.pathname === page || url.pathname.startsWith(`${page}/`));
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    // Storage disabled (privacy mode): the round trip simply ends on the dashboard.
    return null;
  }
}

/** Remembers `path` for after the login; an unsafe path is ignored. */
export function rememberReturnTo(path: unknown): void {
  if (!isSafeReturnPath(path)) return;
  storage()?.setItem(RETURN_TO_KEY, path);
}

/** Takes the remembered path out of storage; `null` when none or unsafe. */
export function consumeReturnTo(): string | null {
  const store = storage();
  if (!store) return null;
  const value = store.getItem(RETURN_TO_KEY);
  store.removeItem(RETURN_TO_KEY);
  return isSafeReturnPath(value) ? value : null;
}
