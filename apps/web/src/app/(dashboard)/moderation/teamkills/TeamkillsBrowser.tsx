'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  Button,
  Card,
  DateTime,
  EmptyState,
  PageContainer,
  PageHeader,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import type { ServerRef } from '@/lib/data/dto';
import { listEvents } from '@/lib/data/events';
import { listServerRefs } from '@/lib/data/servers';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  buildQueryString,
  EVENT_DATE_PRESETS,
  eventsQuery,
  parseFilters,
  shortServerName,
} from '../../events/helpers';
import {
  MAX_SCAN_PAGES,
  SCAN_LIMIT,
  TARGET_ROWS,
  TEAMKILL_EVENT_TYPES,
  type TeamkillRow,
  teamkillRow,
} from './helpers';

const PRESETS = EVENT_DATE_PRESETS.filter((preset) => preset.value !== 'custom');

interface Scan {
  rows: TeamkillRow[];
  cursor: string | null;
  done: boolean;
}

const EMPTY_SCAN: Scan = { rows: [], cursor: null, done: false };

/**
 * Teamkills of the chosen period: garnison-backend has no teamkill route, so the list is read
 * from `GET /events?types=PLAYER_DIED` and the rows with `ctx.teamkill` are kept. A scan stops
 * after {@link TARGET_ROWS} teamkills or {@link MAX_SCAN_PAGES} pages; «Искать дальше» goes on.
 */
export function TeamkillsBrowser() {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);
  const [servers, setServers] = useState<readonly ServerRef[]>([]);
  const [scan, setScan] = useState<Scan>(EMPTY_SCAN);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<unknown>(null);
  const generation = useRef(0);

  useEffect(() => {
    listServerRefs()
      .then(setServers)
      .catch(() => undefined);
  }, []);

  const run = useCallback(
    async (from: Scan, signal: AbortSignal, token: number) => {
      setLoading(true);
      setFailure(null);
      let rows = from.rows;
      let cursor = from.cursor;
      let done = false;
      try {
        for (let page = 0; page < MAX_SCAN_PAGES; page += 1) {
          const result = await listEvents(
            {
              ...eventsQuery({ ...filters, kinds: [] }, { cursor, limit: SCAN_LIMIT }),
              types: TEAMKILL_EVENT_TYPES,
            },
            { signal },
          );
          if (token !== generation.current) return;
          rows = [...rows, ...result.items.flatMap((e) => teamkillRow(e) ?? [])];
          cursor = result.next_cursor;
          done = cursor === null;
          setScan({ rows, cursor, done });
          if (done || rows.length >= TARGET_ROWS) break;
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (token === generation.current) setFailure(error);
      } finally {
        if (token === generation.current) setLoading(false);
      }
    },
    [filters],
  );

  useEffect(() => {
    const controller = new AbortController();
    generation.current += 1;
    setScan(EMPTY_SCAN);
    void run(EMPTY_SCAN, controller.signal, generation.current);
    return () => controller.abort();
  }, [run]);

  const continueScan = () => {
    generation.current += 1;
    void run(scan, new AbortController().signal, generation.current);
  };

  const retry = () => {
    generation.current += 1;
    setScan(EMPTY_SCAN);
    void run(EMPTY_SCAN, new AbortController().signal, generation.current);
  };

  const serverName = (id: string) => {
    const name = servers.find((server) => server.id === id)?.name;
    return name ? shortServerName(name) : id.slice(0, 8);
  };
  const loadFailure = failure ? classifyLoadFailure(failure) : null;
  const presetLabel = PRESETS.find((preset) => preset.value === filters.preset)?.label ?? '';

  return (
    <PageContainer>
      <PageHeader
        title="Тимкиллы"
        subtitle="Убийства своих по журналу событий: бэкенд не ведёт отдельной сводки, строки отбираются из событий смерти."
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="w-56">
          <Select
            aria-label="Сервер"
            value={filters.servers[0] ?? ''}
            onChange={(event) =>
              navigate({ servers: event.target.value ? [event.target.value] : [] })
            }
          >
            <option value="">Все серверы</option>
            {servers.map((server) => (
              <option key={server.id} value={server.id}>
                {server.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-40">
          <Select
            aria-label="Период"
            value={filters.preset}
            onChange={(event) => navigate({ preset: event.target.value as typeof filters.preset })}
          >
            {PRESETS.map((preset) => (
              <option key={preset.value} value={preset.value}>
                {preset.label}
              </option>
            ))}
          </Select>
        </div>
        {scan.rows.length > 0 ? (
          <span className="text-xs text-ink-3">Найдено: {scan.rows.length}</span>
        ) : null}
      </div>

      {loadFailure ? (
        <LoadFailureState failure={loadFailure} subject="тимкиллы" onRetry={retry} />
      ) : loading && scan.rows.length === 0 ? (
        <Card padding="none">
          <SkeletonTable rows={6} cols={5} label="Ищем тимкиллы" />
        </Card>
      ) : scan.rows.length === 0 ? (
        <EmptyState
          variant="filtered"
          title={`Тимкиллов за период «${presetLabel.toLowerCase()}» не найдено`}
          description={
            scan.done
              ? 'Просмотрены все события смерти за период.'
              : 'Просмотрена только часть событий — поищите дальше или смените период.'
          }
          action={
            scan.done ? undefined : (
              <Button size="sm" onClick={continueScan}>
                Искать дальше
              </Button>
            )
          }
        />
      ) : (
        <>
          <Card padding="none">
            <Table>
              <TableHead>
                <TableRow>
                  <Th>Время</Th>
                  <Th>Сервер</Th>
                  <Th>Убийца</Th>
                  <Th>Жертва</Th>
                  <Th>Оружие</Th>
                </TableRow>
              </TableHead>
              <TableBody>
                {scan.rows.map((row) => (
                  <TableRow key={row.key}>
                    <Td className="text-xs text-ink-3">
                      <DateTime value={row.at} />
                    </Td>
                    <Td className="text-xs">{serverName(row.serverId)}</Td>
                    <Td className="font-mono text-2xs">{row.killer ?? '—'}</Td>
                    <Td className="font-mono text-2xs">{row.victim ?? '—'}</Td>
                    <Td className="text-xs text-ink-3">{row.weapon ?? '—'}</Td>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
          <div className="mt-3 flex items-center gap-3 text-xs text-ink-3">
            {loading ? (
              <span>Ищем…</span>
            ) : scan.done ? (
              <span>Просмотрены все события смерти за период.</span>
            ) : (
              <Button size="sm" variant="secondary" onClick={continueScan}>
                Искать дальше
              </Button>
            )}
          </div>
        </>
      )}
    </PageContainer>
  );
}
