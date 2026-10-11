'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  InlineBanner,
  Select,
  StatTile,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { CHART_AXIS, CHART_GRID, CHART_SERIES, CHART_TOOLTIP_STYLE } from '@/lib/chart-tokens';
import { describeLoadError } from '@/lib/load-error';
import { useApiResource } from '@/lib/use-polled-resource';
import {
  buildReportsAnalyticsQuery,
  formatAccuracy,
  formatDurationRu,
  formatTrendDay,
  REPORTS_WINDOW_PRESETS,
  type ReportAnalytics,
  reportsWindowRange,
} from './analytics-data';
import {
  isRecidivist,
  REPORTER_SPAM_LABEL,
  REPORTER_TRUSTED_LABEL,
  recidivistBadgeLabel,
} from './helpers';

interface ServerOption {
  id: string;
  display_name: string;
}

/** Aggregating a multi-day window is heavier than the panel's usual reads. */
const ANALYTICS_TIMEOUT_MS = 30_000;

/** What the last successful load was requested with: the data on screen and the CSV link describe exactly this. */
interface AppliedQuery {
  serverId: string;
  from: string;
  to: string;
}

/**
 * REPORT-5 (#115) reports analytics view: SLA/status breakdowns, trend,
 * top targets/reporters, CSV export. Gated by `can_handle_reports` on the
 * server; this component self-hides (renders nothing) on 401/403 so
 * non-handlers never see it, matching the other player-card/panel sections.
 */
