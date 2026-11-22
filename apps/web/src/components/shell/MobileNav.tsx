'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { logout } from '@/components/LogoutButton';
import { Avatar, AvatarFallback } from '@/components/shadcn/avatar';
import { Sheet, SheetContent, SheetTitle } from '@/components/shadcn/sheet';
import {
  ChatIcon,
  ChevronRightIcon,
  DashboardIcon,
  LogoutIcon,
  MenuIcon,
  MoonIcon,
  SearchIcon,
  ServerIcon,
  SunIcon,
  UsersIcon,
} from '@/components/ui/icons';
import { navPageIcon } from '@/components/ui/nav-icons';
import { t } from '@/i18n/translate';
import { openCommandPalette } from '@/lib/commandPalette';
import { isNavHrefActive, type NavGroup, type NavItem, visibleNavGroups } from '@/lib/nav';
import { serverIdFromPath } from '@/lib/shell-trail';
import { useCachedResource } from '@/lib/use-polled-resource';
import { useJournalsOpen } from './journals-open';
import { useShellState } from './shell-state';

/** Height of the bottom bar without the safe area; the page reserves it through `--bottom-nav-h`. */
export const BOTTOM_NAV_HEIGHT = '56px';

/**
 * The global bottom bar is for the panel's own pages. On the server overview the server's tabs
 * «Игроки · Чат · Карта» take its place (spec §3.3). The server's other sections (settings,
 * events, configs…) have no bottom tabs of their own, so they keep the global bar rather than
 * leave the phone without any bottom navigation.
 */
export function showsBottomNav(pathname: string): boolean {
  const serverId = serverIdFromPath(pathname);
  if (serverId === null) return true;
  return pathname.replace(/\/+$/, '') !== `/servers/${serverId}`;
}

const QUICK: ReadonlyArray<{
  href: string;
  labelKey: 'nav.dashboard' | 'nav.group.servers' | 'nav.allPlayers' | 'nav.chat';
  icon: typeof DashboardIcon;
  permission?: string;
}> = [
  { href: '/dashboard', labelKey: 'nav.dashboard', icon: DashboardIcon },
  { href: '/servers', labelKey: 'nav.group.servers', icon: ServerIcon, permission: 'server:view' },
  { href: '/all-players', labelKey: 'nav.allPlayers', icon: UsersIcon },
  { href: '/chat', labelKey: 'nav.chat', icon: ChatIcon },
];

const ITEM =
  'relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] no-underline outline-none focus-visible:bg-sidebar-accent';

/**
 * Mobile bottom navigation (spec §3.3): Панель · Серверы · Игроки · Чат · Ещё. The open item is
 * accent with a 2px line on top; «Ещё» opens the full tree.
 */
/** Заявки whitelist для точки на «Ещё» — раз в две минуты, не чаще. */
const PENDING_POLL_MS = 120_000;

export function BottomNav({ permissions }: { permissions: readonly string[] }) {
  const pathname = usePathname() ?? '';
  const { moreOpen, setMoreOpen } = useShellState();
  const quick = QUICK.filter((item) => !item.permission || permissions.includes(item.permission));
  const anyQuickActive = quick.some((item) => isNavHrefActive(pathname, item.href));
  // Точка на «Ещё», пока есть необработанные заявки whitelist (§3.3); счётчик берётся из того же
  // списка заявок, что и на странице whitelist, одной записью.
  const pending = useCachedResource<{ total?: number }>(
    permissions.includes('whitelist:view')
      ? '/api/v1/whitelist/applications?status=pending&page=1&page_size=1'
      : null,
    { intervalMs: PENDING_POLL_MS },
  );
  const hasPending = (pending.data?.total ?? 0) > 0;

  return (
    <nav
      aria-label={t('nav.bottomNav')}
      data-slot="bottom-nav"
      className="fixed inset-x-0 bottom-0 z-40 flex h-[calc(var(--bottom-nav-h)+env(safe-area-inset-bottom))] border-t border-sidebar-border bg-sidebar pb-[env(safe-area-inset-bottom)]"
    >
      {quick.map(({ href, labelKey, icon: Icon }) => {
        const active = isNavHrefActive(pathname, href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={`${ITEM} ${active ? 'text-accent' : 'text-sidebar-foreground/70'}`}
          >
            {active && (
              <span aria-hidden className="absolute inset-x-4 top-0 h-0.5 rounded-b bg-accent" />
            )}
            <Icon aria-hidden className="size-5" />
            <span className="truncate">{t(labelKey)}</span>
          </Link>
        );
      })}
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
        onClick={() => setMoreOpen(true)}
        className={`${ITEM} ${!anyQuickActive || moreOpen ? 'text-accent' : 'text-sidebar-foreground/70'}`}
      >
        {!anyQuickActive && !moreOpen && (
          <span aria-hidden className="absolute inset-x-4 top-0 h-0.5 rounded-b bg-accent" />
        )}
        <span className="relative">
          <MenuIcon aria-hidden className="size-5" />
          {hasPending ? (
            <span
              data-slot="more-dot"
              aria-hidden
              className="absolute -top-0.5 -right-1 size-2 rounded-full bg-accent ring-2 ring-sidebar"
            />
          ) : null}
        </span>
        <span>{t('nav.more')}</span>
        {hasPending ? <span className="sr-only">: есть заявки whitelist</span> : null}
      </button>
    </nav>
  );
}

