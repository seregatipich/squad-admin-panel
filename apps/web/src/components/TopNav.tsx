'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { logout } from '@/components/LogoutButton';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import { ChevronDownIcon, KeyIcon, LogoutIcon, SearchIcon, UserIcon } from '@/components/ui/icons';
import { Menu, type MenuItem } from '@/components/ui/Menu';
import { navGroupIcon, navPageIcon } from '@/components/ui/nav-icons';
import { t } from '@/i18n/translate';
import { openCommandPalette } from '@/lib/commandPalette';
import { activeNavGroupLabel, isNavHrefActive, type NavGroup, type NavItem } from '@/lib/nav';
import { fitNavEntries } from '@/lib/nav-overflow';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';
import styles from './TopNav.module.css';

/** Filters an item's own gates, and — for a menu column — its children's too. */
function visibleFor(item: NavItem, permissions: string[], economyEnabled: boolean): NavItem | null {
  const allowed =
    (!item.permission || permissions.includes(item.permission)) &&
    (!item.requiresEconomy || economyEnabled);
  if (!allowed) return null;
  if (!item.children) return item;
  const children = item.children
    .map((child) => visibleFor(child, permissions, economyEnabled))
    .filter((child): child is NavItem => child !== null);
  return children.length > 0 ? { ...item, children } : null;
}

/**
 * Quiet period before a report event refetches the count. Bulk-resolve emits
 * one `report.updated` per report, so N resolved reports must cost one
 * request per tab rather than N.
 */
const PENDING_REPORTS_DEBOUNCE_MS = 400;

/**
 * Number of reports still awaiting moderation. Fetched once on mount and
 * refreshed after a burst of `report.created`/`report.updated` live-bus
 * events settles, so the badge tracks the queue without polling. Each request
 * aborts the one before it, so an older response can never overwrite a newer
 * count.
 */
function usePendingReportsCount(): number {
  // A failed refresh keeps the last count instead of claiming an empty queue.
  const { data, refresh } = useApiResource<{ total?: number }>(
    '/api/v1/reports?status=pending&page=1&page_size=1',
  );
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleRefresh = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void refresh();
    }, PENDING_REPORTS_DEBOUNCE_MS);
  }, [refresh]);

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );
  useLiveSubscription('report.created', scheduleRefresh);
  useLiveSubscription('report.updated', scheduleRefresh);

  return data?.total ?? 0;
}

/** Whether any page inside `group` carries the pending-reports badge. */
function groupShowsPendingReports(group: NavGroup): boolean {
  return group.items.some(
    (item) => item.showsPendingReports || item.children?.some((c) => c.showsPendingReports),
  );
}

function PendingBadge({ count, label }: { count: number; label: string }) {
  return (
    <span
      title={label}
      className="rounded-sm bg-warn px-1.5 py-px font-mono text-2xs font-semibold leading-none text-bg"
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** Class of a bar entry in the mockup style; the current section gets the green frame. */
function navClass(active: boolean): string {
  return active ? `${styles.nv} ${styles.nvOn}` : (styles.nv ?? '');
}

/** The dropdown cue drawn after a menu trigger's label (bare triggers draw none themselves). */
function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ChevronDownIcon className={styles.chev} />
    </>
  );
}

/** Context every nav item needs to become a menu item. */
interface ItemContext {
  pathname: string;
  pendingReports: number;
}

function toMenuLink(item: NavItem, ctx: ItemContext): MenuItem {
  const label = item.labelKey ? t(item.labelKey) : item.label;
  return {
    kind: 'link',
    href: item.href ?? '#',
    label,
    hint: item.hintKey ? t(item.hintKey) : undefined,
    icon: navPageIcon(item.href),
    active: isNavHrefActive(ctx.pathname, item.href),
    badge:
      item.showsPendingReports && ctx.pendingReports > 0 ? (
        <PendingBadge
          count={ctx.pendingReports}
          label={t('nav.pendingReports', { count: ctx.pendingReports })}
        />
      ) : undefined,
  };
}

/** A nav item is either a page (one menu item) or a column of pages (a group). */
function toMenuItems(items: NavItem[], ctx: ItemContext): MenuItem[] {
  return items.map((item) =>
    item.children
      ? {
          kind: 'group' as const,
          label: item.labelKey ? t(item.labelKey) : item.label,
          items: item.children.map((child) => toMenuLink(child, ctx)),
        }
      : toMenuLink(item, ctx),
  );
}

