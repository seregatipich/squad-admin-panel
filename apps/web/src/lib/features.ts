/**
 * Sections not yet migrated to garnison-backend. They are hidden from the sidebar, ⌘K, the
 * settings columns and the server section tabs, and a direct URL is rewritten by `proxy.ts` to
 * the «раздел скоро будет» page instead of a screen whose requests fail. Remove a prefix once its
 * pages call only routes the backend has (see `/workspace/garnison/diag/route-audit.md`).
 *
 * Server sections are given as `/servers/*` + suffix: `/servers/*\/settings` hides the settings
 * tab of every server.
 *
 * The list is empty: every section either calls routes the backend has or was deleted
 * (`/servers/archive`, `/settings/backup`, `/settings/message-templates` and the Discord settings had
 * none, `/upload` was adapted to `POST /public/media`). The mechanism stays for the next unfinished section.
 */
export const HIDDEN_ROUTE_PREFIXES: readonly string[] = [];

/** Path of the placeholder a hidden section's URL shows. */
export const SOON_PATH = '/soon';

export function matchesPrefix(path: string, prefix: string): boolean {
  if (!prefix.includes('*')) return path === prefix || path.startsWith(`${prefix}/`);
  const [head = '', tail = ''] = prefix.split('*');
  if (!path.startsWith(head)) return false;
  const rest = path.slice(head.length);
  if (tail === '') return rest !== '';
  const slash = rest.indexOf('/');
  if (slash <= 0) return false;
  const after = rest.slice(slash);
  return after === tail || after.startsWith(`${tail}/`);
}

/** Whether `href` (a path, optionally with `?query`) belongs to a hidden section. */
export function isRouteHidden(href: string): boolean {
  // Unit suites of the full nav tree opt out (vitest.config.ts); the app never sets this.
  if (process.env.SAP_SHOW_ALL_SECTIONS === '1') return false;
  const path = href.split(/[?#]/, 1)[0] ?? href;
  return HIDDEN_ROUTE_PREFIXES.some((prefix) => matchesPrefix(path, prefix));
}
