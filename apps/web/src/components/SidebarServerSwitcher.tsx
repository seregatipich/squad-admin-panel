'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/shadcn/sidebar';
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from '@/components/ui/icons';
import { t } from '@/i18n/translate';
import { serverIdFromLocation } from '@/lib/shell-trail';
import { useCachedResource } from '@/lib/use-polled-resource';

interface SwitcherServer {
  id: string;
  display_name: string;
  status: string;
  player_count?: number | null;
  a2s_status?: { players?: number; max_players?: number; map?: string | null } | null;
}

const STATUS_DOT: Record<string, string> = {
  running: 'bg-good',
  starting: 'bg-warn',
  stopping: 'bg-warn',
  installing: 'bg-warn',
  updating: 'bg-warn',
  failed: 'bg-crit',
};

/** Последний открытый сервер: карточка показывает его и на страницах вне сервера. */
const LAST_SERVER_KEY = 'squad.sidebar.server';

/** Список серверов обновляется раз в минуту: статус и онлайн на карточке — подсказка, не монитор. */
const POLL_MS = 60_000;

function dotClass(status: string): string {
  return `size-2 shrink-0 rounded-full ${STATUS_DOT[status] ?? 'bg-ink-3'}`;
}

/** «100/100 · Narva_RAAS_v1» у запущенного сервера; иначе пусто. */
export function switcherMeta(server: SwitcherServer): string {
  if (server.status !== 'running') return '';
  const players = server.a2s_status?.players ?? server.player_count ?? null;
  const max = server.a2s_status?.max_players;
  const count = players == null ? null : max ? `${players}/${max}` : String(players);
  return [count, server.a2s_status?.map ?? null].filter(Boolean).join(' · ');
}

/**
 * Переключатель текущего сервера над группами сайдбара (§2.A, §3.2, макет `nav-sidebar-desktop.png`):
 * точка статуса, имя, онлайн и слой, `ChevronsUpDown`. Меню — все серверы и «Добавить сервер».
 * Текущий — открытый сервер, иначе последний открытый, иначе первый в списке. В свёрнутой рейке
 * остаётся точка статуса с подписью в Tooltip. Без права `server:view` карточки нет.
 */
export function SidebarServerSwitcher({ permissions }: { permissions: string[] }) {
  const pathname = usePathname() ?? '';
  const search = useSearchParams()?.toString() ?? '';
  const canView = permissions.includes('server:view');
  const canInstall = permissions.includes('server:install');
  const read = useCachedResource<{ items?: SwitcherServer[] }>(canView ? '/api/v1/servers' : null, {
    intervalMs: POLL_MS,
  });
  const servers = read.data?.items ?? [];
  const openId = serverIdFromLocation(pathname, search);
  const [lastId, setLastId] = useState<string | null>(null);

  useEffect(() => {
    if (openId) {
      try {
        window.localStorage.setItem(LAST_SERVER_KEY, openId);
      } catch {
        // Хранилище недоступно (приватный режим): карточка просто покажет первый сервер.
      }
      setLastId(openId);
      return;
    }
    try {
      setLastId(window.localStorage.getItem(LAST_SERVER_KEY));
    } catch {
      setLastId(null);
    }
  }, [openId]);

  const current =
    servers.find((s) => s.id === openId) ?? servers.find((s) => s.id === lastId) ?? servers[0];
  if (!canView || !current) return null;
  const meta = switcherMeta(current);

  return (
    <SidebarMenu data-slot="sidebar-server-switcher" className="px-2 pt-2">
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                tooltip={current.display_name}
                aria-label={`${t('nav.serverSwitcher')}: ${current.display_name}`}
                className="border border-sidebar-border bg-sidebar-accent/40 group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent"
              />
            }
          >
            <span aria-hidden className="grid size-4 shrink-0 place-items-center">
              <span className={dotClass(current.status)} />
            </span>
            <span className="grid min-w-0 flex-1 text-left leading-tight">
              <span className="truncate text-[13px] font-medium">{current.display_name}</span>
              {meta ? (
                <span className="truncate font-mono text-2xs text-muted-foreground">{meta}</span>
              ) : null}
            </span>
            <ChevronsUpDownIcon aria-hidden className="ml-auto size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('nav.group.servers')}</DropdownMenuLabel>
              {servers.map((server) => {
                const active = server.id === current.id;
                return (
                  <DropdownMenuItem
                    key={server.id}
                    render={<Link href={`/servers/${server.id}`} />}
                    aria-current={server.id === openId ? 'page' : undefined}
                  >
                    <span aria-hidden className={dotClass(server.status)} />
                    <span className="min-w-0 flex-1 truncate">{server.display_name}</span>
                    {active ? <CheckIcon aria-hidden /> : null}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuGroup>
            {canInstall ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem render={<Link href="/servers/new" />}>
                  <PlusIcon aria-hidden />
                  {t('nav.addServer')}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