/**
 * Сколько пунктов панели помещается в её ширину.
 *
 * Ширины пунктов кэшируются при полном рендере: уехавшие в «Ещё» измерить уже нельзя.
 * Кэш сбрасывается при смене `measureKey`.
 *
 * @param count Сколько всего пунктов в панели.
 * @param measureKey Описание содержимого пунктов, от которого зависят их ширины.
 * @returns Ссылки на полосу и кнопку «Ещё» плюс число помещающихся пунктов.
 */
function useNavOverflow(count: number, measureKey: string) {
  const rowRef = useRef<HTMLUListElement>(null);
  const moreRef = useRef<HTMLLIElement>(null);
  const widthsRef = useRef<number[]>([]);
  const [visibleCount, setVisibleCount] = useState(count);
  // Замер идёт в два кадра: в фазе `measure` в полосе стоят все пункты, иначе их ширину не снять.
  // Фаза возвращается при каждой смене содержимого, иначе кэш устареет (счётчик жалоб приезжает позже).
  const [phase, setPhase] = useState<'measure' | 'settled'>('measure');

  // biome-ignore lint/correctness/useExhaustiveDependencies: measureKey — и есть описание содержимого, от которого зависят ширины
  useLayoutEffect(() => {
    widthsRef.current = [];
    setVisibleCount(count);
    setPhase('measure');
  }, [measureKey, count]);

  // Слой вёрстки, а не эффект после отрисовки: иначе на узком окне панель
  // успевает мигнуть развёрнутой.
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;

    const fitFromCache = () => {
      if (widthsRef.current.length !== count) return;
      const more = moreRef.current;
      const moreWidth = more && more.offsetWidth > 0 ? more.offsetWidth + GAP_PX : MORE_FALLBACK_PX;
      setVisibleCount(fitNavEntries(widthsRef.current, row.clientWidth, moreWidth));
    };

    if (phase === 'measure') {
      const items = [...row.children].filter((el) => el !== moreRef.current);
      if (items.length !== count) return;
      widthsRef.current = items.map((el) => (el as HTMLElement).offsetWidth + GAP_PX);
      fitFromCache();
      setPhase('settled');
      return;
    }

    fitFromCache();
    // Ширина окна меняет только доступное место, но не сами пункты, поэтому
    // здесь достаточно пересчёта по кэшу.
    const observer = new ResizeObserver(fitFromCache);
    observer.observe(row);
    return () => observer.disconnect();
  }, [count, phase]);

  return { rowRef, moreRef, visibleCount };
}

/** Ключ состояния открытого меню для кнопки «Ещё». */
const OVERFLOW_KEY = '\u0000overflow';

/** Зазор между пунктами (`gap-1`), который измерение обязано учесть. */
const GAP_PX = 4;

/** Ширина кнопки «Ещё» до того, как она впервые отрисована. */
const MORE_FALLBACK_PX = 84;

type BarEntry =
  | { kind: 'link'; key: string; item: NavItem }
  | { kind: 'menu'; key: string; label: string; groupLabel: string; items: NavItem[] };

function flattenEntryPages(items: NavItem[]): NavItem[] {
  return items.flatMap((item) => item.children ?? [item]);
}

/**
 * Пункты, не поместившиеся в полосу, — как содержимое меню «Ещё».
 * Каждый уехавший раздел — секция со своим именем; колонки мега-меню разворачиваются в один список.
 */
function toOverflowItems(entries: BarEntry[], ctx: ItemContext): MenuItem[] {
  return entries.map((entry) =>
    entry.kind === 'link'
      ? toMenuLink(entry.item, ctx)
      : {
          kind: 'group' as const,
          label: entry.label,
          items: flattenEntryPages(entry.items).map((item) => toMenuLink(item, ctx)),
        },
  );
}

/**
 * The panel's global navigation: a sticky top bar with dropdown menus.
 *
 * There is no left sidebar: on a panel of wide tables a fixed link column is the most expensive
 * real estate on the screen.
 *
 * Menus are {@link Menu}, so each one is a real `role="menu"`: arrow keys walk
 * it, Home/End jump to its ends, a typed letter finds an item, Escape closes it
 * and returns focus to the trigger. They open on click rather than hover, so a
 * pointer crossing the bar on its way somewhere else never covers the page.
 */
