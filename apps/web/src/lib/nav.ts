/**
 * Single source of truth for the panel's page navigation tree.
 *
 * {@link NAV_GROUPS} is the sidebar (and the mobile «Ещё» sheet); {@link NAV_ALL} adds the pages
 * that left the sidebar and is what {@link CommandPalette} and the breadcrumb search, so a new page
 * only needs to be added here once.
 *
 * The tree is read as a sidebar: every {@link NavGroup} is one section. A
 * group with no `label` contributes its items as direct links; a labeled
 * group is a section, and an item that carries `children` is a nested group.
 */

import { ru } from '@/i18n/dictionaries/ru';
import type { TranslationKey } from '@/i18n/translate';
import { isRouteHidden } from './features';

/** Translation keys used for navigation labels (the `nav.*` namespace). */
type NavLabelKey = Extract<TranslationKey, `nav.${string}`>;

/**
 * A single navigable page, or a menu column header when `children` is set.
 * `permission`, when set, gates visibility.
 *
 * `label` and `hint` are the Russian texts (also the CommandPalette search/display text); they
 * are read from the `ru` dictionary by `labelKey`/`hintKey`, so a text exists only there. The
 * keys are what the localized shell renders through the translator.
 */
export interface NavItem {
  /** Omitted for a column header rendered via `children` — it has no page of its own. */
  href?: string;
  label: string;
  labelKey?: NavLabelKey;
  permission?: string;
  /** Short gloss: the second line of a ⌘K result (not shown in the sidebar, spec 4a). */
  hint?: string;
  /** i18n key for {@link hint}. */
  hintKey?: NavLabelKey;
  /** Extra ⌘K search words: the old names of a merged or renamed page. */
  keywords?: readonly string[];
  /** When set, the item is a menu column of sub-items rather than a link. */
  children?: NavItem[];
}

/** One sidebar section: a direct link set (no `label`) or a labeled group. */
export interface NavGroup {
  label?: string;
  labelKey?: NavLabelKey;
  items: NavItem[];
  /**
   * Folded by default, unfolds by itself while one of its pages is open, and remembers what the
   * operator chose (spec 4a: «Журналы»).
   */
  collapsible?: boolean;
  /** `[+]` next to the group label: the page that creates an entity of the group. */
  action?: NavItem;
}

/** {@link NavItem} as written below: the texts come from the dictionary. */
type RawNavItem = Omit<NavItem, 'label' | 'labelKey' | 'hint' | 'children'> & {
  labelKey: NavLabelKey;
  children?: RawNavItem[];
};

/** {@link NavGroup} as written below. */
interface RawNavGroup {
  labelKey?: NavLabelKey;
  items: RawNavItem[];
  collapsible?: boolean;
  action?: RawNavItem;
}

const CREATE_SERVER: RawNavItem = {
  href: '/servers/new',
  labelKey: 'nav.serversNew',
  hintKey: 'nav.hint.serversNew',
  permission: 'server:install',
};

/**
 * The sidebar, as in the redesign spec §3.2: 16 pages in six groups. Pages that left it (creating
 * a server, VIP, every `/settings/*` page) live in {@link NAV_EXTRA}, so ⌘K and the breadcrumb
 * still know them.
 */
