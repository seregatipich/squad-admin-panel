'use client';

import { useEffect, useMemo, useState } from 'react';
import { DownloadLink } from '@/components/DownloadLink';
import {
  Button,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  EmptyState,
  InlineBanner,
  Skeleton,
  StatTile,
  TextInput,
  Toolbar,
} from '@/components/ui';
import { ANALYTICS_RANGE_INVALID, type AnalyticsRangeMode } from '@/lib/analytics-window';
import {
  OutcomeBreakdown,
  PeakByHourChart,
  RANKED_FILL,
  RankedBars,
} from '../dashboard/analytics-charts';
import {
  ANALYTICS_PAGE_LIMIT,
  analyticsHints,
  type DashboardAnalytics,
  findPeakHour,
  formatDurationRu,
  formatHour,
  formatHours,
  hoursPerPlayer,
  outcomeSegments,
  peakScale,
} from '../dashboard/analytics-data';
import { useAnalyticsWindow } from '../dashboard/analytics-window';

/**
 * Match, presence and map breakdown for the statistics page. The page owns
 * the server and the dates; this block only reads them and asks
 * `GET /api/v1/analytics/dashboard` for the full map and layer lists.
 */
export function MatchAnalytics({
  serverId,
  range,
}: {
  serverId: string;
  /** Served window, or `null` until the page has computed one. */
  range: { from: string; to: string } | null;
}) {
  const rangeMode = useMemo<AnalyticsRangeMode>(() => {
    if (!range) return ANALYTICS_RANGE_INVALID;
    return { kind: 'fixed', from: range.from, to: range.to };
  }, [range]);

  const state = useAnalyticsWindow<DashboardAnalytics>('/api/v1/analytics/dashboard', {
    defaultDays: 30,
    initialServerId: serverId,
    limit: ANALYTICS_PAGE_LIMIT,
    rangeMode,
  });
  const { setServerId } = state;

  useEffect(() => {
    setServerId(serverId);
  }, [serverId, setServerId]);

  const [query, setQuery] = useState('');
  const { data, error, load } = state;
  const hints = data ? analyticsHints(data) : null;
  const peak = data ? findPeakHour(data.peak_by_hour) : null;
  const perPlayer = data
    ? hoursPerPlayer(data.summary.total_online_hours, data.summary.unique_players)
    : null;
  const needle = query.trim().toLowerCase();
  const maps = (data?.popular_maps ?? []).filter((row) => row.map.toLowerCase().includes(needle));
  const layers = (data?.popular_layers ?? []).filter((row) =>
    row.layer.toLowerCase().includes(needle),
  );
  const emptyLabel = needle ? 'Ничего не найдено.' : 'Нет данных.';

  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Сводка матчей"
        actions={
          <>
            {state.csvHref && !state.error && !state.loading ? (
              <DownloadLink href={state.csvHref} size="sm" download>
                CSV сводки
              </DownloadLink>
            ) : (
              <Button size="sm" disabled>
                CSV сводки
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => state.exportJson('analytics-dashboard.json')}
              disabled={!state.data}
            >
              JSON сводки
            </Button>
          </>
        }
      />
      <CardBody className="space-y-4">
        {error ? (
          <InlineBanner
            tone="crit"
            title="Сводка не загрузилась"
            description={error}
            action={
              <Button size="sm" onClick={() => void load()}>
                Повторить
              </Button>
            }
          />
        ) : !data ? (
          <Card>
            <Skeleton variant="card" label="Загружаем сводку" />
          </Card>
        ) : data.summary.total_matches === 0 && data.summary.unique_players === 0 ? (
          <Card>
            <EmptyState
              title="Матчей за период нет"
              description="За выбранные дни панель не записала ни матчей, ни игрового времени."
            />
          </Card>
        ) : (
          <>
            <CardGrid cols={4}>
              <StatTile
                label="Матчей"
                value={data.summary.total_matches.toLocaleString('ru-RU')}
                hint={hints?.matchesPerDay}
              />
              <StatTile
                label="Часов онлайн"
                value={formatHours(data.summary.total_online_hours)}
                hint={hints?.hoursPerPlayer}
              />
              <StatTile
                label="Уникальных игроков"
                value={data.summary.unique_players.toLocaleString('ru-RU')}
                hint={hints?.peakOnline}
              />
              <StatTile
                label="Средняя длительность"
                value={formatDurationRu(data.summary.avg_match_duration_seconds)}
                hint={hints?.countedMatches}
              />
            </CardGrid>

            <CardGrid cols={3}>
              <StatTile
                label="Пиковый час"
                value={peak ? formatHour(peak.hour) : '—'}
                hint={
                  peak
                    ? `${peak.peak_players.toLocaleString('ru-RU')} игроков, UTC`
                    : 'Онлайна не было'
                }
              />
              <StatTile
                label="На игрока"
                value={perPlayer == null ? '—' : formatHours(perPlayer)}
                hint="Среднее игровое время"
              />
              <StatTile
                label="С победителем"
                value={
                  hints?.decidedMatches ? hints.decidedMatches.replace('С победителем: ', '') : '—'
                }
                hint="Доля матчей, где названа победившая команда"
              />
            </CardGrid>

            <Card padding="none">
              <CardHeader title="Онлайн и исходы" />
              <CardBody className="space-y-4">
                <PeakByHourChart
                  peakByHour={data.peak_by_hour}
                  scale={peakScale(data.peak_by_hour)}
                  peakHour={peak?.hour ?? null}
                  tall
                />
                <div className="border-t border-line pt-4">
                  <OutcomeBreakdown
                    total={data.match_outcomes.total}
                    segments={outcomeSegments(data.match_outcomes)}
                  />
                </div>
              </CardBody>
            </Card>

            <Toolbar
              filters={
                <div className="w-64">
                  <TextInput
                    aria-label="Поиск карты или слоя"
                    placeholder="Карта или слой"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </div>
              }
              actions={
                query ? (
                  <Button size="sm" onClick={() => setQuery('')}>
                    Сбросить
                  </Button>
                ) : undefined
              }
            />

            <div className="grid gap-4 lg:grid-cols-2">
              <Card padding="none">
                <CardHeader title="Популярные карты" count={maps.length} />
                <CardBody>
                  <div className="max-h-96 overflow-y-auto">
                    <RankedBars
                      title=""
                      rows={maps.map((row) => ({ label: row.map, value: row.matches }))}
                      max={Math.max(1, ...maps.map((row) => row.matches))}
                      fill={RANKED_FILL.maps}
                      total={data.summary.total_matches}
                      emptyLabel={emptyLabel}
                    />
                  </div>
                </CardBody>
              </Card>
              <Card padding="none">
                <CardHeader title="Популярные слои" count={layers.length} />
                <CardBody>
                  <div className="max-h-96 overflow-y-auto">
                    <RankedBars
                      title=""
                      rows={layers.map((row) => ({ label: row.layer, value: row.matches }))}
                      max={Math.max(1, ...layers.map((row) => row.matches))}
                      fill={RANKED_FILL.layers}
                      total={data.summary.total_matches}
                      emptyLabel={emptyLabel}
                    />
                  </div>
                </CardBody>
              </Card>
            </div>
          </>
        )}
      </CardBody>
    </Card>
  );
}
