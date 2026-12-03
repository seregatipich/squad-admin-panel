'use client';
import type { ServerListItem } from '@squad/shared-types';
import { useId, useMemo, useState } from 'react';
import { LogConsole } from '@/components/LogConsole';
import { Card, EmptyState, SegmentedControl, Select, Toolbar } from '@/components/ui';
import { apiStream, describeHttpError } from '@/lib/api';
import { usePolledResource } from '@/lib/use-polled-resource';
import { toLogEntries } from '../servers/[id]/ContainerLogPanel';

/** `lines` the backend accepts (`servers/routes.rs`: 1..=2000, default 200). */
export const LOG_LINE_OPTIONS = ['200', '500', '1000', '2000'] as const;
type LineOption = (typeof LOG_LINE_OPTIONS)[number];
/** The tail is not a stream: re-read it this often, like the server page console. */
const LOG_POLL_MS = 5000;

/** `GET /servers/{id}/log?lines=` — the only log route of garnison-backend (`text/plain`). */
export function serverLogPath(serverId: string, lines: string): string {
  return `/api/v1/servers/${encodeURIComponent(serverId)}/log?lines=${lines}`;
}

/**
 * «Логи»: the tail of one server's log (`GET /servers/{id}/log`, `servers:read` on that server).
 * garnison-backend keeps no panel-wide log store, so there are no levels, sources, search or
 * cross-server view; the operator picks a server and how many last lines to read.
 */
export function ServerLogViewer({ servers }: { servers: readonly ServerListItem[] }) {
  const [serverId, setServerId] = useState(servers[0]?.id ?? '');
  const [lines, setLines] = useState<LineOption>('200');
  const serverSelectId = useId();
  const path = serverId ? serverLogPath(serverId, lines) : null;
  const tail = usePolledResource<string>(
    path,
    async (signal) => {
      if (!path) return '';
      const response = await apiStream(path, { signal, accept: 'text/plain' });
      return response.text();
    },
    { intervalMs: LOG_POLL_MS },
  );
  const entries = useMemo(() => (tail.data ? toLogEntries(tail.data) : []), [tail.data]);

  if (servers.length === 0) {
    return (
      <Card>
        <EmptyState
          title="Серверов пока нет"
          description="Лог читается с сервера панели — добавьте сервер, и его лог появится здесь."
        />
      </Card>
    );
  }

  const serverName = servers.find((server) => server.id === serverId)?.display_name ?? 'сервер';
  return (
    <div className="space-y-3">
      <Toolbar
        filters={
          <>
            <label htmlFor={serverSelectId} className="sr-only">
              Сервер
            </label>
            <Select
              id={serverSelectId}
              value={serverId}
              onChange={(event) => setServerId(event.target.value)}
            >
              {servers.map((server) => (
                <option key={server.id} value={server.id}>
                  {server.display_name}
                </option>
              ))}
            </Select>
            <SegmentedControl
              items={LOG_LINE_OPTIONS.map((value) => ({ value, label: `${value} строк` }))}
              value={lines}
              onChange={(value) => setLines(value as LineOption)}
              size="sm"
              ariaLabel="Сколько последних строк читать"
            />
          </>
        }
        actions={
          <a
            className="text-xs text-accent no-underline hover:brightness-110"
            href={serverLogPath(serverId, lines)}
            download={`server-${serverId}.log`}
          >
            Скачать
          </a>
        }
      />
      <LogConsole
        lines={entries}
        height="36rem"
        title={`Лог: ${serverName} (последние ${lines} строк)`}
        live={!tail.error && tail.data !== undefined}
        errorBanner={
          tail.error
            ? {
                code: null,
                reason: describeHttpError(tail.error),
                onRetry: () => void tail.refresh(),
              }
            : null
        }
        emptyText={
          tail.data === undefined
            ? 'Читаем лог сервера…'
            : 'Лог пуст: сервер ещё ничего не написал.'
        }
      />
    </div>
  );
}