const RAW_NAV_GROUPS: RawNavGroup[] = [
  {
    items: [{ href: '/dashboard', labelKey: 'nav.dashboard' }],
  },
  {
    labelKey: 'nav.group.servers',
    action: CREATE_SERVER,
    items: [
      {
        href: '/servers',
        labelKey: 'nav.servers',
        hintKey: 'nav.hint.servers',
        permission: 'server:view',
      },
      {
        href: '/servers/archive',
        labelKey: 'nav.serversArchive',
        hintKey: 'nav.hint.serversArchive',
        permission: 'server:view',
      },
    ],
  },
  {
    labelKey: 'nav.moderation',
    items: [
      {
        href: '/all-players',
        labelKey: 'nav.allPlayers',
        hintKey: 'nav.hint.allPlayers',
      },
      {
        href: '/chat',
        labelKey: 'nav.chat',
        hintKey: 'nav.hint.chat',
      },
      {
        href: '/suspects',
        labelKey: 'nav.suspects',
        hintKey: 'nav.hint.suspects',
        keywords: ['метки'],
      },
      {
        href: '/moderation/teamkills',
        labelKey: 'nav.teamkills',
        hintKey: 'nav.hint.teamkills',
      },
      {
        href: '/banned-names',
        labelKey: 'nav.bannedNames',
        hintKey: 'nav.hint.bannedNames',
        keywords: ['забаненные ники'],
      },
      {
        href: '/external-bans',
        labelKey: 'nav.externalBans',
        hintKey: 'nav.hint.externalBans',
        // GET /external-bans needs bans:read (moderation/routes.rs:340).
        permission: 'bans:read',
      },
      {
        href: '/notes',
        labelKey: 'nav.notes',
        hintKey: 'nav.hint.notes',
      },
    ],
  },
  {
    labelKey: 'nav.group.community',
    items: [
      {
        href: '/clans',
        labelKey: 'nav.clans',
        hintKey: 'nav.hint.clans',
      },
      {
        href: '/users',
        labelKey: 'nav.playerRoles',
        hintKey: 'nav.hint.playerRoles',
        permission: 'user:view',
        // «Персонал» is a segment of this page, not a menu entry (spec §4b.5).
        keywords: ['персонал', 'администрация', 'vip'],
      },
    ],
  },
  {
    labelKey: 'nav.group.analytics',
    items: [
      {
        href: '/leaderboards',
        labelKey: 'nav.leaderboards',
        hintKey: 'nav.hint.leaderboards',
        // GET /leaderboards needs matches:read (stats/routes.rs:31). A real backend code: `me.permissions`
        // carries the held codes next to the old catalogue keys.
        permission: 'matches:read',
      },
      {
        href: '/matches',
        labelKey: 'nav.matches',
        hintKey: 'nav.hint.matches',
        // GET /matches needs matches:read (matches/routes.rs:32).
        permission: 'matches:read',
      },
    ],
  },
  {
    labelKey: 'nav.group.journals',
    collapsible: true,
    items: [
      {
        href: '/combat-log',
        labelKey: 'nav.combatLog',
        hintKey: 'nav.hint.combatLog',
      },
      {
        href: '/events',
        labelKey: 'nav.events',
        hintKey: 'nav.hint.events',
      },
      {
        href: '/audit',
        labelKey: 'nav.audit',
        hintKey: 'nav.hint.audit',
      },
      {
        href: '/logs',
        labelKey: 'nav.logs',
        hintKey: 'nav.hint.logs',
        permission: 'host:view',
      },
    ],
  },
  {
    labelKey: 'nav.group.system',
    items: [
      {
        href: '/settings',
        labelKey: 'nav.group.settings',
        hintKey: 'nav.hint.settings',
      },
    ],
  },
];

