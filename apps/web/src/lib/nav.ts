/**
 * Single source of truth for the panel's page navigation tree.
 *
 * Shared by {@link TopNav} (renders the top bar and its dropdowns) and
 * {@link CommandPalette} (flattens it into a searchable "Pages" section), so a
 * new page only needs to be added here once.
 *
 * The tree is read as a top bar: every {@link NavGroup} is one bar entry. A
 * group with no `label` contributes its items as direct links in the bar; a
 * labeled group becomes a dropdown, and one whose items carry `children`
 * becomes a mega-menu with a column per child group.
 */

import { ru } from '@/i18n/dictionaries/ru';
import type { TranslationKey } from '@/i18n/translate';

/** Translation keys used for navigation labels (the `nav.*` namespace). */
type NavLabelKey = Extract<TranslationKey, `nav.${string}`>;

/**
 * A single navigable page, or a menu column header when `children` is set.
 * `permission`, when set, gates visibility.
 *
 * `label` and `hint` are the Russian texts (also the CommandPalette search/display text); they
 * are read from the `ru` dictionary by `labelKey`/`hintKey`, so a text exists only there. The
 * keys are what the localized bar renders through the translator.
 */
export interface NavItem {
  /** Omitted for a column header rendered via `children` — it has no page of its own. */
  href?: string;
  label: string;
  labelKey?: NavLabelKey;
  permission?: string;
  /** Short gloss rendered under the label inside a dropdown. */
  hint?: string;
  /** i18n key for {@link hint}. */
  hintKey?: NavLabelKey;
  /** When set, renders a live count badge of reports awaiting moderation. */
  showsPendingReports?: boolean;
  /** When set, the item is visible only while the economy module is enabled. */
  requiresEconomy?: boolean;
  /** When set, the item is a menu column of sub-items rather than a link. */
  children?: NavItem[];
}

/** One entry in the top bar: a direct link set (no `label`) or a dropdown. */
export interface NavGroup {
  label?: string;
  labelKey?: NavLabelKey;
  items: NavItem[];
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
}

