'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { type CSSProperties, Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { logout } from '@/components/LogoutButton';
import { ServerBar } from '@/components/ServerBar';
import { Avatar, AvatarFallback } from '@/components/shadcn/avatar';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/shadcn/breadcrumb';
import { Button } from '@/components/shadcn/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/shadcn/collapsible';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from '@/components/shadcn/sidebar';
import { TooltipProvider } from '@/components/shadcn/tooltip';
import { IconButton } from '@/components/ui/Button';
import {
  ChevronRightIcon,
  ChevronUpIcon,
  CrownIcon,
  KeyIcon,
  LogoutIcon,
  MenuIcon,
  MoonIcon,
  PlusIcon,
  SearchIcon,
  SunIcon,
  UserIcon,
} from '@/components/ui/icons';
import { navGroupIcon, navPageIcon, navSectionIcon } from '@/components/ui/nav-icons';
import { t } from '@/i18n/translate';
import { openCommandPalette } from '@/lib/commandPalette';
import { useDetailCrumbLabel } from '@/lib/detail-crumb';
import {
  isNavHrefActive,
  NAV_EXTRA,
  type NavGroup,
  type NavItem,
  visibleNavGroups,
} from '@/lib/nav';
import { shellHeaderHeight } from '@/lib/shell-layout';
import { type ShellCrumb, shellTrail } from '@/lib/shell-trail';
import { persistSidebarOpen } from '@/lib/sidebar-state';
import type { PanelTheme } from '@/lib/theme';
import { SidebarServerSwitcher } from './SidebarServerSwitcher';
import { useJournalsOpen } from './shell/journals-open';
import { BOTTOM_NAV_HEIGHT, BottomNav, MoreSheet, showsBottomNav } from './shell/MobileNav';
import { ShellStateProvider, useShellState } from './shell/shell-state';

function itemLabel(item: NavItem): string {
  return item.labelKey ? t(item.labelKey) : item.label;
}

/**
 * A shorter sibling must not light up next to a longer one: `/servers` is the
 * parent of `/servers/:id`, but `/servers/new` is its own page.
 */
function isCurrentPage(
  pathname: string,
  href: string | undefined,
  hrefs: readonly string[],
): boolean {
  if (!isNavHrefActive(pathname, href) || href === undefined) return false;
  return !hrefs.some(
    (other) => other !== href && other.length > href.length && isNavHrefActive(pathname, other),
  );
}