function MoreLink({ item, pathname }: { item: NavItem; pathname: string }) {
  const active = isNavHrefActive(pathname, item.href);
  return (
    <Link
      href={item.href ?? '#'}
      aria-current={active ? 'page' : undefined}
      className={`flex h-10 min-w-0 items-center gap-2.5 rounded-md px-2 text-sm no-underline ${
        active
          ? 'bg-sidebar-accent text-sidebar-accent-foreground shadow-[inset_2px_0_0_var(--color-accent)]'
          : 'text-sidebar-foreground hover:bg-sidebar-accent'
      }`}
    >
      {navPageIcon(item.href, 'size-4 shrink-0', false)}
      <span className="truncate">{item.labelKey ? t(item.labelKey) : item.label}</span>
    </Link>
  );
}

function MoreGroup({ group, pathname }: { group: NavGroup; pathname: string }) {
  const active = group.items.some((item) => isNavHrefActive(pathname, item.href));
  const [open, setOpen] = useJournalsOpen(active);
  const label = group.labelKey ? t(group.labelKey) : group.label;
  const links = (
    <div className="grid grid-cols-2 gap-x-2">
      {group.items.map((item) => (
        <MoreLink key={item.href ?? item.label} item={item} pathname={pathname} />
      ))}
    </div>
  );
  if (!group.collapsible) {
    return (
      <section className="space-y-1">
        {label && (
          <h3 className="px-2 text-[11px] font-medium tracking-wider text-ink-4 uppercase">
            {label}
          </h3>
        )}
        {links}
      </section>
    );
  }
  return (
    <section className="space-y-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex h-8 w-full items-center justify-between px-2 text-[11px] font-medium tracking-wider text-ink-4 uppercase"
      >
        {label}
        <ChevronRightIcon
          aria-hidden
          className={`size-3.5 transition-transform ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && links}
    </section>
  );
}

/**
 * «Ещё» (spec §3.3, mockup nav-mobile.png): a bottom sheet at 90% height with search on top, the
 * sidebar tree in two columns of 40px rows, «Журналы» folded, and the account, the theme switch and
 * «Выйти» at the bottom.
 */
export function MoreSheet({
  groups,
  permissions,
  displayName,
}: {
  groups: NavGroup[];
  permissions: readonly string[];
  displayName: string;
}) {
  const pathname = usePathname() ?? '';
  const { moreOpen, setMoreOpen, theme, toggleTheme } = useShellState();
  const seenPath = useRef(pathname);

  // A client navigation does not unmount the sheet: close it once the route changes.
  useEffect(() => {
    if (seenPath.current === pathname) return;
    seenPath.current = pathname;
    setMoreOpen(false);
  }, [pathname, setMoreOpen]);

  const visible = visibleNavGroups(groups, permissions).filter((group) => group.label);
  const close = () => setMoreOpen(false);

  return (
    <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        data-slot="more-sheet"
        className="h-[90dvh] gap-0 rounded-t-xl bg-sidebar p-0 text-sidebar-foreground"
      >
        <SheetTitle className="sr-only">{t('nav.more')}</SheetTitle>
        <div aria-hidden className="mx-auto mt-2 h-1 w-10 rounded-full bg-sidebar-border" />
        <div className="px-4 pt-3 pb-2">
          <button
            type="button"
            onClick={() => {
              close();
              openCommandPalette();
            }}
            className="flex h-10 w-full items-center gap-2 rounded-md border border-line-2 bg-bg px-3 text-left text-sm text-ink-3"
          >
            <SearchIcon aria-hidden className="size-4" />
            {t('nav.moreSearch')}
          </button>
        </div>
        <nav
          aria-label={t('nav.mainNav')}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-4"
        >
          {visible.map((group) => (
            <MoreGroup key={group.label} group={group} pathname={pathname} />
          ))}
        </nav>
        <footer className="flex items-center gap-3 border-t border-sidebar-border px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          <Avatar>
            <AvatarFallback>{displayName.slice(0, 1).toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{displayName}</p>
            <p className="flex flex-wrap gap-x-1 text-xs text-ink-3">
              <Link href="/settings/account" className="text-ink-3 no-underline" onClick={close}>
                {t('nav.account')}
              </Link>
              <span aria-hidden>·</span>
              <Link href="/settings/tokens" className="text-ink-3 no-underline" onClick={close}>
                {t('nav.tokens')}
              </Link>
              <span aria-hidden>·</span>
              <Link href="/me" className="text-ink-3 no-underline" onClick={close}>
                {t('nav.myVip')}
              </Link>
            </p>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={t(theme === 'dark' ? 'nav.theme.light' : 'nav.theme.dark')}
            title={t(theme === 'dark' ? 'nav.theme.light' : 'nav.theme.dark')}
            className="grid size-10 place-items-center rounded-md border border-line-2"
          >
            {theme === 'dark' ? (
              <MoonIcon aria-hidden className="size-4" />
            ) : (
              <SunIcon aria-hidden className="size-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            aria-label={t('nav.logout')}
            title={t('nav.logout')}
            className="grid size-10 place-items-center rounded-md border border-line-2"
          >
            <LogoutIcon aria-hidden className="size-4" />
          </button>
        </footer>
      </SheetContent>
    </Sheet>
  );
}