const RAW_NAV_GROUPS: RawNavGroup[] = [
  {
    items: [{ href: '/dashboard', labelKey: 'nav.dashboard' }],
  },
  {
    labelKey: 'nav.group.servers',
    items: [
      {
        href: '/servers',
        labelKey: 'nav.servers',
        hintKey: 'nav.hint.servers',
        permission: 'server:view',
      },
      {
        href: '/servers/new',
        labelKey: 'nav.serversNew',
        hintKey: 'nav.hint.serversNew',
        permission: 'server:install',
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
    labelKey: 'nav.players',
    items: [
      {
        href: '/all-players',
        labelKey: 'nav.allPlayers',
        hintKey: 'nav.hint.allPlayers',
      },
      {
        href: '/suspects',
        labelKey: 'nav.suspects',
        hintKey: 'nav.hint.suspects',
      },
      {
        href: '/banned-names',
        labelKey: 'nav.bannedNames',
        hintKey: 'nav.hint.bannedNames',
      },
      {
        href: '/external-bans',
        labelKey: 'nav.externalBans',
        hintKey: 'nav.hint.externalBans',
      },
      {
        href: '/vips',
        labelKey: 'nav.vips',
        hintKey: 'nav.hint.vips',
        permission: 'user:view',
      },
      {
        href: '/users',
        labelKey: 'nav.administration',
        hintKey: 'nav.hint.administration',
        permission: 'user:view',
      },
    ],
  },
  {
    labelKey: 'nav.tools',
    items: [
      {
        labelKey: 'nav.statistics',
        children: [
          {
            href: '/statistics',
            labelKey: 'nav.statistics',
            hintKey: 'nav.hint.statistics',
          },
          {
            href: '/leaderboards',
            labelKey: 'nav.leaderboards',
            hintKey: 'nav.hint.leaderboards',
          },
          {
            href: '/leaderboards/bonuses',
            labelKey: 'nav.bonusLeaderboard',
            hintKey: 'nav.hint.bonusLeaderboard',
            requiresEconomy: true,
          },
          {
            href: '/matches',
            labelKey: 'nav.matches',
            hintKey: 'nav.hint.matches',
            // The page reads GET /api/v1/matches, which needs events:view.
            permission: 'events:view',
          },
        ],
      },
      {
        labelKey: 'nav.section.analysis',
        children: [
          {
            href: '/combat-log',
            labelKey: 'nav.combatLog',
            hintKey: 'nav.hint.combatLog',
          },
          {
            href: '/moderation/teamkills',
            labelKey: 'nav.teamkills',
            hintKey: 'nav.hint.teamkills',
          },
          {
            href: '/votes',
            labelKey: 'nav.votes',
            hintKey: 'nav.hint.votes',
          },
          {
            href: '/balancer',
            labelKey: 'nav.balancer',
            hintKey: 'nav.hint.balancer',
            permission: 'balancer:view',
          },
        ],
      },
      {
        labelKey: 'nav.section.requests',
        children: [
          {
            href: '/reports',
            labelKey: 'nav.reports',
            hintKey: 'nav.hint.reports',
            showsPendingReports: true,
          },
          {
            href: '/appeals',
            labelKey: 'nav.appeals',
            hintKey: 'nav.hint.appeals',
            permission: 'mod:unban',
          },
          {
            href: '/issues',
            labelKey: 'nav.issues',
            hintKey: 'nav.hint.issues',
          },
        ],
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
        href: '/events',
        labelKey: 'nav.events',
        hintKey: 'nav.hint.events',
      },
      {
        href: '/chat',
        labelKey: 'nav.chat',
        hintKey: 'nav.hint.chat',
      },
      {
        href: '/notes',
        labelKey: 'nav.notes',
        hintKey: 'nav.hint.notes',
      },
    ],
  },
  {
    labelKey: 'nav.group.audit',
    items: [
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
    labelKey: 'nav.group.settings',
    items: [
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
            permission: 'role:view',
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
            permission: 'role:edit',
          },
          {
            href: '/settings/alt-detection',
            labelKey: 'nav.altDetection',
            hintKey: 'nav.hint.altDetection',
            permission: 'player:view_ips',
          },
          {
            href: '/settings/whitelist',
            labelKey: 'nav.whitelist',
            hintKey: 'nav.hint.whitelist',
            permission: 'whitelist:view',
          },
          {
            href: '/settings/clan-guard',
            labelKey: 'nav.clanGuard',
            hintKey: 'nav.hint.clanGuard',
          },
          {
            href: '/settings/ban-sources',
            labelKey: 'nav.banSources',
            hintKey: 'nav.hint.banSources',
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
            permission: 'role:edit',
          },
          {
            href: '/settings/economy',
            labelKey: 'nav.economy',
            hintKey: 'nav.hint.economy',
          },
          {
            href: '/settings/message-templates',
            labelKey: 'nav.messageTemplates',
            hintKey: 'nav.hint.messageTemplates',
            permission: 'role:edit',
          },
          {
            href: '/settings/seed-notifications',
            labelKey: 'nav.seedNotifications',
            hintKey: 'nav.hint.seedNotifications',
            // The page lists servers through GET /api/v1/servers, which needs server:view.
            permission: 'server:view',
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
          {
            href: '/settings/integrations/media',
            labelKey: 'nav.mediaPublishing',
            hintKey: 'nav.hint.mediaPublishing',
            permission: 'integration:manage',
          },
        ],
      },
    ],
  },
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
    ...(children ? { children: children.map(resolveItem) } : {}),
  };
}

/** The navigation tree with its Russian texts filled in from the dictionary. */
export const NAV_GROUPS: NavGroup[] = RAW_NAV_GROUPS.map((group) => ({
  ...(group.labelKey ? { labelKey: group.labelKey, label: ru[group.labelKey] } : {}),
  items: group.items.map(resolveItem),
}));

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
 * @param groups Navigation tree; defaults to {@link NAV_GROUPS}.
 * @returns The owning group's `label`, `undefined` for the unlabeled bar links
 *   (which are matched by href instead), or `null` when nothing matches.
 */
export function activeNavGroupLabel(
  pathname: string,
  groups: NavGroup[] = NAV_GROUPS,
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
