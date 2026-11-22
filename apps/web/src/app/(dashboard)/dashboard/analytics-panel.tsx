'use client';
import type { ServerOption } from '@squad/shared-types';
import {
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  InlineBanner,
  Skeleton,
  StatTile,
} from '@/components/ui';
import { buildAnalyticsHref } from '@/lib/analytics-window';
import { OutcomeBreakdown, PeakByHourChart, RANKED_FILL, RankedBars } from './analytics-charts';
import {
  ANALYTICS_OVERVIEW_LIMIT,
  analyticsHints,
  type DashboardAnalytics,
  findPeakHour,
  formatDurationRu,
  formatHours,
  outcomeSegments,
  peakScale,
  WINDOW_PRESETS,
} from './analytics-data';
import { AnalyticsToolbar, useAnalyticsWindow } from './analytics-window';

/**
 * Compact overview on the dashboard: four figures, the hourly peak, match
 * outcomes and the top maps and layers. The full breakdown, a custom range
 * and export live on `/statistics`.
 */
export function AnalyticsPanel({ servers }: { servers: ServerOption[] }) {
  const state = useAnalyticsWindow<DashboardAnalytics>('/api/v1/analytics/dashboard', {
    defaultDays: WINDOW_PRESETS[0].days,
    limit: ANALYTICS_OVERVIEW_LIMIT,
  });
  const { data, error, load } = state;
  const analyticsHref = buildAnalyticsHref({
    serverId: state.serverId || null,
    windowDays: state.windowDays,
  });

  const scale = data ? peakScale(data.peak_by_hour) : 1;
  const segments = data ? outcomeSegments(data.match_outcomes) : [];
  const peak = data ? findPeakHour(data.peak_by_hour) : null;
  const hints = data ? analyticsHints(data) : null;
  const maxMap = data ? Math.max(1, ...data.popular_maps.map((m) => m.matches)) : 1;
  const maxLayer = data ? Math.max(1, ...data.popular_layers.map((l) => l.matches)) : 1;
  // Первый ответ ещё не пришёл: диапазон считается после монтирования, до него запрос не уходил.
  const pending = !data;

  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Аналитика"
        actions={
          <ButtonLink href={analyticsHref} variant="plain" size="sm">
            Вся аналитика →
          </ButtonLink>
        }
      />
      <CardBody padding="sm" className="border-b border-line">
        <AnalyticsToolbar servers={servers} window={state} />
      </CardBody>

      {error ? (
        <CardBody>
          <InlineBanner
            tone="crit"
            title="Аналитика не загрузилась"
            description={error}
            action={
              <Button size="sm" onClick={() => void load()}>
                Повторить
              </Button>
            }
          />
        </CardBody>
      ) : pending ? (
        <CardBody className="space-y-4">
          <Skeleton variant="card" label="Загружаем аналитику" />
          <Skeleton variant="block" count={2} />
        </CardBody>
      ) : (
        <CardBody className="space-y-4">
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

          <div className="grid gap-4 lg:grid-cols-12">
            <div className="space-y-4 rounded-card border border-line bg-raised/30 p-4 lg:col-span-7">
              <PeakByHourChart
                peakByHour={data.peak_by_hour}
                scale={scale}
                peakHour={peak?.hour ?? null}
              />
              <div className="border-t border-line pt-4">
                <OutcomeBreakdown total={data.match_outcomes.total} segments={segments} />
              </div>
            </div>
            <div className="space-y-4 lg:col-span-5">
              <div className="space-y-4 rounded-card border border-line p-4">
                <RankedBars
                  title="Популярные карты"
                  rows={data.popular_maps.map((m) => ({ label: m.map, value: m.matches }))}
                  max={maxMap}
                  fill={RANKED_FILL.maps}
                  total={data.summary.total_matches}
                />
                <RankedBars
                  title="Популярные слои"
                  rows={data.popular_layers.map((l) => ({ label: l.layer, value: l.matches }))}
                  max={maxLayer}
                  fill={RANKED_FILL.layers}
                  total={data.summary.total_matches}
                />
              </div>
              <ButtonLink href={analyticsHref} variant="plain" size="sm">
                Все карты и слои →
              </ButtonLink>
            </div>
          </div>
        </CardBody>
      )}
    </Card>
  );
}