export function ReportsAnalytics() {
  const serversResource = useApiResource<{ items?: ServerOption[] }>('/api/v1/servers');
  const servers = serversResource.data?.items ?? [];
  const [serverId, setServerId] = useState<string>('');
  const [windowDays, setWindowDays] = useState<number>(REPORTS_WINDOW_PRESETS[1].days);
  const [data, setData] = useState<ReportAnalytics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<AppliedQuery | null>(null);
  const [hidden, setHidden] = useState(false);
  const requestRef = useRef(0);
  const serverSelectId = useId();
  const windowSelectId = useId();

  // The window ends «now», so it is recomputed on every load (mount, server or
  // period change, «Повторить») instead of being frozen per `windowDays`; the
  // same goes for the CSV link, which follows the last successful load. A
  // request counter drops the answer of any request that is no longer the
  // newest.
  const load = useCallback(async () => {
    const requestId = ++requestRef.current;
    const { from, to } = reportsWindowRange(windowDays);
    setLoading(true);
    setError(null);
    try {
      const result = await apiResult<ReportAnalytics>(
        `/api/v1/analytics/reports${buildReportsAnalyticsQuery({ serverId: serverId || null, from, to })}`,
        { timeoutMs: ANALYTICS_TIMEOUT_MS },
      );
      if (requestRef.current !== requestId) return;
      if (!result.ok) {
        if (result.error.status === 401 || result.error.status === 403) {
          setHidden(true);
          return;
        }
        setError(describeLoadError(result.error));
        return;
      }
      setData(result.data);
      setApplied({ serverId, from, to });
    } catch (e) {
      if (requestRef.current === requestId) setError(describeLoadError(e));
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [serverId, windowDays]);

  useEffect(() => {
    void load();
  }, [load]);

  if (hidden) return null;

  const csvHref = applied
    ? `/api/v1/analytics/reports${buildReportsAnalyticsQuery({
        serverId: applied.serverId || null,
        from: applied.from,
        to: applied.to,
        format: 'csv',
      })}`
    : null;
  // A handler who has resolved nothing has no resolution time; charting it as
  // 0 s would read as an instant response.
  const slaRows = (data?.by_handler ?? []).flatMap((row) =>
    row.avg_resolution_seconds === null
      ? []
      : [{ name: row.name ?? row.player_id.slice(0, 8), seconds: row.avg_resolution_seconds }],
  );

  return (
    <Card as="section" padding="none">
      <CardHeader
        title="Аналитика жалоб"
        count={loading ? 'обновляем…' : undefined}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor={serverSelectId}>
              Сервер
            </label>
            <Select
              id={serverSelectId}
              size="sm"
              value={serverId}
              onChange={(e) => setServerId(e.target.value)}
              className="w-auto"
            >
              <option value="">Все серверы</option>
              {servers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.display_name}
                </option>
              ))}
            </Select>
            <label className="sr-only" htmlFor={windowSelectId}>
              Период
            </label>
            <Select
              id={windowSelectId}
              size="sm"
              value={windowDays}
              onChange={(e) => setWindowDays(Number(e.target.value))}
              className="w-auto"
            >
              {REPORTS_WINDOW_PRESETS.map((preset) => (
                <option key={preset.days} value={preset.days}>
                  {preset.label}
                </option>
              ))}
            </Select>
            {/* Выгрузка идёт прямой ссылкой на API, а не переходом внутри
                приложения, поэтому это обычный <a download>, а не ButtonLink. */}
            {csvHref ? (
              <a
                href={csvHref}
                download
                className="inline-flex h-7 items-center rounded-ctl border border-line bg-raised px-2.5 text-2xs font-medium text-ink no-underline transition-colors duration-150 hover:bg-line-2"
              >
                Скачать CSV
              </a>
            ) : (
              <Button size="sm" disabled>
                Скачать CSV
              </Button>
            )}
          </div>
        }
      />

      {error ? (
        <div className="p-4">
          <InlineBanner
            tone="crit"
            title="Не удалось загрузить аналитику"
            description={error}
            action={
              <Button size="sm" onClick={() => void load()}>
                Повторить
              </Button>
            }
          />
        </div>
      ) : !data ? (
        <EmptyState title="Нет данных" description="Аналитика по жалобам ещё не собрана." />
      ) : data.summary.total === 0 ? (
        <EmptyState
          variant="filtered"
          title="За выбранный период жалоб нет"
          description="Расширьте период или снимите фильтр по серверу."
        />
      ) : (
        <div className="space-y-6 p-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile label="Всего жалоб" value={data.summary.total.toLocaleString('ru-RU')} />
            <StatTile
              label="Ожидают / в работе"
              value={`${data.summary.by_status.pending} / ${data.summary.by_status.in_review}`}
            />
            <StatTile
              label="Решены / отклонены"
              value={`${data.summary.by_status.resolved} / ${data.summary.by_status.rejected}`}
            />
            <StatTile
              label="Среднее / медианное время"
              value={`${formatDurationRu(data.summary.avg_resolution_seconds)} / ${formatDurationRu(
                data.summary.median_resolution_seconds,
              )}`}
            />
          </div>

          <div>
            <h3 className="mb-2 text-[13px] font-semibold text-ink">Динамика жалоб</h3>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={data.trend}>
                <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID} />
                <XAxis
                  dataKey="day"
                  tickFormatter={formatTrendDay}
                  stroke={CHART_AXIS}
                  minTickGap={24}
                />
                <YAxis allowDecimals={false} stroke={CHART_AXIS} />
                <Tooltip
                  contentStyle={CHART_TOOLTIP_STYLE}
                  labelFormatter={(day) => formatTrendDay(String(day))}
                />
                <Line
                  type="monotone"
                  dataKey="count"
                  stroke={CHART_SERIES.ram}
                  strokeWidth={1.5}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Диаграмма всегда рисовала `by_handler`, а называлась «по серверам»
              и пряталась по `by_server`. Считать её по серверам нельзя: в
              `by_server` нет `avg_resolution_seconds` — время решения есть
              только у модератора. Название и условие приведены к данным. */}
          {slaRows.length > 0 ? (
            <div>
              <h3 className="mb-2 text-[13px] font-semibold text-ink">
                Среднее время решения по модераторам (SLA)
              </h3>
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={slaRows}>
                  <CartesianGrid strokeDasharray="3 3" stroke={CHART_GRID} />
                  <XAxis dataKey="name" stroke={CHART_AXIS} />
                  <YAxis stroke={CHART_AXIS} tickFormatter={(v: number) => formatDurationRu(v)} />
                  <Tooltip
                    contentStyle={CHART_TOOLTIP_STYLE}
                    formatter={(v) => formatDurationRu(typeof v === 'number' ? v : null)}
                  />
                  <Bar dataKey="seconds" fill={CHART_SERIES.cpu} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : null}

          <div className="grid gap-6 lg:grid-cols-2">
            <div>
              <h3 className="mb-2 text-[13px] font-semibold text-ink">Топ целей</h3>
              {data.top_targets.length === 0 ? (
                <p className="text-xs text-ink-3">Нет данных.</p>
              ) : (
                <Table dense ariaLabel="Игроки, на которых чаще всего жалуются">
                  <TableHead>
                    <TableRow>
                      <Th>Игрок</Th>
                      <Th>30 дн</Th>
                      <Th>90 дн</Th>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {data.top_targets.map((row) => (
                      <TableRow key={row.player_id}>
                        <Td>{row.name ?? row.player_id}</Td>
                        <Td className="text-ink-2">{row.count_30d}</Td>
                        <Td>
                          {isRecidivist(row.count_90d) ? (
                            <Badge tone="warn" size="sm">
                              {recidivistBadgeLabel(row.count_90d)}
                            </Badge>
                          ) : (
                            <span className="text-ink-2">{row.count_90d}</span>
                          )}
                        </Td>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>

            <div>
              <h3 className="mb-2 text-[13px] font-semibold text-ink">Топ репортёров</h3>
              {data.top_reporters.length === 0 ? (
                <p className="text-xs text-ink-3">Нет данных.</p>
              ) : (
                <Table dense ariaLabel="Игроки, чаще всего подающие жалобы">
                  <TableHead>
                    <TableRow>
                      <Th>Игрок</Th>
                      <Th>Точность</Th>
                      <Th>Статус</Th>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {data.top_reporters.map((row) => (
                      <TableRow key={row.player_id}>
                        <Td>{row.name ?? row.player_id}</Td>
                        <Td className="text-ink-2">{formatAccuracy(row.accuracy)}</Td>
                        <Td>
                          <div className="flex gap-1">
                            {row.trusted ? (
                              <Badge tone="good" size="sm">
                                {REPORTER_TRUSTED_LABEL}
                              </Badge>
                            ) : null}
                            {row.spam_flagged ? (
                              <Badge tone="crit" size="sm">
                                {REPORTER_SPAM_LABEL}
                              </Badge>
                            ) : null}
                          </div>
                        </Td>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
