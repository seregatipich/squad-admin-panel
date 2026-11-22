'use client';

import type { ServerListResponse, ServerOption } from '@squad/shared-types';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DownloadLink } from '@/components/DownloadLink';
import {
  LogSourceBanner,
  LogSourceEmptyState,
  scopeLogSources,
  toLogSourceServers,
} from '@/components/LogSourceNotice';
import {
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  DateField,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  StatTile,
  Toolbar,
} from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { serverColor } from '@/lib/server-color';
import { useMediaQuery } from '@/lib/use-media-query';
import { useApiResource } from '@/lib/use-polled-resource';
import { RANKED_FILL, RankedBars } from '../dashboard/analytics-charts';
import {
  buildStatisticsQuery,
  customRangeProblem,
  type DrillTarget,
  describeStatisticsError,
  drillDownHref,
  effectiveWindowLabel,
  formatMetric,
  hourLabel,
  presetRange,
  RANGE_PRESETS,
  type RangePreset,
  type StatisticsResponse,
  type StatisticsSeries,
  stackedTotal,
  weekdayLabel,
} from './helpers';
import { MatchAnalytics } from './MatchAnalytics';

const REVOKE_URL_DELAY_MS = 10_000;
// Statistics aggregate a whole date range, heavier than the panel's usual reads.
const STATISTICS_TIMEOUT_MS = 30_000;

const StackedSeriesChart = dynamic(
  () => import('./StatisticsCharts').then((mod) => mod.StackedSeriesChart),
  { ssr: false, loading: () => <ChartSkeleton /> },
);
const ModesDoughnut = dynamic(() => import('./StatisticsCharts').then((mod) => mod.ModesDoughnut), {
  ssr: false,
  loading: () => <ChartSkeleton />,
});

function ChartSkeleton() {
  return <Skeleton variant="card" label="Загружаем график" />;
}

function presetFromSearch(search: { get(name: string): string | null }): RangePreset {
  const days = search.get('days');
  if (days === '7') return 'week';
  if (days === '30') return '30days';
  if (days === '90') return '90days';
  if (days === 'custom') return 'custom';
  return '30days';
}

/** Address of the current server and period, so the header trail can name the server. */
function statisticsHref(params: {
  serverId: string;
  preset: RangePreset;
  from: string;
  to: string;
}): string {
  const query = new URLSearchParams();
  if (params.serverId) query.set('server', params.serverId);
  const days =
    params.preset === 'week'
      ? '7'
      : params.preset === '30days'
        ? '30'
        : params.preset === '90days'
          ? '90'
          : params.preset === 'custom'
            ? 'custom'
            : null;
  if (days) query.set('days', days);
  if (params.preset === 'custom') {
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
  }
  const suffix = query.toString();
  return suffix ? `/statistics?${suffix}` : '/statistics';
}

