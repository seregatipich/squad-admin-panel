'use client';

import Link from 'next/link';
import { type PointerEvent as ReactPointerEvent, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { DownloadLink } from '@/components/DownloadLink';
import {
  Button,
  Card,
  CardBody,
  CardGrid,
  CardHeader,
  EmptyState,
  InlineBanner,
  SegmentedControl,
  Skeleton,
  StatTile,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { ApiError, describeHttpError } from '@/lib/api';
import { useApiResource } from '@/lib/use-polled-resource';

interface ClanStatsChartPoint {
  day: string;
  online_seconds: number;
  boost_seconds: number;
}

interface ClanStatsServerTotal {
  server_id: string;
  server_name: string | null;
  server_slug: string | null;
  online_seconds: number;
}

interface ClanStatsPrimetimeRange {
  label: string;
  start_minutes: number;
  end_minutes: number;
  start_hour: number;
  end_hour: number;
}

interface ClanStatsCombatMember {
  player_id: string;
  canonical_name: string;
  kills: number;
  deaths: number;
  revives: number;
  kd: number;
}

interface ClanStatsResponse {
  clan_id: string;
  from: string;
  to: string;
  roster_size: number;
  chart: ClanStatsChartPoint[];
  totals: {
    online_seconds: number;
    boost_seconds: number;
    primary_server: ClanStatsServerTotal | null;
  };
  primetime: {
    total_seconds: number;
    histogram: number[];
    rolling_average: number[];
    range: ClanStatsPrimetimeRange | null;
  };
  combat: {
    kills: number;
    deaths: number;
    revives: number;
    kd: number;
    top: ClanStatsCombatMember[];
  };
}

type RangePreset = 7 | 30 | 90;

const RANGE_PRESETS: RangePreset[] = [7, 30, 90];
const RANGE_LABELS: Record<RangePreset, string> = {
  7: '7 дней',
  30: '30 дней',
  90: '90 дней',
};

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const ONLINE_COLOR = '#5fa377';
const BOOST_COLOR = '#c99a3e';
const PEAK_COLOR = '#c99a3e';
const PRIMETIME_BAR_COLOR = '#3ecf8e';
const DAY_MS = 86_400_000;

function todayUtcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

function subtractDays(day: string, days: number): string {
  const ms = Date.parse(`${day}T00:00:00.000Z`) - days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

function fmtDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0м';
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}ч ${minutes}м`;
  return `${minutes}м`;
}

/** Structural guard for the parts of the stats response the renderer dereferences. */
function isClanStatsResponse(body: unknown): body is ClanStatsResponse {
  if (typeof body !== 'object' || body === null) return false;
  const { chart, totals, primetime, combat } = body as Partial<ClanStatsResponse>;
  return (
    Array.isArray(chart) &&
    typeof totals === 'object' &&
    totals !== null &&
    typeof primetime === 'object' &&
    primetime !== null &&
    Array.isArray(primetime.histogram) &&
    typeof combat === 'object' &&
    combat !== null &&
    typeof combat.kd === 'number' &&
    Array.isArray(combat.top)
  );
}

function isPeakHour(hour: number, range: ClanStatsPrimetimeRange | null): boolean {
  if (!range) return false;
  const { start_hour: start, end_hour: end } = range;
  if (start <= end) return hour >= start && hour <= end;
  return hour >= start || hour <= end;
}

/**
 * Fetches and renders aggregated clan stats: activity chart, totals, primetime, and combat leaders.
 *
 * @param overviewSlot Узел во вкладке «Обзор»: туда порталом рисуются KPI и график активности из
 *   того же ответа (§2.H «Обзор: онлайн + KPI + график», ревью П6 W13) — без второго запроса.
 */
export default function ClanStatsPanel({
  clanId,
  overviewSlot,
}: {
  clanId: string;
  overviewSlot?: HTMLElement | null;
}) {
  const [range, setRange] = useState<RangePreset>(30);
  const [hoverDay, setHoverDay] = useState<string | null>(null);

  const statsWindow = useMemo(() => {
    const to = todayUtcDay();
    return { from: subtractDays(to, range - 1), to };
  }, [range]);

  // The window is part of the key: an answer for a superseded period never overwrites the current one.
  const query = new URLSearchParams({ from: statsWindow.from, to: statsWindow.to });
  const stats = useApiResource<ClanStatsResponse>(`/api/v1/clans/${clanId}/stats?${query}`, {
    parse: (body) => (isClanStatsResponse(body) ? body : null),
  });
  const { data, loading, refresh } = stats;
  const error = stats.error
    ? stats.error instanceof ApiError
      ? `Не удалось загрузить статистику (${stats.error.status})`
      : describeHttpError(stats.error)
    : null;

  const exportHref = `/api/v1/clans/${clanId}/stats/export?from=${statsWindow.from}&to=${statsWindow.to}&format=csv`;
  const maxDaySeconds = useMemo(
    () =>
      data
        ? Math.max(1, ...data.chart.map((point) => point.online_seconds + point.boost_seconds))
        : 1,
    [data],
  );
  const maxHourSeconds = useMemo(
    () => (data ? Math.max(1, ...data.primetime.histogram) : 1),
    [data],
  );
  const hoverPoint = hoverDay
    ? (data?.chart.find((point) => point.day === hoverDay) ?? null)
    : null;

  // KPI и график: во вкладке «Статистика» и копией из того же ответа в «Обзоре».
  const summary = data ? (
    <>
      <CardGrid cols={4} className="max-sm:grid-cols-2 max-sm:gap-2">
        <StatTile
          size="sm"
          label="Онлайн"
          value={fmtDuration(data.totals.online_seconds)}
          tone="good"
        />
        <StatTile
          size="sm"
          label="Буст"
          value={fmtDuration(data.totals.boost_seconds)}
          tone="warn"
        />
        <StatTile
          size="sm"
          label="Основной сервер"
          value={
            data.totals.primary_server?.server_name ??
            data.totals.primary_server?.server_slug ??
            '—'
          }
          tone="accent"
        />
        <StatTile size="sm" label="Игроков в ростере" value={String(data.roster_size)} />
      </CardGrid>

      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <div className="flex items-center gap-3 text-ink-3">
            <Legend color={ONLINE_COLOR} label="Онлайн" />
            <Legend color={BOOST_COLOR} label="Буст" />
          </div>
          <span className="text-ink-3">
            {hoverPoint ? (
              <span className="tabular-nums">
                {hoverPoint.day} ·{' '}
                <span className="text-good">{fmtDuration(hoverPoint.online_seconds)}</span>
                {hoverPoint.boost_seconds > 0 ? (
                  <>
                    {' '}
                    ·{' '}
                    <span className="text-warn">буст {fmtDuration(hoverPoint.boost_seconds)}</span>
                  </>
                ) : null}
              </span>
            ) : (
              `${data.from} — ${data.to}`
            )}
          </span>
        </div>
        <ActivityChart
          chart={data.chart}
          maxSeconds={maxDaySeconds}
          hoverDay={hoverDay}
          onHover={setHoverDay}
        />
      </div>
    </>
  ) : null;

  return (
    <>
      {overviewSlot && data
        ? createPortal(
            <Card padding="none">
              <CardHeader title={`Активность клана · ${RANGE_LABELS[range]}`} />
              <CardBody className="space-y-4">{summary}</CardBody>
            </Card>,
            overviewSlot,
          )
        : null}
      <Card padding="none">
        <CardHeader
          title="Статистика клана"
          actions={
            <>
              <SegmentedControl
                size="sm"
                ariaLabel="Период статистики"
                value={String(range)}
                onChange={(next) => setRange(Number(next) as RangePreset)}
                items={RANGE_PRESETS.map((preset) => ({
                  value: String(preset),
                  label: RANGE_LABELS[preset],
                }))}
              />
              <DownloadLink href={exportHref} size="sm">
                Экспорт CSV
              </DownloadLink>
            </>
          }
        />

        <CardBody className="space-y-4">
          {error ? (
            <InlineBanner
              tone="crit"
              title="Не удалось загрузить статистику"
              description={error}
              action={
                <Button size="sm" onClick={() => void refresh()}>
                  Повторить
                </Button>
              }
            />
          ) : loading || !data ? (
            <>
              <Skeleton variant="card" label="Загружаем статистику клана" />
              <Skeleton variant="block" count={2} />
            </>
          ) : (
            <>
              {summary}

              <div className="space-y-2 rounded-card border border-line bg-raised/40 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold text-ink">Праймтайм клана</h3>
                  {data.primetime.range ? (
                    <span className="inline-flex items-center gap-2 rounded-sm border border-warn/30 bg-warn/10 px-2.5 py-1">
                      <span
                        aria-hidden="true"
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ backgroundColor: PEAK_COLOR }}
                      />
                      <span className="font-mono text-xs text-warn">
                        {data.primetime.range.label}
                      </span>
                    </span>
                  ) : (
                    <span className="text-xs text-ink-3">Недостаточно данных.</span>
                  )}
                </div>
                <div className="flex items-end gap-px" style={{ height: 56 }}>
                  {HOURS.map((hour) => {
                    const seconds = data.primetime.histogram[hour] ?? 0;
                    const heightPct = (seconds / maxHourSeconds) * 100;
                    const peak = isPeakHour(hour, data.primetime.range);
                    return (
                      <div
                        key={hour}
                        title={`${String(hour).padStart(2, '0')}:00 — ${fmtDuration(seconds)}`}
                        className="flex flex-1 items-end self-stretch"
                      >
                        <span
                          className="w-full rounded-sm"
                          style={{
                            height: `${Math.max(seconds > 0 ? 4 : 0, heightPct)}%`,
                            backgroundColor: peak ? PEAK_COLOR : PRIMETIME_BAR_COLOR,
                            opacity: 0.85,
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex justify-between text-2xs tabular-nums text-ink-3">
                  {[0, 6, 12, 18, 23].map((hour) => (
                    <span key={hour}>{String(hour).padStart(2, '0')}</span>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-semibold text-ink">Топ по фрагам</h3>
                  <span className="text-xs text-ink-3">
                    K/D клана:{' '}
                    <span className="tabular-nums text-ink-2">{data.combat.kd.toFixed(2)}</span>
                  </span>
                </div>
                {data.combat.top.length === 0 ? (
                  <EmptyState
                    title="Нет данных о бое"
                    description="За выбранный период у клана нет боевой статистики."
                  />
                ) : (
                  <Table ariaLabel="Топ участников клана по фрагам">
                    <TableHead sticky={false}>
                      <TableRow>
                        <Th>Участник</Th>
                        <Th align="right">Фраги</Th>
                        <Th align="right">Смерти</Th>
                        <Th align="right">Воскрешения</Th>
                        <Th align="right">K/D</Th>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {data.combat.top.map((member) => (
                        <TableRow key={member.player_id} interactive>
                          <Td>
                            <Link
                              href={`/all-players/${member.player_id}`}
                              className="inline-flex items-center text-accent no-underline hover:brightness-110 pointer-coarse:min-h-10"
                            >
                              {member.canonical_name}
                            </Link>
                          </Td>
                          <Td numeric>{member.kills}</Td>
                          <Td numeric className="text-ink-2">
                            {member.deaths}
                          </Td>
                          <Td numeric className="text-ink-2">
                            {member.revives}
                          </Td>
                          <Td numeric className="text-ink-2">
                            {member.kd.toFixed(2)}
                          </Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            </>
          )}
        </CardBody>
      </Card>
    </>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span
        aria-hidden="true"
        className="inline-block h-2.5 w-2.5 rounded-sm"
        style={{ backgroundColor: color }}
      />
      {label}
    </span>
  );
}

function ActivityChart({
  chart,
  maxSeconds,
  hoverDay,
  onHover,
}: {
  chart: ClanStatsChartPoint[];
  maxSeconds: number;
  hoverDay: string | null;
  onHover: (day: string | null) => void;
}) {
  if (chart.length === 0) {
    return (
      <EmptyState
        title="Нет данных о присутствии"
        description="За выбранный период участники клана не заходили на серверы."
      />
    );
  }
  const labelStep = Math.max(1, Math.ceil(chart.length / 8));
  return (
    <div className="space-y-1">
      {/* На телефоне столбики по 6–7px: касание и горизонтальный «скраб» пальцем по всей
          полосе выбирают ближайший день, вертикальная прокрутка страницы остаётся (ревью П4 W9). */}
      <div
        className="flex touch-pan-y items-end gap-px"
        style={{ height: 120 }}
        onPointerLeave={(event) => {
          // Палец «уходит» сразу после касания — выбранный день оставляем видимым.
          if (event.pointerType !== 'touch') onHover(null);
        }}
        onPointerDown={(event) => scrubToDay(event, chart, onHover)}
        onPointerMove={(event) => scrubToDay(event, chart, onHover)}
      >
        {chart.map((point) => {
          const onlinePct = (point.online_seconds / maxSeconds) * 100;
          const boostPct = (point.boost_seconds / maxSeconds) * 100;
          const isHovered = hoverDay === point.day;
          return (
            <button
              type="button"
              key={point.day}
              aria-label={`${point.day}: онлайн ${fmtDuration(point.online_seconds)}`}
              onPointerEnter={() => onHover(point.day)}
              onFocus={() => onHover(point.day)}
              onBlur={() => onHover(null)}
              className="flex flex-1 flex-col items-stretch justify-end self-stretch bg-transparent"
              style={{ opacity: hoverDay === null || isHovered ? 1 : 0.5 }}
            >
              {point.boost_seconds > 0 ? (
                <span
                  className="w-full rounded-t-sm"
                  style={{ height: `${boostPct}%`, backgroundColor: BOOST_COLOR }}
                />
              ) : null}
              <span
                className="w-full"
                style={{
                  height: `${Math.max(point.online_seconds > 0 ? 2 : 0, onlinePct)}%`,
                  backgroundColor: ONLINE_COLOR,
                  borderRadius: point.boost_seconds > 0 ? 0 : '2px 2px 0 0',
                }}
              />
            </button>
          );
        })}
      </div>
      <div className="flex text-2xs tabular-nums text-ink-3">
        {chart.map((point, index) => (
          <span key={point.day} className="flex-1 text-center">
            {index % labelStep === 0 ? point.day.slice(5) : ''}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Касанием выбирает день под пальцем по координате X (мышь работает через `onPointerEnter`). */
function scrubToDay(
  event: ReactPointerEvent<HTMLDivElement>,
  chart: ClanStatsChartPoint[],
  onHover: (day: string | null) => void,
) {
  if (event.pointerType !== 'touch' || chart.length === 0) return;
  const rect = event.currentTarget.getBoundingClientRect();
  if (rect.width <= 0) return;
  const ratio = (event.clientX - rect.left) / rect.width;
  const index = Math.min(chart.length - 1, Math.max(0, Math.floor(ratio * chart.length)));
  const point = chart[index];
  if (point) onHover(point.day);
}