export function TopNav({
  permissions,
  displayName,
  groups,
  economyEnabled = false,
}: {
  permissions: string[];
  displayName: string;
  /** Navigation tree; the layout passes the panel's own {@link NAV_GROUPS}. */
  groups: NavGroup[];
  /** Items with `requiresEconomy` are hidden while false. */
  economyEnabled?: boolean;
}) {
  const pathname = usePathname() ?? '';
  const pendingReports = usePendingReportsCount();
  const [open, setOpen] = useState<string | null>(null);
  const [lastPath, setLastPath] = useState(pathname);
  const activeGroup = activeNavGroupLabel(pathname, groups);
  const ctx: ItemContext = { pathname, pendingReports };

  // Navigating closes whatever menu was open. Adjusted during render rather
  // than in an effect, so the menu never paints once on the new page.
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setOpen(null);
  }

  // Полоса строится из данных, а не отрисовывается на месте: чтобы решить, что
  // не помещается, нужен список пунктов до того, как хоть один из них отрисован.
  const entries: BarEntry[] = groups.flatMap<BarEntry>((group, groupIndex) => {
    const visible = group.items
      .map((item) => visibleFor(item, permissions, economyEnabled))
      .filter((item): item is NavItem => item !== null);
    if (visible.length === 0) return [];

    // У безымянной группы своего меню нет — её пункты стоят в полосе прямыми
    // ссылками (сегодня такая одна, «Дашборд»).
    if (!group.label) {
      return visible.map((item) => ({ kind: 'link' as const, key: item.href ?? '', item }));
    }
    return [
      {
        kind: 'menu' as const,
        key: group.label ?? `group-${groupIndex}`,
        label: group.labelKey ? t(group.labelKey) : group.label,
        groupLabel: group.label,
        items: visible,
      },
    ];
  });

  // Ключ описывает всё, от чего зависят ширины пунктов: их набор, язык
  // подписей и наличие счётчика, который приезжает отдельным запросом.
  const measureKey = `${entries.map((e) => e.key).join('|')}|${t('nav.more')}|${pendingReports > 0}`;
  const { rowRef, moreRef, visibleCount } = useNavOverflow(entries.length, measureKey);
  const inBar = entries.slice(0, visibleCount);
  const overflowed = entries.slice(visibleCount);
  const overflowHasBadge =
    pendingReports > 0 &&
    overflowed.some(
      (entry) =>
        entry.kind === 'menu' &&
        groupShowsPendingReports({ label: entry.groupLabel, items: entry.items }),
    );
  const overflowHasActive = overflowed.some(
    (entry) =>
      (entry.kind === 'menu' && activeGroup === entry.groupLabel) ||
      (entry.kind === 'link' && isNavHrefActive(pathname, entry.item.href)),
  );

  return (
    <nav aria-label={t('nav.mainNav')} className={styles.bar}>
      <div className={styles.inner}>
        {/* Прокрутки здесь нет намеренно: пункт, уехавший за край, недостижим,
            и единственным намёком на него служила полоска прокрутки. Всё, что
            не поместилось, уходит в меню «Ещё» ниже. */}
        <ul ref={rowRef} className={styles.row}>
          {inBar.map((entry) =>
            entry.kind === 'link' ? (
              <li key={entry.key}>
                <Link
                  href={entry.item.href ?? '#'}
                  aria-current={isNavHrefActive(pathname, entry.item.href) ? 'page' : undefined}
                  className={navClass(isNavHrefActive(pathname, entry.item.href))}
                >
                  {navPageIcon(entry.item.href)}
                  {entry.item.labelKey ? t(entry.item.labelKey) : entry.item.label}
                </Link>
              </li>
            ) : (
              // Once a menu is open, pointing at a neighbouring section opens that one instead,
              // as in a menu bar; with every panel closed the pointer opens nothing.
              <li
                key={entry.key}
                onMouseEnter={() => {
                  if (open !== null && open !== entry.groupLabel) setOpen(entry.groupLabel);
                }}
              >
                <Menu
                  trigger={{
                    label: <MenuLabel>{entry.label}</MenuLabel>,
                    icon: navGroupIcon(entry.groupLabel),
                    active: activeGroup === entry.groupLabel,
                    className: navClass(
                      activeGroup === entry.groupLabel || open === entry.groupLabel,
                    ),
                    badge:
                      open !== entry.groupLabel &&
                      pendingReports > 0 &&
                      groupShowsPendingReports({ label: entry.groupLabel, items: entry.items }) ? (
                        <PendingBadge
                          count={pendingReports}
                          label={t('nav.pendingReports', { count: pendingReports })}
                        />
                      ) : undefined,
                  }}
                  items={toMenuItems(entry.items, ctx)}
                  open={open === entry.groupLabel}
                  onOpenChange={(next) => setOpen(next ? entry.groupLabel : null)}
                  columns={entry.items.filter((item) => item.children).length > 1 ? 2 : 1}
                />
              </li>
            ),
          )}

          {/* Кнопка остаётся в разметке и когда пуста: измерение опирается на
              её ширину, а исчезающая кнопка меняла бы ширину полосы и гоняла
              раскладку туда-обратно на граничных размерах окна. */}
          <li
            ref={moreRef}
            className={overflowed.length === 0 ? 'invisible w-0 overflow-hidden' : ''}
            onMouseEnter={() => {
              if (overflowed.length > 0 && open !== null && open !== OVERFLOW_KEY) {
                setOpen(OVERFLOW_KEY);
              }
            }}
          >
            <Menu
              align="end"
              trigger={{
                label: <MenuLabel>{t('nav.more')}</MenuLabel>,
                active: overflowHasActive,
                className: navClass(overflowHasActive || open === OVERFLOW_KEY),
                badge: overflowHasBadge ? (
                  <PendingBadge
                    count={pendingReports}
                    label={t('nav.pendingReports', { count: pendingReports })}
                  />
                ) : undefined,
              }}
              items={toOverflowItems(overflowed, ctx)}
              open={open === OVERFLOW_KEY}
              onOpenChange={(next) => setOpen(next ? OVERFLOW_KEY : null)}
              columns={overflowed.length > 2 ? 2 : 1}
            />
          </li>
        </ul>

        <div className={styles.tools}>
          <button
            type="button"
            onClick={openCommandPalette}
            aria-label={t('nav.search')}
            className={`${styles.nv} ${styles.search}`}
          >
            <span className={styles.searchLabel}>
              <SearchIcon />
              <span>{t('nav.search')}</span>
            </span>
            <kbd className={styles.kbd}>⌘K</kbd>
          </button>

          <UserMenu displayName={displayName} />
        </div>
      </div>
    </nav>
  );
}