/** Settings pages by column: the `/settings` hub, its left navigator, ⌘K and the breadcrumb. */
const RAW_SETTINGS_COLUMNS: RawNavItem[] = [
  {
    labelKey: 'nav.section.panel',
    children: [
      {
        href: '/settings/account',
        labelKey: 'nav.account',
        hintKey: 'nav.hint.account',
      },
      {
        href: '/settings/groups',
        labelKey: 'nav.groups',
        hintKey: 'nav.hint.groups',
        // GET /roles needs roles:read (roles/routes.rs:43); changes need roles:manage, checked by the page.
        permission: 'roles:read',
      },
      {
        href: '/settings/tokens',
        labelKey: 'nav.tokens',
        hintKey: 'nav.hint.tokens',
      },
      {
        href: '/settings/backup',
        labelKey: 'nav.backup',
        hintKey: 'nav.hint.backup',
        permission: 'host:manage',
      },
    ],
  },
  {
    labelKey: 'nav.moderation',
    children: [
      {
        href: '/settings/mark-types',
        labelKey: 'nav.markTypes',
        hintKey: 'nav.hint.markTypes',
        permission: 'role:edit',
      },
      {
        href: '/settings/chat-flags',
        labelKey: 'nav.chatFlags',
        hintKey: 'nav.hint.chatFlags',
        // Every /settings/chat-flag-rules route needs bans:rules_manage (moderation/routes.rs:354).
        permission: 'bans:rules_manage',
      },
      {
        href: '/settings/alt-detection',
        labelKey: 'nav.altDetection',
        hintKey: 'nav.hint.altDetection',
        // GET /settings/alt-detection needs alts:read; changes need alts:manage (moderation/routes.rs:401-440), checked by the page.
        permission: 'alts:read',
      },
      {
        href: '/settings/whitelist',
        labelKey: 'nav.whitelist',
        hintKey: 'nav.hint.whitelist',
        permission: 'whitelist:view',
      },
      {
        href: '/settings/ban-sources',
        labelKey: 'nav.banSources',
        hintKey: 'nav.hint.banSources',
        // GET /ban-sources needs bans:read; changes need bans:rules_manage (moderation/routes.rs:294-338), checked by the page.
        permission: 'bans:read',
      },
      {
        href: '/settings/remote-lists',
        labelKey: 'nav.remoteLists',
        hintKey: 'nav.hint.remoteLists',
        // GET /servers/{id}/admins-cfg needs servers:read; rotating the key needs servers:manage (servers/routes.rs:104), checked by the page.
        permission: 'servers:read',
      },
    ],
  },
  {
    labelKey: 'nav.section.game',
    children: [
      {
        href: '/settings/seasons',
        labelKey: 'nav.seasons',
        hintKey: 'nav.hint.seasons',
        // GET /seasons needs matches:read (stats/routes.rs:40); editing needs stats:manage, checked by the page.
        permission: 'matches:read',
      },
    ],
  },
  {
    labelKey: 'nav.section.automation',
    children: [
      {
        href: '/settings/alerts',
        labelKey: 'nav.alerts',
        hintKey: 'nav.hint.alerts',
        // The page reads GET /api/v1/alert-rules, which needs trigger:view.
        permission: 'trigger:view',
      },
      {
        href: '/settings/automation',
        labelKey: 'nav.automation',
        hintKey: 'nav.hint.automation',
        // The page reads GET /api/v1/automation-rules, which needs trigger:view.
        permission: 'trigger:view',
      },
      {
        href: '/settings/integrations/discord',
        labelKey: 'nav.discord',
        hintKey: 'nav.hint.discord',
        permission: 'integration:manage',
      },
      {
        href: '/settings/integrations/geoip',
        labelKey: 'nav.geoip',
        hintKey: 'nav.hint.geoip',
        permission: 'integration:manage',
      },
    ],
  },
];

/**
 * Pages that are not in the sidebar (spec §3.2) but must stay findable: ⌘K searches them and the
 * breadcrumb names them. Grouped like the sidebar so a crumb still reads «Настройки / Панель / …».
 */
const RAW_NAV_EXTRA: RawNavGroup[] = [
  { labelKey: 'nav.group.servers', items: [CREATE_SERVER] },
  {
    labelKey: 'nav.group.community',
    items: [
      // Segments of «Роли игроков» (spec §2.F): ⌘K «персонал» / «VIP» opens the page on them.
      // `/vips` itself only redirects to the VIP segment now.
      {
        href: '/users?segment=staff',
        labelKey: 'nav.playerRoles.staff',
        hintKey: 'nav.hint.playerRoles.staff',
        permission: 'user:view',
        keywords: ['персонал', 'администрация', 'админы'],
      },
      {
        href: '/users?segment=vip',
        labelKey: 'nav.playerRoles.vip',
        hintKey: 'nav.hint.vips',
        permission: 'user:view',
        keywords: ['vip', 'вип'],
      },
    ],
  },
  { labelKey: 'nav.group.settings', items: RAW_SETTINGS_COLUMNS },
];

/**
 * Flattens grouped nav items into a single list of navigable pages, dropping
 * group labels and expanding `children` columns into their sub-items (the
 * column header itself has no page of its own, so it is not included).
 */
function resolveItem(item: RawNavItem): NavItem {
  const { children, ...rest } = item;
  return {
    ...rest,
    label: ru[item.labelKey],
    ...(item.hintKey ? { hint: ru[item.hintKey] } : {}),
    ...(children ? { children: children.filter(isShown).map(resolveItem) } : {}),
  };
}

