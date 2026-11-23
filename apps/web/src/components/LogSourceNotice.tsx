'use client';

import {
  type LogSourceState,
  type LogSourceSummary,
  logSourceSummary,
  type ServerListResponse,
} from '@squad/shared-types';
import { type ReactNode, useMemo } from 'react';
import { Badge, type BadgeTone, ButtonLink, EmptyState, InlineBanner } from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';
import { hasPermission, useMe } from '@/lib/me-context';
import { useCachedResource } from '@/lib/use-polled-resource';

/** Longest error text a notice shows; the API only sends fixed reasons, the limit here is a second guard. */
const MAX_ERROR_LENGTH = 200;

/** Title shared by the empty states that say the SquadGame.log feed is missing. */
const NO_DATA_TITLE = 'Нет данных из SquadGame.log';

/**
 * An external server together with the state of its SquadGame.log feed (#175).
 * Container servers have no log source and never appear as one.
 */
export interface LogSourceServer {
  id: string;
  name: string;
  logSource: LogSourceSummary;
}

/** What a notice needs to word itself for one server. */
interface NoticeContext {
  name: string;
  error: string | null;
  lastLineAt: string | null;
  /** Formatted time of the newest row the page shows for this server, `null` when unknown. */
  lastDataAt: string | null;
}

interface StateCopy {
  badge: string;
  tone: BadgeTone;
  emptyTitle: string;
  emptyDescription: (context: NoticeContext) => string;
  /** `null`: no banner above a non-empty table (a source that is still connecting). */
  banner: { title: string; description: (context: NoticeContext) => string } | null;
  /** `null`: nothing for the operator to do. */
  action: string | null;
}

const lastDataSentence = ({ lastDataAt }: NoticeContext) =>
  lastDataAt ? ` Последние данные: ${lastDataAt}.` : '';

const errorText = ({ error }: NoticeContext) =>
  (error ?? 'причина не указана').slice(0, MAX_ERROR_LENGTH).replace(/\.$/, '');

const staleDescription = ({ name, lastLineAt }: NoticeContext) =>
  `На сервере «${name}» есть игроки, но новых строк в SquadGame.log нет${lastLineAt ? ` с ${lastLineAt}` : ''}.`;

/** The issue's copy table: one entry per state, chat is never mentioned. */
const COPY: Record<Exclude<LogSourceState, 'connected'>, StateCopy> = {
  not_configured: {
    badge: 'логи не подключены',
    tone: 'warn',
    emptyTitle: NO_DATA_TITLE,
    emptyDescription: ({ name }) =>
      `Бои, матчи и подключения игроков берутся только из SquadGame.log. Для сервера «${name}» источник логов не настроен, поэтому они не записываются.`,
    banner: {
      title: 'Данные не обновляются',
      description: (context) =>
        `Сервер «${context.name}»: источник логов не настроен.${lastDataSentence(context)}`,
    },
    action: 'Настроить источник логов',
  },
  disabled: {
    badge: 'логи отключены',
    tone: 'neutral',
    emptyTitle: NO_DATA_TITLE,
    emptyDescription: ({ name }) =>
      `Источник логов сервера «${name}» отключён: новые бои и матчи не записываются.`,
    banner: {
      title: 'Данные не обновляются',
      description: (context) =>
        `Сервер «${context.name}»: источник логов отключён.${lastDataSentence(context)}`,
    },
    action: 'Включить',
  },
  no_report: {
    badge: 'нет отчёта',
    tone: 'warn',
    emptyTitle: NO_DATA_TITLE,
    emptyDescription: () =>
      'Источник логов включён, но worker-log-ingest не прислал статус. Возможные причины: настройки сохранены меньше минуты назад, worker не запущен, не задан или сменился APP_ENCRYPTION_KEY.',
    banner: {
      title: 'Статус логов неизвестен',
      description: ({ name }) => `Сервер «${name}»: нет отчёта от worker-log-ingest.`,
    },
    action: 'Проверить настройки',
  },
  connecting: {
    badge: 'подключение',
    tone: 'warn',
    emptyTitle: 'Подключение к игровому хосту',
    emptyDescription: ({ name }) =>
      `Панель подключается к хосту сервера «${name}» по SSH. Данные появятся после подключения.`,
    banner: null,
    action: null,
  },
  error: {
    badge: 'ошибка',
    tone: 'crit',
    emptyTitle: 'Не удаётся читать SquadGame.log',
    emptyDescription: (context) => `Сервер «${context.name}»: ${errorText(context)}`,
    banner: {
      title: 'Логи не читаются',
      description: (context) =>
        `Сервер «${context.name}»: ${errorText(context)}.${lastDataSentence(context)}`,
    },
    action: 'Проверить настройки',
  },
  stale: {
    badge: 'нет новых строк',
    tone: 'warn',
    emptyTitle: 'Нет новых данных',
    emptyDescription: staleDescription,
    banner: { title: 'Нет новых данных', description: staleDescription },
    action: 'Проверить',
  },
};

