'use client';

import Link from 'next/link';
import { useMemo } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  Badge,
  Card,
  DateTime,
  EmptyState,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  Toolbar,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { classifyLoadFailure } from '@/lib/data/access';
import type { ServerRef } from '@/lib/data/dto';
import { listServerRefs } from '@/lib/data/servers';
import {
  getLeaderboard,
  LEADERBOARD_METRICS,
  LEADERBOARD_PERIODS,
  type LeaderboardDto,
  listSeasons,
  type SeasonDto,
} from '@/lib/data/stats';
import { usePolledResource } from '@/lib/use-polled-resource';
import { useUrlFilters } from '@/lib/use-url-filters';
import {
  buildQueryString,
  formatValue,
  leaderboardQuery,
  METRIC_LABELS,
  PERIOD_LABELS,
  parseFilters,
  seasonLabel,
  VALUE_HEADINGS,
} from './helpers';

const NO_SERVERS: readonly ServerRef[] = [];
const NO_SEASONS: readonly SeasonDto[] = [];

/** Top 100 of one metric: `GET /leaderboards` with the period, metric, server and season selectors. */
export function LeaderboardsBrowser() {
  const { filters, navigate } = useUrlFilters(parseFilters, buildQueryString);
  const servers =
    usePolledResource('leaderboards:servers', () => listServerRefs()).data ?? NO_SERVERS;
  const seasons =
    usePolledResource(filters.period === 'season' ? 'leaderboards:seasons' : null, () =>
      listSeasons(),
    ).data ?? NO_SEASONS;

  const query = useMemo(() => leaderboardQuery(filters), [filters]);
  const board = usePolledResource<LeaderboardDto>(
    `leaderboard:${JSON.stringify(query)}`,
    (signal) => getLeaderboard(query, { signal }),
  );
  const metric = board.data?.metric ?? filters.metric;
  const noSeason =
    board.error instanceof ApiError && board.error.status === 404 && filters.period === 'season';

  return (
    <div className="space-y-4">
      <Toolbar
        filters={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Показатель"
              size="sm"
              value={filters.metric}
              onChange={(event) =>
                navigate({ metric: event.target.value as (typeof LEADERBOARD_METRICS)[number] })
              }
            >
              {LEADERBOARD_METRICS.map((metric) => (
                <option key={metric} value={metric}>
                  {METRIC_LABELS[metric]}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Период"
              size="sm"
              value={filters.period}
              onChange={(event) =>
                navigate({
                  period: event.target.value as (typeof LEADERBOARD_PERIODS)[number],
                  season: '',
                })
              }
            >
              {LEADERBOARD_PERIODS.map((period) => (
                <option key={period} value={period}>
                  {PERIOD_LABELS[period]}
                </option>
              ))}
            </Select>
            {filters.period === 'season' ? (
              <Select
                aria-label="Сезон"
                size="sm"
                value={filters.season}
                onChange={(event) => navigate({ season: event.target.value })}
              >
                <option value="">Текущий сезон</option>
                {seasons.map((season) => (
                  <option key={season.id} value={String(season.id)}>
                    {seasonLabel(season)}
                  </option>
                ))}
              </Select>
            ) : null}
            <Select
              aria-label="Сервер"
              size="sm"
              value={filters.server}
              onChange={(event) => navigate({ server: event.target.value })}
            >
              <option value="">Все серверы</option>
              {servers.map((server) => (
                <option key={server.id} value={server.id}>
                  {server.name}
                </option>
              ))}
            </Select>
          </div>
        }
        summary={
          board.data?.computed_at ? (
            <span>
              Рассчитано: <DateTime value={board.data.computed_at} />
              {board.data.frozen ? ' · итог сезона, таблица закрыта' : ''}
            </span>
          ) : undefined
        }
      />

      {board.loading ? (
        <Card padding="none">
          <div className="p-3">
            <SkeletonTable rows={10} cols={3} label="Загружаем таблицу лидеров" />
          </div>
        </Card>
      ) : noSeason ? (
        <EmptyState
          title={filters.season ? 'Сезон не найден' : 'Сейчас нет активного сезона'}
          description={
            filters.season
              ? 'Такого сезона нет. Выберите другой в списке.'
              : 'Таблица сезона появится, когда сезон начнётся. Пока доступны день, неделя, месяц и всё время.'
          }
        />
      ) : board.error && !board.data ? (
        <LoadFailureState
          failure={classifyLoadFailure(board.error)}
          subject="таблицу лидеров"
          onRetry={() => void board.refresh()}
        />
      ) : board.data && board.data.rows.length === 0 ? (
        <EmptyState
          title={
            board.data.computed_at === null ? 'Таблица ещё не рассчитана' : 'В таблице пока никого'
          }
          description={
            board.data.computed_at === null
              ? 'Для этого периода и показателя расчёт ещё не выполнялся. Загляните позже.'
              : 'За выбранный период по этому показателю нет игроков.'
          }
        />
      ) : board.data ? (
        <Card padding="none">
          <Table ariaLabel={`Топ по показателю «${METRIC_LABELS[board.data.metric]}»`}>
            <TableHead>
              <TableRow>
                <Th>Место</Th>
                <Th>Игрок</Th>
                <Th>{VALUE_HEADINGS[board.data.metric]}</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {board.data.rows.map((place) => (
                <TableRow key={place.rank}>
                  <Td className="w-16 font-mono text-xs text-ink-3">{place.rank}</Td>
                  <Td>
                    <Link
                      href={`/all-players/${place.player_id}`}
                      className="text-ink underline-offset-2 hover:underline"
                    >
                      {place.name ?? `#${place.player_id}`}
                    </Link>
                    {place.name === '[erased]' ? (
                      <span className="ml-2">
                        <Badge size="sm">данные удалены</Badge>
                      </span>
                    ) : null}
                  </Td>
                  <Td className="whitespace-nowrap">{formatValue(metric, place.value)}</Td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
