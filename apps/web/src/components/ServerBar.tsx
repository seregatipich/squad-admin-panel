'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef } from 'react';
import { BreadcrumbItem, BreadcrumbSeparator } from '@/components/shadcn/breadcrumb';
import { Button } from '@/components/shadcn/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { CheckIcon, ChevronDownIcon, PlusIcon } from '@/components/ui/icons';
import { t } from '@/i18n/translate';
import { serverIdFromLocation } from '@/lib/shell-trail';
import { useLiveSubscription } from '@/lib/use-live-bus';
import { useApiResource } from '@/lib/use-polled-resource';

interface ServerChip {
  id: string;
  display_name: string;
  status: string;
}

/**
 * Quiet period before a live status event refetches the list, so a burst
 * (a restart walks through several states; a bulk delete emits one event per
 * server) costs one `GET /api/v1/servers` instead of one per event.
 */
const REFRESH_DEBOUNCE_MS = 500;

const NO_SERVERS: ServerChip[] = [];

const STATUS_DOT: Record<string, string> = {
  running: 'bg-good',
  starting: 'bg-warn',
  stopping: 'bg-warn',
  installing: 'bg-warn',
  updating: 'bg-warn',
  failed: 'bg-crit',
  stopped: 'bg-ink-3',
  pending: 'bg-ink-3',
  ready: 'bg-ink-3',
};

/**
 * Slash between breadcrumb crumbs. Hidden from the accessibility tree: the
 * list announces the crumbs, not the punctuation.
 */
function Slash() {
  return <BreadcrumbSeparator>/</BreadcrumbSeparator>;
}

/**
 * The server switcher as one breadcrumb crumb: the open server, or «Сервер»
 * when the page is not a single server. The menu lists every server.
 *
 * It sits in the shell header on `/servers/:id/...` and on `/statistics` once
 * one server is chosen. On statistics the menu stays on `/statistics` and only
 * changes `server`. Trigger and menu show only the
 * name (and status dot); player counts live on server pages, not here.
 *
 * Live updates are cheap on purpose, because the switcher is mounted in the
 * shared layout of every page: events are ignored where it is hidden, and
 * `server.status`/`server.deleted` refetch once per burst, with each new
 * request aborting the previous one so an older response never lands last.
 *
 * `lead` / `trail` draw the slashes around the crumb. When the list is still
 * empty but crumbs sit on both sides, the leading slash stays so the trail
 * does not run together.
 */
/** Where the switcher opens `serverId`, keeping the current section. */
function switcherHref(pathname: string, search: string, serverId: string): string {
  if (pathname === '/statistics') {
    const query = new URLSearchParams(search);
    query.set('server', serverId);
    return `/statistics?${query.toString()}`;
  }
  return `/servers/${serverId}`;
}

/**
 * @param fill Переключатель — единственная крошка (телефон на странице сервера): имя сервера
 *   занимает всю ширину шапки, а не обрезается до `max-w-36`.
 */
export function ServerBar({
  lead = false,
  trail = false,
  fill = false,
}: {
  lead?: boolean;
  trail?: boolean;
  fill?: boolean;
}) {
  const pathname = usePathname() ?? '';
  const search = useSearchParams().toString();
  const serverId = serverIdFromLocation(pathname, search);
  const inContext = serverId !== null;

  const inContextRef = useRef(inContext);
  inContextRef.current = inContext;
  // Outside the pages where the bar is shown the list is neither fetched nor kept.
  const serversRead = useApiResource<{ items?: ServerChip[] }>(
    inContext ? '/api/v1/servers' : null,
  );
  // A failed refresh keeps the last known list: dropping it would hide the
  // whole switcher until some later event happened to refetch.
  const { refresh } = serversRead;
  const servers = serversRead.data?.items ?? NO_SERVERS;
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleRefresh = useCallback(() => {
    if (!inContextRef.current) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void refresh();
    }, REFRESH_DEBOUNCE_MS);
  }, [refresh]);

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    },
    [],
  );
  useLiveSubscription('server.status', scheduleRefresh);
  useLiveSubscription('server.deleted', scheduleRefresh);

  // Nothing to switch between, or nothing to switch on. A slash still separates
  // the crumbs that sit on either side of the missing switcher.
  if (!inContext || servers.length === 0) {
    if (lead && trail) return <Slash />;
    return null;
  }

  const current = servers.find((server) => server.id === serverId) ?? null;

  return (
    <>
      {lead ? <Slash /> : null}
      <BreadcrumbItem
        className={fill ? 'min-w-0 max-w-full' : 'min-w-0 max-w-36 sm:max-w-56 lg:max-w-72'}
      >
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                className="h-auto max-w-full min-w-0 gap-1 px-0 py-0 font-normal text-sm text-muted-foreground hover:bg-transparent hover:text-foreground pointer-coarse:min-h-10 dark:hover:bg-transparent"
              />
            }
            // Имя на телефоне обрезается — полное имя в подписи и подсказке, как у переключателя в сайдбаре.
            aria-label={
              current
                ? `${t('nav.serverSwitcher')}: ${current.display_name}`
                : t('nav.serverSwitcher')
            }
            title={current?.display_name}
          >
            {current ? (
              <>
                <span
                  aria-hidden
                  className={`size-1.5 shrink-0 rounded-full ${STATUS_DOT[current.status] ?? 'bg-ink-3'}`}
                />
                <span className="min-w-0 truncate">{current.display_name}</span>
              </>
            ) : (
              <span>{t('nav.pickServer')}</span>
            )}
            <ChevronDownIcon data-icon="inline-end" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('nav.group.servers')}</DropdownMenuLabel>
              {servers.map((server) => {
                const isActive = server.id === serverId;
                return (
                  <DropdownMenuItem
                    key={server.id}
                    render={<Link href={switcherHref(pathname, search, server.id)} />}
                    aria-current={isActive ? 'page' : undefined}
                  >
                    <span
                      aria-hidden
                      className={`size-1.5 shrink-0 rounded-full ${STATUS_DOT[server.status] ?? 'bg-ink-3'}`}
                    />
                    <span className="min-w-0 flex-1 truncate">{server.display_name}</span>
                    {isActive ? <CheckIcon /> : null}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem render={<Link href="/servers/new" />}>
              <PlusIcon />
              {t('nav.addServer')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </BreadcrumbItem>
      {trail ? <Slash /> : null}
    </>
  );
}
