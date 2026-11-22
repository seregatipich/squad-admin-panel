'use client';

import Link from 'next/link';
import { memo } from 'react';
import {
  LogSourceBanner,
  LogSourceEmptyState,
  type LogSourceServer,
  latestByServer,
} from '@/components/LogSourceNotice';
import { ResponsiveList } from '@/components/templates';
import {
  Badge,
  type BadgeTone,
  EmptyState,
  SkeletonTable,
  SortableTh,
  type SortDirection,
  StatusBadge,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { formatDateTimeRu } from '@/lib/format';
import {
  buildMatchDetailHref,
  formatDuration,
  hasNonServerFilters,
  isOpenMatch,
  liveDurationSeconds,
  type MatchFilters,
  type MatchListItem,
  type PillTone,
  SORT_COLUMNS,
  type SortField,
  shortServerName,
  teamPillTone,
  winnerLabel,
} from './helpers';

/**
 * Исход команды подкрашивает бейдж; кто победил, сказано словами в колонке «Победитель» (§5).
 */
const TEAM_TONE: Record<PillTone, BadgeTone> = {
  winner: 'good',
  loser: 'crit',
  neutral: 'neutral',
};

const SORT_DIRECTION_TEXT: Record<SortDirection, string> = {
  asc: 'по возрастанию',
  desc: 'по убыванию',
};

function TicketBadge({
  team,
  faction,
  tickets,
  winner,
}: {
  team: 1 | 2;
  faction: string | null;
  tickets: number | null;
  winner: MatchListItem['winner'];
}) {
  return (
    <Badge tone={TEAM_TONE[teamPillTone(team, winner)]}>
      <span className="inline-flex items-center gap-1">
        <span className="truncate">{faction ?? `Команда ${team}`}</span>
        <span className="tabular-nums">{tickets ?? '—'}</span>
      </span>
    </Badge>
  );
}

export function MatchTable({
  items,
  loading,
  failed,
  filters,
  filtersApplied,
  logSourceServers,
  now,
  onSort,
  onOpen,
  listHref,
}: {
  items: MatchListItem[];
  loading: boolean;
  failed: boolean;
  filters: MatchFilters;
  filtersApplied: boolean;
  /** External servers the list covers; one whose SquadGame.log feed is down explains an empty or frozen list. */
  logSourceServers: readonly LogSourceServer[];
  now: Date;
  onSort: (column: SortField) => void;
  onOpen: (id: string) => void;
  listHref: string;
}) {
  const columnLabel = (column: SortField) =>
    SORT_COLUMNS.find((entry) => entry.value === column)?.label ?? column;

  if (loading && items.length === 0) {
    return (
      <div className="p-3">
        <SkeletonTable rows={8} cols={6} label="Загрузка списка матчей" />
      </div>
    );
  }
  if (!loading && items.length === 0 && failed) return null;
  if (!loading && items.length === 0) {
    const noMatchesYet = (
      <EmptyState
        variant={filtersApplied ? 'filtered' : 'initial'}
        title={filtersApplied ? 'Нет совпадений.' : 'Матчей ещё не было'}
        description={
          filtersApplied
            ? 'Ни один матч не подходит под включённые фильтры.'
            : 'Панель ещё не записала ни одного матча. Запустите сервер и сыграйте раунд.'
        }
      />
    );
    return hasNonServerFilters(filters) ? (
      noMatchesYet
    ) : (
      <LogSourceEmptyState servers={logSourceServers} fallback={noMatchesYet} />
    );
  }

  // An open match may be a ghost the log never closed (#186), so it never dates the data.
  const lastDataAt = latestByServer(
    items.filter((match) => !isOpenMatch(match)),
    (match) => match.server_id,
    (match) => match.started_at,
  );

  return (
    <>
      <div className="space-y-3 p-3 pb-0 empty:hidden">
        <LogSourceBanner servers={logSourceServers} lastDataAt={lastDataAt} />
      </div>
      <ResponsiveList
        label="Матчи"
        framed={false}
        items={items}
        getKey={(match) => match.id}
        renderCard={(match) => (
          <MatchListCard match={match} now={now} onOpen={onOpen} listHref={listHref} />
        )}
        table={
          <Table ariaLabel="Матчи" className="min-w-[640px]">
            <TableHead>
              <tr>
                <Th>Сервер</Th>
                <SortableTh
                  sortKey="layer"
                  activeKey={filters.sort}
                  direction={filters.order}
                  onSort={(key) => onSort(key as SortField)}
                  label={columnLabel('layer')}
                  directionText={SORT_DIRECTION_TEXT}
                />
                <SortableTh
                  sortKey="started_at"
                  activeKey={filters.sort}
                  direction={filters.order}
                  onSort={(key) => onSort(key as SortField)}
                  label={columnLabel('started_at')}
                  directionText={SORT_DIRECTION_TEXT}
                />
                <Th>Команды</Th>
                <SortableTh
                  sortKey="duration_seconds"
                  activeKey={filters.sort}
                  direction={filters.order}
                  onSort={(key) => onSort(key as SortField)}
                  label={
                    // Полное «Длительность» не влезало в 1440: «Победитель» срезался (ревью П4 W7).
                    <>
                      <span aria-hidden="true">Длит.</span>
                      <span className="sr-only">{columnLabel('duration_seconds')}</span>
                    </>
                  }
                  title={columnLabel('duration_seconds')}
                  directionText={SORT_DIRECTION_TEXT}
                  align="right"
                />
                <Th>Победитель</Th>
              </tr>
            </TableHead>
            <TableBody>
              {items.map((match) => (
                <MatchRow
                  key={match.id}
                  match={match}
                  now={now}
                  onOpen={onOpen}
                  listHref={listHref}
                />
              ))}
            </TableBody>
          </Table>
        }
      />
    </>
  );
}

/**
 * Карточка матча на телефоне (§2.D «карточки матча: карта, время, счёт двух команд»): строка 1 —
 * карта и «Идёт», строка 2 — сервер и время, строка 3 — обе команды с тикетами и длительность.
 * Вся карточка — ссылка на матч, как строка таблицы.
 */
function MatchListCard({
  match,
  now,
  onOpen,
  listHref,
}: {
  match: MatchListItem;
  now: Date;
  onOpen: (id: string) => void;
  listHref: string;
}) {
  const open = isOpenMatch(match);
  const duration = open ? liveDurationSeconds(match.started_at, now) : match.duration_seconds;
  return (
    <div className="relative flex min-h-14 flex-col gap-1.5 px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <Link
          href={buildMatchDetailHref(match.id, listHref)}
          onClick={() => onOpen(match.id)}
          className="min-w-0 truncate text-[13px] font-medium text-ink no-underline after:absolute after:inset-0 after:content-[''] hover:text-accent"
        >
          {match.layer ?? 'Карта неизвестна'}
        </Link>
        {open ? <StatusBadge state="good" label="Идёт" pulse /> : null}
        <span className="ml-auto shrink-0 font-mono text-2xs tabular-nums text-ink-3">
          {formatDuration(duration)}
        </span>
      </div>
      <p className="truncate font-mono text-2xs text-ink-3">
        <span title={match.server_name ?? undefined}>{shortServerName(match)}</span>
        {' · '}
        {formatDateTimeRu(match.started_at)}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <TicketBadge
          team={1}
          faction={match.team1_faction}
          tickets={match.team1_tickets}
          winner={match.winner}
        />
        <TicketBadge
          team={2}
          faction={match.team2_faction}
          tickets={match.team2_tickets}
          winner={match.winner}
        />
      </div>
    </div>
  );
}

/**
 * One row of {@link MatchTable}, memoized so the once-a-second `now` tick only re-renders the
 * open match's row: a closed match's row never reads `now`.
 */
const MatchRow = memo(
  function MatchRow({
    match,
    now,
    onOpen,
    listHref,
  }: {
    match: MatchListItem;
    now: Date;
    onOpen: (id: string) => void;
    listHref: string;
  }) {
    const open = isOpenMatch(match);
    const duration = open ? liveDurationSeconds(match.started_at, now) : match.duration_seconds;
    return (
      <TableRow interactive>
        {/* Server and times stay on one line: squeezed into the card they broke into a
            three-line column; a table wider than the card scrolls inside it instead (BUG-6). */}
        <Td className="whitespace-nowrap">
          <Link
            href={buildMatchDetailHref(match.id, listHref)}
            onClick={() => onOpen(match.id)}
            title={match.server_name ?? undefined}
            className="font-medium text-accent no-underline hover:brightness-110"
          >
            {shortServerName(match)}
          </Link>
        </Td>
        <Td>{match.layer ?? '—'}</Td>
        {/* Начало и конец — одна колонка в две строки, обе команды — одна колонка: так все
            колонки помещаются в 1440 без прокрутки вбок (§2.D, W6). */}
        <Td className="whitespace-nowrap text-xs text-ink-3">
          <span className="block">{formatDateTimeRu(match.started_at)}</span>
          <span className="mt-0.5 block">
            {open ? (
              <StatusBadge state="good" label="Идёт" pulse />
            ) : (
              <>
                <span className="sr-only">конец </span>
                <span aria-hidden="true">→ </span>
                {formatDateTimeRu(match.ended_at)}
              </>
            )}
          </span>
        </Td>
        <Td>
          <span className="flex flex-col items-start gap-1">
            <TicketBadge
              team={1}
              faction={match.team1_faction}
              tickets={match.team1_tickets}
              winner={match.winner}
            />
            <TicketBadge
              team={2}
              faction={match.team2_faction}
              tickets={match.team2_tickets}
              winner={match.winner}
            />
          </span>
        </Td>
        <Td numeric className="text-xs">
          {formatDuration(duration)}
        </Td>
        <Td className="text-xs">{winnerLabel(match)}</Td>
      </TableRow>
    );
  },
  (prev, next) => {
    if (
      prev.match !== next.match ||
      prev.onOpen !== next.onOpen ||
      prev.listHref !== next.listHref
    ) {
      return false;
    }
    // A closed match's cells never depend on `now` — only an open one's
    // "Идёт"/duration cell does, so only that row needs to re-render on tick.
    if (!isOpenMatch(next.match)) return true;
    return prev.now.getTime() === next.now.getTime();
  },
);