function copyFor(state: LogSourceState): StateCopy | null {
  return state === 'connected' ? null : COPY[state];
}

/** Anchor of the log source section on the server settings page. */
const settingsHref = (serverId: string) => `/servers/${serverId}/settings#log-source`;

/**
 * A `GET /api/v1/servers` row as the notices read it: `log_source` stays `unknown` until
 * {@link toLogSourceServers} has parsed it, so a response of another shape never reaches a
 * component as a typed summary.
 */
interface LogSourceRow {
  id: string;
  display_name?: string | null;
  slug?: string | null;
  log_source?: unknown;
}

/**
 * Turns the `items` of `GET /api/v1/servers` into {@link LogSourceServer}s, dropping the
 * servers without a log source (container servers, or a response that predates the field) and the
 * ones whose `log_source` does not match the shared `logSourceSummary` schema.
 *
 * @param items Server rows as the page fetched them; anything but an array yields no servers.
 */
export function toLogSourceServers(
  items: ReadonlyArray<LogSourceRow> | undefined,
): LogSourceServer[] {
  if (!Array.isArray(items)) return [];
  return items.flatMap((item: LogSourceRow) => {
    const parsed = logSourceSummary.safeParse(item.log_source);
    return parsed.success
      ? [{ id: item.id, name: item.display_name ?? item.slug ?? item.id, logSource: parsed.data }]
      : [];
  });
}

/**
 * External servers with their log source state, for a page that does not fetch the server list
 * itself. Read through the shared read cache, so pages opened one after another share the answer.
 * Empty until the list arrives, so no notice flashes before the state is known.
 */
export function useLogSourceServers(): LogSourceServer[] {
  const { data } = useCachedResource<ServerListResponse>('/api/v1/servers');
  return useMemo(() => toLogSourceServers(data?.items), [data]);
}

/**
 * Narrows servers to the ones a view is limited to (its server filter or a locked server).
 *
 * @param servers External servers from {@link toLogSourceServers}.
 * @param scopeServerIds Ids the view is limited to; empty means every server.
 */
export function scopeLogSources(
  servers: readonly LogSourceServer[],
  scopeServerIds: readonly string[],
): LogSourceServer[] {
  return scopeServerIds.length > 0
    ? servers.filter((server) => scopeServerIds.includes(server.id))
    : [...servers];
}

/** The servers whose feed is not `connected`. */
function unhealthyLogSources(servers: readonly LogSourceServer[]): LogSourceServer[] {
  return servers.filter((server) => server.logSource.state !== 'connected');
}

/**
 * Newest timestamp per server among the rows a page shows, so a frozen-data banner can say
 * when the data stopped. ISO timestamps of one format compare as strings.
 *
 * @param rows The rows on screen.
 * @param serverIdOf The server a row belongs to.
 * @param timeOf The row's ISO timestamp (`occurred_at`, `started_at`).
 */
export function latestByServer<T>(
  rows: readonly T[],
  serverIdOf: (row: T) => string,
  timeOf: (row: T) => string,
): Record<string, string> {
  const latest: Record<string, string> = {};
  for (const row of rows) {
    const serverId = serverIdOf(row);
    const time = timeOf(row);
    if (!latest[serverId] || time > latest[serverId]) latest[serverId] = time;
  }
  return latest;
}

function contextOf(server: LogSourceServer, lastDataIso?: string): NoticeContext {
  const { error, last_line_at } = server.logSource;
  return {
    name: server.name,
    error,
    lastLineAt: last_line_at ? formatDateTimeRu(last_line_at) : null,
    lastDataAt: lastDataIso ? formatDateTimeRu(lastDataIso) : null,
  };
}

/**
 * Badge with the state of a server's log source («читается» when `connected`); renders nothing
 * for a container server, whose `logSource` is `null` or absent.
 *
 * @param logSource The `log_source` field of the server response.
 */
export function LogSourceBadge({ logSource }: { logSource?: LogSourceSummary | null }) {
  if (!logSource) return null;
  const copy = copyFor(logSource.state);
  return (
    <Badge tone={copy?.tone ?? 'good'} size="sm" title="Состояние источника логов SquadGame.log">
      {copy?.badge ?? 'читается'}
    </Badge>
  );
}

/**
 * Link to the log source section of the server settings, or `undefined` when the state has no
 * action to offer or the operator lacks `server:edit_settings` (`server:view` sees text only).
 */
function settingsLink(server: LogSourceServer, canEdit: boolean): ReactNode {
  const label = copyFor(server.logSource.state)?.action;
  if (!label || !canEdit) return undefined;
  return (
    <ButtonLink size="sm" href={settingsHref(server.id)}>
      {label}
    </ButtonLink>
  );
}