export function StatisticsBrowser({
  canViewEvents = true,
  canViewAnalytics = false,
}: {
  /** Daily series from `GET /api/v1/statistics` (`events:view`). */
  canViewEvents?: boolean;
  /** Match summary from `GET /api/v1/analytics/dashboard` (`server:view`). */
  canViewAnalytics?: boolean;
} = {}) {
  const router = useRouter();
  const search = useSearchParams();
  const urlServer = search.get('server') ?? '';
  const serversResource = useApiResource<ServerListResponse>('/api/v1/servers');
  const servers = useMemo<ServerOption[]>(
    () =>
      (serversResource.data?.items ?? []).map((item) => ({
        id: item.id,
        display_name: item.display_name,
      })),
    [serversResource.data],
  );
  const [serverId, setServerId] = useState(urlServer);
  const serverFilter = useMemo(() => (serverId ? [serverId] : []), [serverId]);
  const logSourceServers = useMemo(
    () => scopeLogSources(toLogSourceServers(serversResource.data?.items), serverFilter),
    [serversResource.data, serverFilter],
  );
  const [preset, setPreset] = useState<RangePreset>(() => presetFromSearch(search));
  const phone = useMediaQuery('(max-width: 639px)', false);
  const [customFrom, setCustomFrom] = useState(search.get('from') ?? '');
  const [customTo, setCustomTo] = useState(search.get('to') ?? '');
  const [data, setData] = useState<StatisticsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Guards against out-of-order responses: each `load()` gets the next id and a response is applied only if no newer call started.
  const requestIdRef = useRef(0);

  // `presetRange` reads the clock; computing it in render would make server and client HTML disagree (hydration mismatch), so it is read after mount.
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  // A custom range the API would silently rewrite is explained instead of sent.
  const rangeProblem = preset === 'custom' ? customRangeProblem(customFrom, customTo) : null;
  useEffect(() => {
    if (rangeProblem) {
      requestIdRef.current += 1;
      setRange(null);
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    setRange(presetRange(preset, new Date(), customFrom, customTo));
  }, [preset, customFrom, customTo, rangeProblem]);

  // The header switcher writes `?server=` without going through this select.
  useEffect(() => {
    setServerId(urlServer);
  }, [urlServer]);

  const replaceAddress = useCallback(
    (next: { serverId: string; preset: RangePreset; from: string; to: string }) => {
      router.replace(statisticsHref(next), { scroll: false });
    },
    [router],
  );

  const load = useCallback(async () => {
    if (!canViewEvents || !range) return;
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError(null);
    try {
      const query = buildStatisticsQuery({ from: range.from, to: range.to, servers: serverFilter });
      const body = await apiFetch<StatisticsResponse>(`/api/v1/statistics${query}`, {
        timeoutMs: STATISTICS_TIMEOUT_MS,
      });
      if (requestIdRef.current !== requestId) return;
      setData(body);
    } catch (e) {
      if (requestIdRef.current !== requestId) return;
      setError(describeStatisticsError(e));
    } finally {
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, [range, serverFilter, canViewEvents]);

  useEffect(() => {
    void load();
  }, [load]);

  const csvHref = `/api/v1/statistics${buildStatisticsQuery({
    from: range?.from,
    to: range?.to,
    servers: serverFilter,
    format: 'csv',
  })}`;

  const exportJson = useCallback(() => {
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'statistics.json';
    // Скачивание стартует асинхронно: немедленный revoke даёт пустой файл в Safari.
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_URL_DELAY_MS);
  }, [data]);

  const knownServerIds = useMemo(() => servers.map((s) => s.id), [servers]);
  const chartServers = data?.servers ?? [];

  const chooseServer = (next: string) => {
    setServerId(next);
    replaceAddress({ serverId: next, preset, from: customFrom, to: customTo });
  };

  const choosePreset = (next: RangePreset) => {
    setPreset(next);
    replaceAddress({ serverId, preset: next, from: customFrom, to: customTo });
  };

  const windowLabel = data ? `Данные за период: ${effectiveWindowLabel(data)}` : undefined;

  return (
    <PageContainer>
      <PageHeader
        title="Статистика"
        subtitle={windowLabel}
        actions={
          canViewEvents ? (
            <>
              {range ? (
                <DownloadLink href={csvHref} download>
                  CSV
                </DownloadLink>
              ) : (
                <Button size="sm" disabled>
                  CSV
                </Button>
              )}
              <Button size="sm" onClick={exportJson} disabled={!data}>
                JSON
              </Button>
            </>
          ) : undefined
        }
      />

      <Toolbar
        summary={loading ? 'Обновляем…' : undefined}
        filters={
          <>
            <div className="w-56 max-sm:w-auto max-sm:min-w-0 max-sm:flex-1">
              <Select
                aria-label="Сервер"
                size="sm"
                value={serverId}
                onChange={(event) => chooseServer(event.target.value)}
              >
                <option value="">Все серверы</option>
                {servers.map((server) => (
                  <option key={server.id} value={server.id}>
                    {server.display_name}
                  </option>
                ))}
              </Select>
            </div>

            {/* §2.E (P3): на телефоне пресеты не влезают в ряд — там период выбирается списком. */}
            {phone ? (
              <div className="min-w-0 flex-1">
                <Select
                  aria-label="Период"
                  size="sm"
                  value={preset}
                  onChange={(event) => choosePreset(event.target.value as RangePreset)}
                >
                  {RANGE_PRESETS.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <div className="min-w-0 max-w-full">
                <SegmentedControl
                  ariaLabel="Период"
                  size="sm"
                  value={preset}
                  onChange={(value) => choosePreset(value as RangePreset)}
                  items={RANGE_PRESETS.map((entry) => ({
                    value: entry.value,
                    label: entry.label,
                  }))}
                />
              </div>
            )}

            {preset === 'custom' ? (
              <>
                <DateField
                  aria-label="Начало периода"
                  className="w-32"
                  value={customFrom}
                  onChange={(from) => {
                    setCustomFrom(from);
                    replaceAddress({ serverId, preset, from, to: customTo });
                  }}
                />
                <DateField
                  aria-label="Конец периода"
                  className="w-32"
                  value={customTo}
                  onChange={(to) => {
                    setCustomTo(to);
                    replaceAddress({ serverId, preset, from: customFrom, to });
                  }}
                />
              </>
            ) : null}
          </>
        }
      />

      {rangeProblem ? (
        <InlineBanner tone="warn" title="Период не выбран" description={rangeProblem} />
      ) : !canViewEvents ? null : error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить статистику"
          description={error}
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : !data ? (
        loading || range === null ? (
          <Card>
            <Skeleton variant="card" count={2} label="Загрузка статистики" />
          </Card>
        ) : (
          <Card>
            <LogSourceEmptyState
              servers={logSourceServers}
              fallback={
                <EmptyState
                  title="Нет данных."
                  description="За выбранный период панель ничего не записала."
                />
              }
            />
          </Card>
        )
      ) : (
        <div className="space-y-4">
          <LogSourceBanner servers={logSourceServers} />
          {/* На телефоне KPI 2×2, а не по одному на экран (§2.E). */}
          <CardGrid cols={4} className="max-sm:grid-cols-2 max-sm:gap-3">
            <StatTile
              size="sm"
              label="Средний онлайн"
              value={formatMetric(data.population.avg_online.kpi.avg)}
              hint={`Максимум ${formatMetric(data.population.avg_online.kpi.max)}`}
            />
            <StatTile
              size="sm"
              label="Пик онлайна"
              value={formatMetric(data.population.peak_online.kpi.max)}
              hint="Самый высокий день"
            />
            <StatTile
              size="sm"
              label="Матчей"
              value={formatMetric(data.matches.by_day.kpi.total)}
              hint={`В среднем ${formatMetric(data.matches.by_day.kpi.avg)} в день`}
            />
            <StatTile
              size="sm"
              label="Новых игроков"
              value={formatMetric(data.community.new_players.kpi.total)}
              hint={`В среднем ${formatMetric(data.community.new_players.kpi.avg)} в день`}
            />
          </CardGrid>
          <ServerLegend servers={chartServers} knownServerIds={knownServerIds} />

          <Block title="Население">
            <ChartCard
              title="Средний онлайн за день"
              series={data.population.avg_online}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
              drill="events"
            />
            <ChartCard
              title="Пик онлайна за день"
              series={data.population.peak_online}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
              drill="events"
            />
            <ChartCard
              title="Средняя очередь за день"
              series={data.population.avg_queue}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
            />
            <ChartCard
              title="Онлайн по часам суток (UTC)"
              series={data.population.by_hour}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={hourLabel}
            />
            <ChartCard
              title="Онлайн по дням недели"
              series={data.population.by_weekday}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={weekdayLabel}
            />
          </Block>

          <Block title="Матчи">
            <ChartCard
              title="Матчей за день"
              additive
              series={data.matches.by_day}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
              drill="events"
            />
            <Card as="section" padding="none">
              <CardHeader title="Режимы" headingLevel={3} />
              <CardBody>
                {data.matches.modes.length === 0 ? (
                  <EmptyState title="Нет данных." />
                ) : (
                  <ModesDoughnut modes={data.matches.modes} />
                )}
              </CardBody>
            </Card>
            <MapRanks rows={data.matches.maps} />
          </Block>

          <Block title="Сообщество">
            <ChartCard
              title="Новых игроков за день"
              additive
              series={data.community.new_players}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
              drill="events"
            />
            <ChartCard
              title="Сообщений чата за день"
              additive
              series={data.community.chat_messages}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
              drill="chat"
            />
            <ChartCard
              title="Тимкиллов за день"
              additive
              series={data.community.teamkills}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
              drill="combat-log"
            />
          </Block>

          <Block title="Модерация">
            <ChartCard
              title="Наказаний за день"
              additive
              series={data.moderation.punishments}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
              drill="external-bans"
            />
            <ChartCard
              title="Средний онлайн админов"
              series={data.moderation.avg_admins}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
            />
            <ChartCard
              title="Пик онлайна админов"
              series={data.moderation.peak_admins}
              servers={chartServers}
              knownServerIds={knownServerIds}
              labelOf={dayLabel}
            />
          </Block>
        </div>
      )}

      {canViewAnalytics && !rangeProblem ? (
        <MatchAnalytics serverId={serverId} range={range} />
      ) : null}
    </PageContainer>
  );
}

function dayLabel(key: string): string {
  return key.slice(5);
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card as="section" padding="none">
      <CardHeader title={title} />
      <CardBody>
        <CardGrid cols={2}>{children}</CardGrid>
      </CardBody>
    </Card>
  );
}

function ServerLegend({
  servers,
  knownServerIds,
}: {
  servers: Array<{ server_id: string; display_name: string }>;
  knownServerIds: string[];
}) {
  if (servers.length === 0) {
    return <p className="text-xs text-ink-3">Ни один сервер не попал в выборку.</p>;
  }
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
      {servers.map((server) => (
        <li key={server.server_id} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-sm"
            style={{ background: serverColor(server.server_id, knownServerIds) }}
          />
          <span>{server.display_name}</span>
        </li>
      ))}
    </ul>
  );
}

/*
 * Мемоизирован: смена сервера и периода меняет данные карточки только когда
 * приходит новый ответ, а пропсы (серия, серверы, модульные `labelOf`) до
 * этого остаются теми же.
 */
const ChartCard = memo(function ChartCard({
  title,
  series,
  servers,
  knownServerIds,
  labelOf,
  drill,
  additive = false,
}: {
  title: string;
  series: StatisticsSeries;
  servers: Array<{ server_id: string; display_name: string }>;
  knownServerIds: string[];
  labelOf: (key: string) => string;
  drill?: DrillTarget;
  /** Точки суммируются осмысленно (счётчики); у средних и пиков «Всего» не показывается. */
  additive?: boolean;
}) {
  const [drillHref, setDrillHref] = useState<string | null>(null);

  // Ссылка относится к прошлой выборке: после смены данных такого столбца может не быть.
  // biome-ignore lint/correctness/useExhaustiveDependencies: сбрасываем при каждой новой серии
  useEffect(() => setDrillHref(null), [series]);

  const kpi = `Среднее ${formatMetric(series.kpi.avg)} · Максимум ${formatMetric(series.kpi.max)}${
    additive ? ` · Всего ${formatMetric(stackedTotal(series))}` : ''
  }`;

  return (
    <Card as="section" padding="none">
      <CardHeader headingLevel={3} title={title} description={kpi} />
      <CardBody className="space-y-2">
        {series.totals.length === 0 || servers.length === 0 ? (
          <EmptyState title="Нет данных." />
        ) : (
          <StackedSeriesChart
            series={series}
            servers={servers}
            knownServerIds={knownServerIds}
            labelOf={labelOf}
            onDrill={
              drill
                ? (serverId, key) =>
                    setDrillHref(drillDownHref(drill, serverId, /^\d{4}-/.test(key) ? key : null))
                : undefined
            }
          />
        )}
        {drillHref ? (
          <ButtonLink href={drillHref} variant="plain" size="sm">
            Открыть выбранный срез →
          </ButtonLink>
        ) : null}
      </CardBody>
    </Card>
  );
});

function MapRanks({ rows }: { rows: Array<{ map: string; matches: number }> }) {
  const max = Math.max(1, ...rows.map((row) => row.matches));
  return (
    <Card as="section" padding="none">
      <CardHeader title="Топ боевых карт" headingLevel={3} count={rows.length || undefined} />
      <CardBody>
        <RankedBars
          title=""
          rows={rows.slice(0, 12).map((row) => ({ label: row.map, value: row.matches }))}
          max={max}
          fill={RANKED_FILL.maps}
        />
      </CardBody>
    </Card>
  );
}