/** Sections not yet on garnison-backend ({@link isRouteHidden}) are left out of every list. */
function isShown(item: RawNavItem): boolean {
  return item.href === undefined || !isRouteHidden(item.href);
}

function resolveGroup(group: RawNavGroup): NavGroup {
  const action = group.action && isShown(group.action) ? group.action : undefined;
  return {
    ...(group.labelKey ? { labelKey: group.labelKey, label: ru[group.labelKey] } : {}),
    ...(group.collapsible ? { collapsible: true } : {}),
    ...(action ? { action: resolveItem(action) } : {}),
    items: group.items
      .filter(isShown)
      .map(resolveItem)
      .filter((item) => item.href !== undefined || (item.children?.length ?? 0) > 0),
  };
}

/** The sidebar tree with its Russian texts filled in from the dictionary. */
export const NAV_GROUPS: NavGroup[] = RAW_NAV_GROUPS.map(resolveGroup);

/** Pages outside the sidebar, for ⌘K and the breadcrumb ({@link RAW_NAV_EXTRA}). */
export const NAV_EXTRA: NavGroup[] = RAW_NAV_EXTRA.map(resolveGroup);

/** Every page the panel names: the sidebar first, then {@link NAV_EXTRA}. */
export const NAV_ALL: NavGroup[] = [...NAV_GROUPS, ...NAV_EXTRA];

/** Settings columns (Панель · Модерация · Игра · Автоматика) with their pages. */
export const SETTINGS_COLUMNS: NavItem[] = RAW_SETTINGS_COLUMNS.filter(isShown).map(resolveItem);

/**
 * Drops items the session cannot open. A column whose children are all hidden
 * disappears with them, and a section with nothing left to show is omitted.
 */
export function visibleNavItem(item: NavItem, permissions: readonly string[]): NavItem | null {
  if (item.permission && !permissions.includes(item.permission)) return null;
  if (!item.children) return item;
  const children = item.children
    .map((child) => visibleNavItem(child, permissions))
    .filter((child): child is NavItem => child !== null);
  return children.length > 0 ? { ...item, children } : null;
}

/** {@link visibleNavItem} applied to a whole tree. */
export function visibleNavGroups(
  groups: readonly NavGroup[],
  permissions: readonly string[],
): NavGroup[] {
  return groups.flatMap((group) => {
    const items = group.items
      .map((item) => visibleNavItem(item, permissions))
      .filter((item): item is NavItem => item !== null);
    if (items.length === 0) return [];
    const { action, ...rest } = group;
    const shownAction = action ? visibleNavItem(action, permissions) : null;
    return [{ ...rest, items, ...(shownAction ? { action: shownAction } : {}) }];
  });
}

export function flattenNavItems(groups: NavGroup[]): NavItem[] {
  return groups.flatMap((group) =>
    group.items.flatMap((item) => (item.children ? item.children : [item])),
  );
}

/** Whether `pathname` is `href` or a page nested under it. */
export function isNavHrefActive(pathname: string, href: string | undefined): boolean {
  return href !== undefined && (pathname === href || pathname.startsWith(`${href}/`));
}

/**
 * Finds the top-bar entry that owns `pathname`, so the bar can mark it active.
 *
 * Matching is longest-prefix, which is what makes nesting work: both
 * `/settings/groups` and `/settings/integrations/discord` live under the
 * settings entry, and `/servers/01a0/monitoring` under servers — while
 * `/dashboard` does not lose to a shorter accidental prefix.
 *
 * @param pathname Current location pathname.
 * @param groups Navigation tree; defaults to {@link NAV_ALL}.
 * @returns The owning group's `label`, `undefined` for the unlabeled bar links
 *   (which are matched by href instead), or `null` when nothing matches.
 */
export function activeNavGroupLabel(
  pathname: string,
  groups: NavGroup[] = NAV_ALL,
): string | null | undefined {
  let best: { label: string | undefined; length: number } | null = null;

  for (const group of groups) {
    for (const item of flattenNavItems([group])) {
      if (isNavHrefActive(pathname, item.href) && item.href !== undefined) {
        if (!best || item.href.length > best.length) {
          best = { label: group.label, length: item.href.length };
        }
      }
    }
  }

  return best ? best.label : null;
}
