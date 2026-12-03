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
  // Screens still on the old API (offset paging, per-player rows, `/count`, `/options`, `metric=online`):
  // garnison-backend has `GET /matches` (cursor), `GET /external-bans` (cursor, source_id, player_id, active)
  // and `GET /leaderboards` (period, metric, server_id, season_id, period_start) with other shapes.
  '/matches',
  '/external-bans',
  '/leaderboards',
  // Evidence upload page: multipart + timecodes; the backend takes a raw body with an `X-Upload-Token` header.
  '/upload',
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

/**
 * Named flags that are independent of the route registry. A flag defaults to
 * off until the backend has the matching routes. Consumers read it through
 * {@link isFeatureEnabled}.
 */
export const FEATURES = {
  /**
   * Profile evidence / timecodes (`EvidenceSection`, `VideoWithTimecodes`).
   * Off: garnison-backend has no media, stream or timecodes routes.
   */
  playerEvidence: false,
} as const;

export type FeatureFlag = keyof typeof FEATURES;

/** Whether a named feature flag is on. Currently a compile-time constant. */
export function isFeatureEnabled(flag: FeatureFlag): boolean {
  return FEATURES[flag];
}
