'use client';
import { memo, useMemo } from 'react';
import { LogConsole, type LogEntry } from '@/components/LogConsole';
import { apiStream, describeHttpError } from '@/lib/api';
import { usePolledResource } from '@/lib/use-polled-resource';

/** Lines the console asks for; the backend allows 1..=2000 (`servers/routes.rs:669`). */
export const LOG_TAIL_LINES = 200;
/** `GET /servers/{id}/log` is a tail, not a stream: re-read it this often while the panel is open. */
const LOG_POLL_MS = 5000;

interface ContainerLogPanelProps {
  serverId: string;
  logsEnabled: boolean;
  containerLogsExist: boolean;
  canDownloadLogs: boolean;
  serverStatus: string;
  statusLabel: string;
}

/** Splits the `text/plain` tail into console rows; ids keep a line's row stable between reads. */
export function toLogEntries(text: string): LogEntry[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((message, index) => ({ id: `${index}:${message}`, message }));
}

/**
 * Last {@link LOG_TAIL_LINES} lines of the server's log, from `GET /servers/{id}/log`
 * (garnison-backend returns `text/plain`, `servers:read`). The backend has no log stream or
 * log-file list, so the console re-reads the tail every few seconds.
 */
export const ContainerLogPanel = memo(function ContainerLogPanel({
  serverId,
  logsEnabled,
  containerLogsExist,
  canDownloadLogs,
  serverStatus,
  statusLabel,
}: ContainerLogPanelProps) {
  const tail = usePolledResource<string>(
    logsEnabled ? `server-log:${serverId}` : null,
    async (signal) => {
      const response = await apiStream(`/api/v1/servers/${serverId}/log?lines=${LOG_TAIL_LINES}`, {
        signal,
        accept: 'text/plain',
      });
      return response.text();
    },
    { intervalMs: LOG_POLL_MS },
  );
  const lines = useMemo(() => (tail.data ? toLogEntries(tail.data) : []), [tail.data]);

  return (
    <LogConsole
      lines={lines}
      height="32rem"
      title={`Лог сервера (последние ${LOG_TAIL_LINES} строк)`}
      live={logsEnabled && !tail.error && tail.data !== undefined}
      errorBanner={
        tail.error && logsEnabled
          ? {
              code: null,
              reason: describeHttpError(tail.error),
              onRetry: () => void tail.refresh(),
            }
          : null
      }
      emptyText={
        containerLogsExist && !canDownloadLogs
          ? 'Лог сервера доступен только с правом на чтение серверов.'
          : !logsEnabled
            ? `Сервер в состоянии «${statusLabel}» — лога пока нет.`
            : serverStatus === 'running' || serverStatus === 'starting'
              ? 'Читаем лог сервера…'
              : 'Лог пуст.'
      }
    />
  );
});
