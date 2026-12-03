'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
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
import { useApiResource } from '@/lib/use-polled-resource';

interface ServerChip {
  id: string;
  display_name: string;
  status: string;
}

/**
 * How often the list is re-read while the bar is shown and the tab is visible. The backend has no
 * account-wide status channel (`GET /ws` channel `servers` needs one `server_id`), so statuses are polled.
 */
const SERVERS_POLL_MS = 5000;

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
 * It sits in the shell header on `/servers/:id/...`. Trigger and menu show only the
 * name (and status dot); player counts live on server pages, not here.
 *
 * Polling is cheap on purpose, because the switcher is mounted in the
 * shared layout of every page: nothing is fetched where it is hidden or while
 * the tab is hidden, and a tick never overlaps a request still in flight.
 *
 * `lead` / `trail` draw the slashes around the crumb. When the list is still
 * empty but crumbs sit on both sides, the leading slash stays so the trail
 * does not run together.
 */
/** Where the switcher opens `serverId`, keeping the current section. */
function switcherHref(serverId: string): string {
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

  // Outside the pages where the bar is shown the list is neither fetched nor kept.
  // A failed refresh keeps the last known list: dropping it would hide the
  // whole switcher until some later poll succeeds.
  const serversRead = useApiResource<{ items?: ServerChip[] }>(
    inContext ? '/api/v1/servers' : null,
    { intervalMs: SERVERS_POLL_MS },
  );
  const servers = serversRead.data?.items ?? NO_SERVERS;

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
                    render={<Link href={switcherHref(server.id)} />}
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
