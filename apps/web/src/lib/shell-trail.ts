/**
 * Header breadcrumb for the dashboard shell.
 *
 * The trail follows the navigation tree: a section, the column it sits in,
 * then the page. A server page (`/servers/:id/...`) replaces the page crumb
 * with the server switcher and the server section (Обзор, Конфиги, …).
 */

import type { TranslationKey } from '@/i18n/translate';
import { t } from '@/i18n/translate';
import { isNavHrefActive, NAV_GROUPS, type NavGroup } from '@/lib/nav';

/**
 * Section roots that are real pages. Other groups are labels only: linking
 * «Инструменты» at the first child would pretend statistics is the section.
 */
const GROUP_ROOT: Partial<Record<string, string>> = {
  'nav.group.servers': '/servers',
  'nav.group.settings': '/settings',
};

/** First path segment under `/servers/:id`, or `''` for the overview. */
const SERVER_SECTION_LABEL: Record<string, TranslationKey> = {
  '': 'nav.server.overview',
  configs: 'nav.server.configs',
  schedule: 'nav.server.schedule',
  events: 'nav.server.events',
  'combat-log': 'nav.server.combatLog',
  monitoring: 'nav.server.monitoring',
  settings: 'nav.server.settings',
};

const RESERVED_SERVER_SEGMENTS = new Set(['new', 'archive']);

export interface ShellCrumb {
  label: string;
  /** Omitted for the open page and for a column that has no page of its own. */
  href?: string;
}

export interface ShellTrail {
  /** Crumbs before the server switcher. */
  leading: ShellCrumb[];
  /** Crumbs after the server switcher. The last one is the open page. */
  trailing: ShellCrumb[];
  /** Server whose page is open, when the path is `/servers/:id`. */
  serverId: string | null;
}

/** Whether the header should offer the server switcher on `pathname`. */
export function inServerContext(pathname: string): boolean {
  return serverIdFromPath(pathname) !== null;
}

/**
 * Id of the server page, or `null` for the list, the create form and the archive.
 * Those three share the `/servers` prefix but are not a server.
 */
export function serverIdFromPath(pathname: string): string | null {
  const match = /^\/servers\/([^/]+)/.exec(pathname);
  const segment = match?.[1];
  if (!segment || RESERVED_SERVER_SEGMENTS.has(segment)) return null;
  return segment;
}

interface NavMatch {
  groupLabel?: string;
  groupLabelKey?: string;
  columnLabel?: string;
  itemLabel: string;
  itemHref: string;
}

function matchNav(pathname: string, groups: readonly NavGroup[]): NavMatch | null {
  let best: (NavMatch & { length: number }) | null = null;

  for (const group of groups) {
    for (const item of group.items) {
      const columns = item.children
        ? item.children.map((child) => ({ column: item.label, child }))
        : [{ column: undefined as string | undefined, child: item }];
      for (const { column, child } of columns) {
        if (!child.href || !isNavHrefActive(pathname, child.href)) continue;
        if (best && child.href.length <= best.length) continue;
        best = {
          groupLabel: group.label,
          groupLabelKey: group.labelKey,
          columnLabel: column,
          itemLabel: child.label,
          itemHref: child.href,
          length: child.href.length,
        };
      }
    }
  }

  return best;
}

function sectionLabel(pathname: string, serverId: string): string | null {
  const rest = pathname.slice(`/servers/${serverId}`.length);
  const segment = rest.split('/').filter(Boolean)[0] ?? '';
  const key = SERVER_SECTION_LABEL[segment];
  return key ? t(key) : null;
}

/**
 * Breadcrumb for `pathname`. `groups` is the same tree the sidebar renders.
 */
export function shellTrail(pathname: string, groups: readonly NavGroup[] = NAV_GROUPS): ShellTrail {
  const serverId = serverIdFromPath(pathname);
  if (serverId) {
    const servers = groups.find((group) => group.labelKey === 'nav.group.servers');
    const section = sectionLabel(pathname, serverId);
    return {
      leading: [{ label: servers?.label ?? t('nav.group.servers'), href: '/servers' }],
      trailing: section ? [{ label: section }] : [],
      serverId,
    };
  }

  if (pathname === '/settings') {
    const settings = groups.find((group) => group.labelKey === 'nav.group.settings');
    return {
      leading: [{ label: settings?.label ?? t('nav.group.settings') }],
      trailing: [],
      serverId: null,
    };
  }

  const match = matchNav(pathname, groups);
  if (!match) return { leading: [], trailing: [], serverId: null };

  const leading: ShellCrumb[] = [];
  if (match.groupLabel) {
    const root = match.groupLabelKey ? GROUP_ROOT[match.groupLabelKey] : undefined;
    leading.push({
      label: match.groupLabel,
      ...(root && root !== pathname ? { href: root } : {}),
    });
  }
  if (match.columnLabel && match.columnLabel !== match.itemLabel) {
    leading.push({ label: match.columnLabel });
  }
  leading.push({
    label: match.itemLabel,
    ...(pathname === match.itemHref ? {} : { href: match.itemHref }),
  });
  return { leading, trailing: [], serverId: null };
}
