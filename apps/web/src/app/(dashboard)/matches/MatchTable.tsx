'use client';

import Link from 'next/link';
import {
  Badge,
  Button,
  DateTime,
  EmptyState,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import type { MatchDto } from '@/lib/data/matches';
import {
  durationSeconds,
  endReasonLabel,
  formatDuration,
  formatTickets,
  isRunning,
  layerLabel,
  matchHref,
  winnerLabel,
} from './helpers';

/** Table of the loaded matches with its loading and empty states. */
export function MatchTable({
  items,
  loading,
  failed,
  filtersApplied,
  defaultWindow,
  serverNames,
  layerNames,
  backHref,
  onResetFilters,
}: {
  items: readonly MatchDto[];
  loading: boolean;
  /** The request failed: an empty list then means "unknown", not "no matches". */
  failed: boolean;
  filtersApplied: boolean;
  /** No period chosen: the backend lists the last 24 hours, and an empty list speaks about them. */
  defaultWindow: boolean;
  serverNames: ReadonlyMap<string, string>;
  layerNames: ReadonlyMap<string, string>;
  /** The list URL the detail page links back to. */
  backHref: string;
  onResetFilters: () => void;
}) {
  if (loading && items.length === 0) {
    return (
      <div className="p-3">
        <SkeletonTable rows={8} cols={6} label="Загружаем список матчей" />
      </div>
    );
  }
  if (!loading && items.length === 0 && failed) return null;
  if (!loading && items.length === 0) {
    return (
      <EmptyState
        variant={filtersApplied ? 'filtered' : 'initial'}
        title={
          filtersApplied
            ? 'Ничего не нашлось'
            : defaultWindow
              ? 'За последние 24 часа матчей нет'
              : 'Матчей пока нет'
        }
        description={
          filtersApplied
            ? defaultWindow
              ? 'За последние 24 часа ни один матч не подходит под фильтры. Более ранние — через «Период».'
              : 'Ни один матч не подходит под выбранные фильтры.'
            : 'Более ранние матчи — через «Период». Новые появятся здесь, как только серверы их сыграют.'
        }
        action={filtersApplied ? <Button onClick={onResetFilters}>Сбросить фильтр</Button> : null}
      />
    );
  }
  return (
    <Table ariaLabel="Матчи">
      <TableHead>
        <TableRow>
          <Th>Начало</Th>
          <Th>Сервер</Th>
          <Th>Карта</Th>
          <Th>Длительность</Th>
          <Th>Победитель</Th>
          <Th>Итог</Th>
        </TableRow>
      </TableHead>
      <TableBody>
        {items.map((match) => {
          const running = isRunning(match);
          const tickets = formatTickets(match.tickets);
          return (
            <TableRow key={match.id}>
              <Td className="whitespace-nowrap">
                <Link
                  href={matchHref(match.id, backHref)}
                  className="text-ink underline-offset-2 hover:underline"
                >
                  <DateTime value={match.started_at} />
                </Link>
              </Td>
              <Td className="text-ink-2">{serverNames.get(match.server_id) ?? '—'}</Td>
              <Td>
                <span title={match.layer}>{layerLabel(match.layer, layerNames)}</span>
                {match.game_mode ? (
                  <span className="ml-2 text-xs text-ink-3">{match.game_mode}</span>
                ) : null}
              </Td>
              <Td className="whitespace-nowrap text-ink-2">
                {running ? 'Идёт' : formatDuration(durationSeconds(match))}
              </Td>
              <Td className="whitespace-nowrap">{winnerLabel(match)}</Td>
              <Td className="whitespace-nowrap">
                {running ? (
                  <Badge size="sm" tone="accent">
                    Идёт сейчас
                  </Badge>
                ) : match.ended_normally === false ? (
                  <Badge size="sm" tone="warn" title={endReasonLabel(match.end_reason)}>
                    {endReasonLabel(match.end_reason)}
                  </Badge>
                ) : (
                  <span className="text-ink-2">{tickets ? `Билеты ${tickets}` : '—'}</span>
                )}
              </Td>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