/** Whether the current operator may open the log source settings. */
function useCanEditSettings(): boolean {
  return hasPermission(useMe().me, 'server:edit_settings');
}

function UnhealthyEmptyState({
  unhealthy,
  shared,
}: {
  unhealthy: readonly LogSourceServer[];
  shared: boolean;
}) {
  const canEdit = useCanEditSettings();

  const [server] = unhealthy;
  if (server && unhealthy.length === 1 && !shared) {
    const copy = COPY[server.logSource.state as keyof typeof COPY];
    return (
      <EmptyState
        title={copy.emptyTitle}
        description={copy.emptyDescription(contextOf(server))}
        action={settingsLink(server, canEdit)}
      />
    );
  }

  return (
    <EmptyState
      title={NO_DATA_TITLE}
      description={
        shared
          ? 'Статистика по оружию и технике общая для всех серверов. Источники логов этих серверов сейчас не отдают данные:'
          : undefined
      }
      action={
        <ul className="space-y-1 text-xs text-ink-3">
          {unhealthy.map((server) => {
            const copy = COPY[server.logSource.state as keyof typeof COPY];
            const context = contextOf(server);
            return (
              <li key={server.id} className="flex flex-wrap items-center justify-center gap-2">
                <span>{copy.banner?.description(context) ?? copy.emptyDescription(context)}</span>
                {settingsLink(server, canEdit)}
              </li>
            );
          })}
        </ul>
      }
    />
  );
}

/**
 * Empty-state body for a view that has no rows. While every server in scope is healthy (or the
 * scope has no external server) it renders `fallback`, the page's own text. Otherwise it
 * replaces that text with the log source explanation; with several unhealthy servers each gets
 * its own line. The settings link needs `server:edit_settings`.
 *
 * @param servers External servers the view covers (already narrowed to its scope).
 * @param fallback The page's usual empty state, shown when no log source is to blame.
 * @param shared The view is not split per server (weapon and vehicle stats): the text then
 *   lists the unhealthy servers without claiming they belong to the viewed player.
 */
export function LogSourceEmptyState({
  servers,
  fallback,
  shared = false,
}: {
  servers: readonly LogSourceServer[];
  fallback: ReactNode;
  shared?: boolean;
}) {
  const unhealthy = unhealthyLogSources(servers);
  if (unhealthy.length === 0) return <>{fallback}</>;
  return <UnhealthyEmptyState unhealthy={unhealthy} shared={shared} />;
}

function UnhealthyBanner({
  unhealthy,
  lastDataAt,
}: {
  unhealthy: readonly LogSourceServer[];
  lastDataAt: Readonly<Record<string, string>>;
}) {
  const canEdit = useCanEditSettings();
  const shown = unhealthy.flatMap((server) => {
    const banner = COPY[server.logSource.state as keyof typeof COPY].banner;
    return banner ? [{ server, banner }] : [];
  });
  const [first] = shown;
  if (!first) return null;
  const tone = shown.some(({ server }) => server.logSource.state === 'error') ? 'crit' : 'warn';
  if (shown.length === 1) {
    return (
      <InlineBanner
        tone={tone}
        title={first.banner.title}
        description={first.banner.description(contextOf(first.server, lastDataAt[first.server.id]))}
        action={settingsLink(first.server, canEdit)}
      />
    );
  }
  // Несколько серверов — одна плашка на экран (Ж7): общий заголовок и строка на каждый сервер со
  // своей ссылкой на настройки. Условие показа то же: сервер без `banner` (подключается) не попадает.
  const titles = new Set(shown.map(({ banner }) => banner.title));
  return (
    <InlineBanner
      tone={tone}
      title={titles.size === 1 ? first.banner.title : 'Данные не обновляются'}
      description={
        <ul className="space-y-1">
          {shown.map(({ server, banner }) => (
            <li key={server.id} className="flex flex-wrap items-center gap-2">
              <span>{banner.description(contextOf(server, lastDataAt[server.id]))}</span>
              {settingsLink(server, canEdit)}
            </li>
          ))}
        </ul>
      }
    />
  );
}

/**
 * Banner above a non-empty table whose server feed is not `connected`: the rows may be old.
 * At most one per screen: a cross-server page lists each unhealthy server on its own line inside
 * it; a `connecting` source gets none. Renders nothing when every server in scope is healthy.
 *
 * @param servers External servers the view covers (already narrowed to its scope).
 * @param lastDataAt Newest shown row per server id, see {@link latestByServer}; the
 *   «Последние данные» sentence is left out for a server without an entry.
 */
export function LogSourceBanner({
  servers,
  lastDataAt = {},
}: {
  servers: readonly LogSourceServer[];
  lastDataAt?: Readonly<Record<string, string>>;
}) {
  const unhealthy = unhealthyLogSources(servers);
  if (unhealthy.length === 0) return null;
  return <UnhealthyBanner unhealthy={unhealthy} lastDataAt={lastDataAt} />;
}
