/**
 * Sections not yet migrated to garnison-backend. They are hidden from the sidebar, ⌘K, the
 * settings columns and the server section tabs, and a direct URL is rewritten by `proxy.ts` to
 * the «раздел скоро будет» page instead of a screen whose requests fail. Remove a prefix once its
 * pages call only routes the backend has (see `/workspace/garnison/diag/route-audit.md`).
 *
 * Server sections are given as `/servers/*` + suffix: `/servers/*\/settings` hides the settings
 * tab of every server.
 */
export const HIDDEN_ROUTE_PREFIXES: readonly string[] = [
  '/servers/new',
  '/servers/archive',
  '/servers/*/settings',
  '/servers/*/monitoring',
  '/servers/*/schedule',
  '/clans',
  // Player profiles (zone of Dev B): their links lead here until the profile routes exist.
  '/all-players/*',
  '/logs',
  // Dev B zone, not on garnison-backend yet: /suspects filters (q, sort, mark_type_ids,
  // no_active_ban) and the Suspect shape differ; mark types are {code,title,active} with no reorder.
  '/suspects',
  '/settings/mark-types',
  '/users',
  '/settings/groups',
  '/settings/backup',
  '/settings/chat-flags',
  '/settings/alt-detection',
  '/settings/whitelist',
  '/settings/ban-sources',
  '/settings/remote-lists',
  '/settings/seasons',
  '/settings/message-templates',
  '/settings/integrations/discord',
  '/public/whitelist',
];

/** Path of the placeholder a hidden section's URL shows. */
export const SOON_PATH = '/soon';

function matchesPrefix(path: string, prefix: string): boolean {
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