function PageLink({
  item,
  pathname,
  hrefs,
  nested,
}: {
  item: NavItem;
  pathname: string;
  hrefs: readonly string[];
  nested?: boolean;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const label = itemLabel(item);
  const active = isCurrentPage(pathname, item.href, hrefs);
  const icon = navPageIcon(item.href, 'size-4', false);
  const link = (
    <Link
      href={item.href ?? '#'}
      aria-current={active ? 'page' : undefined}
      onClick={() => {
        if (isMobile) setOpenMobile(false);
      }}
    />
  );

  if (nested) {
    return (
      <SidebarMenuSubItem>
        <SidebarMenuSubButton render={link} isActive={active}>
          {icon}
          <span>{label}</span>
        </SidebarMenuSubButton>
      </SidebarMenuSubItem>
    );
  }

  return (
    <SidebarMenuItem>
      <SidebarMenuButton render={link} isActive={active} tooltip={label}>
        {icon}
        <span>{label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function SectionLinks({ item }: { item: NavItem }) {
  return item.children?.map((child) => (
    <DropdownMenuItem key={child.href ?? child.label} render={<Link href={child.href ?? '#'} />}>
      {navPageIcon(child.href, 'size-4', false)}
      <span>{itemLabel(child)}</span>
    </DropdownMenuItem>
  ));
}

function NestedGroup({
  item,
  pathname,
  hrefs,
  icon: iconOverride,
}: {
  item: NavItem;
  pathname: string;
  hrefs: readonly string[];
  icon?: ReactNode;
}) {
  const { state, isMobile } = useSidebar();
  const label = itemLabel(item);
  const icon = iconOverride ?? navSectionIcon(item.label, 'size-4', false);
  const sectionActive =
    item.children?.some((child) => isCurrentPage(pathname, child.href, hrefs)) ?? false;
  const [open, setOpen] = useState(sectionActive);

  useEffect(() => {
    if (sectionActive) setOpen(true);
  }, [sectionActive]);

  // Icon rail is 32px. A text-only trigger is clipped to the first letters
  // («Ста», «Па»). The icon fills the button; the pages open in a menu,
  // because the inline submenu is hidden while the rail is collapsed.
  if (state === 'collapsed' && !isMobile) {
    return (
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<SidebarMenuButton tooltip={label} isActive={sectionActive} />}
          >
            {icon}
            <span className="sr-only">{label}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start" className="min-w-48">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{label}</DropdownMenuLabel>
              <SectionLinks item={item} />
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="group/collapsible">
      <SidebarMenuItem>
        <CollapsibleTrigger render={<SidebarMenuButton tooltip={label} />}>
          {icon}
          <span>{label}</span>
          <ChevronRightIcon className="ml-auto transition-transform group-data-open/collapsible:rotate-90" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <SidebarMenuSub>
            {item.children?.map((child) => (
              <PageLink
                key={child.href ?? child.label}
                item={child}
                pathname={pathname}
                hrefs={hrefs}
                nested
              />
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>
      </SidebarMenuItem>
    </Collapsible>
  );
}

/**
 * A folded sidebar group (spec 4a: «Журналы»): closed by default, open by itself while one of its
 * pages is open, the operator's choice remembered. In the icon rail it is one icon that opens a
 * menu of its pages.
 */
function CollapsibleNavGroup({
  group,
  pathname,
  hrefs,
}: {
  group: NavGroup;
  pathname: string;
  hrefs: readonly string[];
}) {
  const { state, isMobile } = useSidebar();
  const label = group.labelKey ? t(group.labelKey) : (group.label ?? '');
  const active = group.items.some((item) => isCurrentPage(pathname, item.href, hrefs));
  const [open, setOpen] = useJournalsOpen(active);

  if (state === 'collapsed' && !isMobile) {
    return (
      <SidebarGroup>
        <SidebarGroupContent>
          <SidebarMenu>
            <NestedGroup
              item={{ label, children: group.items }}
              pathname={pathname}
              hrefs={hrefs}
              icon={navGroupIcon(group.label, 'size-4')}
            />
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="group/collapsible">
      <SidebarGroup>
        <SidebarGroupLabel
          render={<CollapsibleTrigger />}
          className="w-full cursor-pointer justify-between hover:text-sidebar-foreground"
        >
          {label}
          <ChevronRightIcon className="transition-transform group-data-open/collapsible:rotate-90" />
        </SidebarGroupLabel>
        <CollapsibleContent>
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => (
                <PageLink
                  key={item.href ?? item.label}
                  item={item}
                  pathname={pathname}
                  hrefs={hrefs}
                />
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
    </Collapsible>
  );
}

/** `[+]` beside a group label (spec §3.2: «Серверы» → «Создать сервер»). */
function GroupAction({ item, pathname }: { item: NavItem; pathname: string }) {
  const label = itemLabel(item);
  const active = isNavHrefActive(pathname, item.href);
  return (
    <SidebarGroupAction
      render={<Link href={item.href ?? '#'} />}
      aria-label={label}
      title={label}
      aria-current={active ? 'page' : undefined}
      className={active ? 'bg-sidebar-accent text-sidebar-accent-foreground' : undefined}
    >
      <PlusIcon aria-hidden />
    </SidebarGroupAction>
  );
}

function NavSections({
  groups,
  permissions,
  pathname,
}: {
  groups: NavGroup[];
  permissions: string[];
  pathname: string;
}) {
  const visible = visibleNavGroups(groups, permissions);
  const hrefs = visible.flatMap((group) => [
    ...(group.action?.href ? [group.action.href] : []),
    ...group.items.flatMap((item) =>
      item.children
        ? item.children.flatMap((child) => (child.href ? [child.href] : []))
        : item.href
          ? [item.href]
          : [],
    ),
  ]);

  return (
    <nav aria-label={t('nav.mainNav')} className="flex flex-col">
      {visible.map((group) => {
        const key = group.label ?? group.items.map((item) => item.href).join('|');
        if (group.collapsible) {
          return <CollapsibleNavGroup key={key} group={group} pathname={pathname} hrefs={hrefs} />;
        }
        return (
          <SidebarGroup key={key} className="py-1">
            {group.label ? (
              <SidebarGroupLabel>
                {group.labelKey ? t(group.labelKey) : group.label}
              </SidebarGroupLabel>
            ) : null}
            {group.action ? <GroupAction item={group.action} pathname={pathname} /> : null}
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map((item) =>
                  item.children ? (
                    <NestedGroup key={item.label} item={item} pathname={pathname} hrefs={hrefs} />
                  ) : (
                    <PageLink
                      key={item.href ?? item.label}
                      item={item}
                      pathname={pathname}
                      hrefs={hrefs}
                    />
                  ),
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        );
      })}
    </nav>
  );
}

function UserMenu({ displayName }: { displayName: string }) {
  const initial = displayName.slice(0, 1).toUpperCase();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${t('nav.userMenu')}: ${displayName}`}
        className="flex h-8 max-w-48 shrink-0 items-center gap-2 rounded-md px-1 text-left text-sm outline-none hover:bg-muted pointer-coarse:h-10 pointer-coarse:min-w-10 pointer-coarse:justify-center"
      >
        <Avatar size="sm">
          <AvatarFallback>{initial}</AvatarFallback>
        </Avatar>
        <span data-slot="shell-account-name" className="hidden max-w-36 truncate lg:inline">
          {displayName}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="bottom" align="end" className="min-w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="truncate">{displayName}</DropdownMenuLabel>
          <DropdownMenuItem render={<Link href="/settings/account" />}>
            {t('nav.profile')}
          </DropdownMenuItem>
          <DropdownMenuItem render={<Link href="/settings/tokens" />}>
            {t('nav.tokens')}
          </DropdownMenuItem>
          <DropdownMenuItem render={<Link href="/me" />}>{t('nav.myVip')}</DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void logout()}>{t('nav.logout')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Account menu in the sidebar footer (spec §3.2, mockup nav-sidebar-desktop.png): Аккаунт ·
 * API-токены · Мой VIP · Тема · Поиск · Выйти. In the icon rail only the avatar is left.
 */
function SidebarAccountMenu({ displayName }: { displayName: string }) {
  const { theme, toggleTheme } = useShellState();
  const initial = displayName.slice(0, 1).toUpperCase();
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                tooltip={displayName}
                aria-label={`${t('nav.userMenu')}: ${displayName}`}
              />
            }
          >
            <Avatar size="sm">
              <AvatarFallback>{initial}</AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1 truncate text-left text-sm">{displayName}</span>
            <ChevronUpIcon aria-hidden className="ml-auto size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="min-w-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="truncate">{displayName}</DropdownMenuLabel>
              <DropdownMenuItem render={<Link href="/settings/account" />}>
                <UserIcon aria-hidden />
                {t('nav.account')}
              </DropdownMenuItem>
              <DropdownMenuItem render={<Link href="/settings/tokens" />}>
                <KeyIcon aria-hidden />
                {t('nav.tokens')}
              </DropdownMenuItem>
              <DropdownMenuItem render={<Link href="/me" />}>
                <CrownIcon aria-hidden />
                {t('nav.myVip')}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem closeOnClick={false} onClick={toggleTheme}>
              {theme === 'dark' ? <MoonIcon aria-hidden /> : <SunIcon aria-hidden />}
              {t('nav.theme')}
              <span className="ml-auto text-xs text-muted-foreground">
                {t(theme === 'dark' ? 'nav.themeDark' : 'nav.themeLight')}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem onClick={openCommandPalette}>
              <SearchIcon aria-hidden />
              {t('nav.searchShort')}
              <span className="ml-auto font-mono text-xs text-muted-foreground">Ctrl K</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => void logout()}>
              <LogoutIcon aria-hidden />
              {t('nav.logout')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function ThemeToggle() {
  const { theme, toggleTheme } = useShellState();
  const next: PanelTheme = theme === 'dark' ? 'light' : 'dark';
  return (
    <IconButton
      icon={
        theme === 'dark' ? (
          <SunIcon aria-hidden className="size-3.5" />
        ) : (
          <MoonIcon aria-hidden className="size-3.5" />
        )
      }
      label={t(next === 'light' ? 'nav.theme.light' : 'nav.theme.dark')}
      onClick={toggleTheme}
    />
  );
}

function AppSidebar({
  permissions,
  groups,
  displayName,
}: {
  permissions: string[];
  groups: NavGroup[];
  displayName: string;
}) {
  const pathname = usePathname() ?? '';
  const { setOpenMobile } = useSidebar();
  const seenPath = useRef(pathname);

  // Client navigations do not remount the sheet. Drop it when the route
  // changes, including a transition that did not start from a sidebar link.
  useEffect(() => {
    if (seenPath.current === pathname) return;
    seenPath.current = pathname;
    setOpenMobile(false);
  }, [pathname, setOpenMobile]);

  return (
    <Sidebar collapsible="icon">
      {/* Видимый переключатель вместо одного Ctrl+B и невидимой рейки (§2.A, ревью W2). */}
      <div
        data-slot="sidebar-toggle"
        className="hidden justify-end p-2 pb-0 md:flex group-data-[collapsible=icon]:justify-center"
      >
        <SidebarTrigger
          title={`${t('nav.toggleSidebar')} (Ctrl+B)`}
          aria-label={t('nav.toggleSidebar')}
          className="text-sidebar-foreground/70"
        />
      </div>
      <SidebarServerSwitcher permissions={permissions} />
      <SidebarContent>
        <NavSections groups={groups} permissions={permissions} pathname={pathname} />
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        <SidebarAccountMenu displayName={displayName} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

function Slash() {
  return <BreadcrumbSeparator>/</BreadcrumbSeparator>;
}

function Crumb({ crumb, page }: { crumb: ShellCrumb; page: boolean }) {
  return (
    <BreadcrumbItem className={page ? 'min-w-0 max-w-56 shrink-0' : 'min-w-0 max-w-56 shrink'}>
      {crumb.href ? (
        <BreadcrumbLink
          className="truncate pointer-coarse:-my-2.5 pointer-coarse:py-2.5"
          render={<Link href={crumb.href} />}
        >
          {crumb.label}
        </BreadcrumbLink>
      ) : page ? (
        <BreadcrumbPage className="truncate">{crumb.label}</BreadcrumbPage>
      ) : (
        <span className="truncate text-sm font-normal">{crumb.label}</span>
      )}
    </BreadcrumbItem>
  );
}

function Crumbs({ crumbs, pageAtEnd }: { crumbs: ShellCrumb[]; pageAtEnd: boolean }) {
  return crumbs.map((crumb, index) => (
    <Fragment key={`${crumb.label}-${index}`}>
      {index > 0 ? <Slash /> : null}
      <Crumb crumb={crumb} page={pageAtEnd && index === crumbs.length - 1} />
    </Fragment>
  ));
}

/** ☰ in the phone header: opens the same «Ещё» sheet as the bottom bar (spec §3.3). */
function ShellSidebarTrigger() {
  const { setMoreOpen } = useShellState();
  return (
    <IconButton
      icon={<MenuIcon aria-hidden className="size-4" />}
      label={t('nav.openMenu')}
      onClick={() => setMoreOpen(true)}
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
    />
  );
}

function PanelSearch() {
  return (
    <Button
      variant="outline"
      size="icon"
      className="size-8 shrink-0 font-normal text-muted-foreground pointer-coarse:size-10 md:w-44 pointer-coarse:md:w-44 md:justify-start md:px-2.5 lg:w-60 lg:justify-between"
      onClick={openCommandPalette}
      aria-label={t('nav.search')}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <SearchIcon />
        <span className="hidden truncate md:inline">{t('nav.searchShort')}</span>
      </span>
      <kbd className="hidden rounded border border-border bg-muted px-1 font-mono text-2xs text-muted-foreground lg:inline">
        Ctrl K
      </kbd>
    </Button>
  );
}

function ShellWordmark() {
  return (
    <Link
      href="/dashboard"
      aria-label="Squad"
      className="-mx-1 flex h-8 shrink-0 items-center gap-2 rounded-md px-1 text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10"
    >
      <span
        aria-hidden
        className="flex size-7 shrink-0 items-center justify-center rounded-md bg-sidebar-primary text-[11px] font-semibold text-sidebar-primary-foreground"
      >
        S
      </span>
      <span
        data-slot="shell-word"
        className="hidden text-sm font-semibold tracking-tight sm:inline"
      >
        Squad
      </span>
    </Link>
  );
}

function pageCrumb(crumbs: ShellCrumb[]): ShellCrumb | null {
  return crumbs[crumbs.length - 1] ?? null;
}

/**
 * Narrow header: the open page only. A server page keeps the switcher,
 * because that control does not live anywhere else in the bar. On a phone the
 * server's section crumb («Настройки», «Обзор») is dropped: the page repeats it right
 * below as «Раздел: …», and the server name gets the room instead of «Северн…».
 */
function NarrowTrail({ trail, phone }: { trail: ReturnType<typeof shellTrail>; phone: boolean }) {
  if (trail.serverId && phone && trail.trailing.length <= 1) {
    return <ServerBar fill />;
  }
  if (trail.serverId) {
    return (
      <>
        <ServerBar lead={false} trail={trail.trailing.length > 0} />
        <Crumbs crumbs={trail.trailing} pageAtEnd />
      </>
    );
  }
  const page = pageCrumb(trail.leading) ?? pageCrumb(trail.trailing);
  if (!page) return null;
  return (
    <BreadcrumbItem className="min-w-0">
      <BreadcrumbPage className="truncate font-medium">{page.label}</BreadcrumbPage>
    </BreadcrumbItem>
  );
}

/** Short trail until there is room for a section, a server name and the page. */
function useCompactTrail(): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 1023px)');
    const onChange = () => setCompact(query.matches);
    onChange();
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return compact;
}

function ShellHeader({ groups, displayName }: { groups: NavGroup[]; displayName: string }) {
  const pathname = usePathname() ?? '';
  // Pages that left the sidebar (settings, VIP, creating a server) still get a named trail.
  const search = useSearchParams().toString();
  const { isMobile, state } = useSidebar();
  const collapsedRail = !isMobile && state === 'collapsed';
  const compactViewport = useCompactTrail();
  const compactTrail = isMobile || compactViewport;
  // Узкая шапка совпадает с телефонным обзором (<1024px): крошка называет открытую вкладку.
  const baseTrail = shellTrail(pathname, [...groups, ...NAV_EXTRA], search, compactTrail);
  // Детальная страница (клан…) дописывает своё имя последней крошкой, когда
  // крошка раздела уже ссылка — то есть открыт не сам список.
  const detailLabel = useDetailCrumbLabel(pathname);
  const lastLeading = baseTrail.leading[baseTrail.leading.length - 1];
  const trail =
    detailLabel && !baseTrail.serverId && lastLeading?.href
      ? { ...baseTrail, leading: [...baseTrail.leading, { label: detailLabel }] }
      : baseTrail;

  return (
    <header className="sticky top-0 z-30 flex h-(--sidebar-top) w-full shrink-0 items-center border-b border-border bg-background">
      <div
        data-slot="shell-brand"
        className={
          collapsedRail
            ? 'flex h-full w-auto shrink-0 items-center gap-1 border-r border-border px-3'
            : 'flex h-full shrink-0 items-center gap-1 border-r border-border px-1.5 sm:px-3 md:w-(--sidebar-width) md:px-3'
        }
      >
        {isMobile ? <ShellSidebarTrigger /> : null}
        <ShellWordmark />
      </div>
      <Breadcrumb
        data-slot="shell-trail"
        className="min-w-0 flex-1 overflow-hidden pl-3 sm:pl-6"
        aria-label={t('nav.breadcrumb')}
      >
        <BreadcrumbList className="min-w-0 flex-nowrap">
          {compactTrail ? (
            <NarrowTrail trail={trail} phone={isMobile} />
          ) : (
            <>
              <Crumbs crumbs={trail.leading} pageAtEnd={trail.trailing.length === 0} />
              <ServerBar lead={trail.leading.length > 0} trail={trail.trailing.length > 0} />
              <Crumbs crumbs={trail.trailing} pageAtEnd />
            </>
          )}
        </BreadcrumbList>
      </Breadcrumb>
      <div className="flex shrink-0 items-center gap-1 pr-1.5 pl-2 sm:pr-4">
        <PanelSearch />
        {/* На телефоне тема — в «Ещё» (решение 4a): шапке нужны эти 40px. */}
        {isMobile ? null : <ThemeToggle />}
        <UserMenu displayName={displayName} />
      </div>
    </header>
  );
}

/**
 * Panel chrome: a full-width header and, under it, a collapsible sidebar
 * (a sheet under 768px). The wordmark occupies a rail the width of the
 * expanded sidebar, with a rule before the breadcrumb, so the mark lines up
 * with the navigation and the trail lines up with the page. Under 768px the
 * rail hugs the menu button and the mark, and search is an icon. Under
 * 1024px the trail keeps the open page (and the server switcher on a
 * server page). The
 * wordmark, the signed-in account and the theme switch stay in the header
 * when the sidebar collapses to icons. Page navigation comes from
 * {@link NavGroup} and is filtered by permission. The header breadcrumb
 * names the section and the page; a server page puts the switcher between
 * them.
 */
export function DashboardShell({
  permissions,
  displayName,
  theme = 'dark',
  sidebarOpen: initialSidebarOpen = true,
  groups,
  children,
}: {
  permissions: string[];
  displayName: string;
  theme?: PanelTheme;
  /** Сохранённая свёрнутость сайдбара (cookie `sidebar_state`, ревью W1). */
  sidebarOpen?: boolean;
  groups: NavGroup[];
  children: ReactNode;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(initialSidebarOpen);
  return (
    <TooltipProvider>
      <ShellStateProvider initialTheme={theme}>
        <SidebarProvider
          open={sidebarOpen}
          onOpenChange={(open) => {
            setSidebarOpen(open);
            persistSidebarOpen(open);
          }}
          className="flex-col"
          style={{ '--sidebar-top': shellHeaderHeight } as CSSProperties}
        >
          <ShellHeader groups={groups} displayName={displayName} />
          <div className="flex w-full flex-1">
            <AppSidebar permissions={permissions} groups={groups} displayName={displayName} />
            <ShellBody groups={groups} permissions={permissions} displayName={displayName}>
              {children}
            </ShellBody>
          </div>
        </SidebarProvider>
      </ShellStateProvider>
    </TooltipProvider>
  );
}

/**
 * The page column. On a phone it reserves room for the bottom bar (`--bottom-nav-h`, also read by
 * floating bars such as the bulk-actions panel) and carries the bar and the «Ещё» sheet.
 */
function ShellBody({
  groups,
  permissions,
  displayName,
  children,
}: {
  groups: NavGroup[];
  permissions: string[];
  displayName: string;
  children: ReactNode;
}) {
  const { isMobile } = useSidebar();
  const pathname = usePathname() ?? '';
  const bottomNav = isMobile && showsBottomNav(pathname);
  return (
    <SidebarInset
      className={
        bottomNav
          ? 'min-w-0 bg-bg pb-[calc(var(--bottom-nav-h)+env(safe-area-inset-bottom))]'
          : 'min-w-0 bg-bg'
      }
      style={{ '--bottom-nav-h': bottomNav ? BOTTOM_NAV_HEIGHT : '0px' } as CSSProperties}
    >
      {children}
      {bottomNav ? <BottomNav permissions={permissions} /> : null}
      {isMobile ? (
        <MoreSheet groups={groups} permissions={permissions} displayName={displayName} />
      ) : null}
    </SidebarInset>
  );
}