/* Цвет аватара выбирается по имени: у одного человека он всегда одинаковый, у разных — разный.
   Классы перечислены текстом: Tailwind не видит собираемые в рантайме. */
const AVATAR_COLORS = [
  'bg-indigo-500',
  'bg-teal-500',
  'bg-purple-500',
  'bg-pink-500',
  'bg-amber-400',
  'bg-emerald-400',
  'bg-sky-400',
] as const;

function avatarColor(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length] ?? AVATAR_COLORS[0];
}

function UserMenu({ displayName }: { displayName: string }) {
  const [open, setOpen] = useState(false);

  return (
    <Menu
      align="end"
      open={open}
      onOpenChange={setOpen}
      trigger={{
        // The visible text is the user's name; WCAG 2.5.3 wants it inside the accessible name.
        ariaLabel: `${t('nav.userMenu')}: ${displayName}`,
        className: navClass(open),
        label: (
          <>
            <span aria-hidden className={`${styles.avatar} ${avatarColor(displayName)}`}>
              {displayName.slice(0, 1).toUpperCase()}
            </span>
            <span className={styles.userName}>{displayName}</span>
            <ChevronDownIcon className={styles.chev} />
          </>
        ),
      }}
      items={[
        {
          kind: 'link',
          href: '/settings/account',
          label: t('nav.profile'),
          icon: <UserIcon className="size-4 text-emerald-300" />,
        },
        {
          kind: 'link',
          href: '/settings/tokens',
          label: t('nav.tokens'),
          icon: <KeyIcon className="size-4 text-amber-300" />,
        },
        { kind: 'separator' },
        {
          kind: 'action',
          label: t('nav.logout'),
          icon: <LogoutIcon className="size-4 text-crit-ink" />,
          onSelect: () => void logout(),
        },
      ]}
    />
  );
}
