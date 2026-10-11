'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  EmptyState,
  InlineBanner,
  SegmentedControl,
  Skeleton,
  StatTile,
  StatusDot,
} from '@/components/ui';
import { describeLoadError } from '@/lib/load-error';
import { useApiResource } from '@/lib/use-polled-resource';
import { DailyBarsChart } from './DailyBarsChart';
import { fmtDuration, MODE_HEX } from './presence';
import {
  buildDailyBars,
  DAILY_RANGE_LABELS,
  DAILY_RANGES,
  type DailyBar,
  type DailyPresenceResponse,
  type DailyRange,
  liveElapsedLabel,
} from './presence-chart';

const RANGE_ITEMS = DAILY_RANGES.map((preset) => ({
  value: String(preset),
  label: DAILY_RANGE_LABELS[preset],
}));

/**
 * «Онлайн по дням» chart with the «Наиграно» tile.
 *
 * The range is the resource key: a change aborts the request in flight and a
 * retried request can never answer after — and overwrite — the range selected
 * since (#451). The tile shows a skeleton while loading and a dash on error,
 * never a made-up zero (#454).
 */
export function PresenceChart({ playerId }: { playerId: string }) {
  const [range, setRange] = useState<DailyRange>(30);
  const { data, error, refresh } = useApiResource<DailyPresenceResponse>(
    `/api/v1/players/${encodeURIComponent(playerId)}/presence/daily?range=${range}`,
  );

  const bars = useMemo(() => (data ? buildDailyBars(data.series, data.from, data.to) : []), [data]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h3 className="text-[13px] font-semibold text-ink">Онлайн по дням</h3>
          <LiveBadge live={data?.live ?? null} />
        </div>
        <SegmentedControl
          ariaLabel="Период графика онлайна"
          size="sm"
          items={RANGE_ITEMS}
          value={String(range)}
          onChange={(value) => setRange(Number(value) as DailyRange)}
        />
      </div>

      {data ? (
        <PlaytimeCard totalSeconds={data.total_time_played_seconds} />
      ) : error ? (
        <StatTile label="Наиграно" value="—" hint="Нет данных" />
      ) : (
        <Skeleton variant="card" label="Загрузка наигранного времени" />
      )}

      {error ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить онлайн по дням"
          description={describeLoadError(error)}
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      ) : !data ? (
        <Skeleton variant="card" label="Загрузка онлайна по дням" />
      ) : (
        <DailyBarChart bars={bars} />
      )}
    </div>
  );
}

function PlaytimeCard({ totalSeconds }: { totalSeconds: number }) {
  return (
    <StatTile
      label="Наиграно"
      value={fmtDuration(totalSeconds)}
      hint={`${totalSeconds.toLocaleString('ru-RU')} сек всего`}
    />
  );
}

function LiveBadge({ live }: { live: DailyPresenceResponse['live'] | null }) {
  const [now, setNow] = useState<number>(() => Date.now());
  const sinceMs = live?.since ? Date.parse(live.since) : null;

  useEffect(() => {
    if (!live?.online || sinceMs === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live?.online, sinceMs]);

  if (!live?.online || sinceMs === null) {
    return <StatusDot state="idle" size="sm" label="Оффлайн" />;
  }

  // Пульсация здесь означает ровно одно: счётчик идёт прямо сейчас (§9).
  return (
    <StatusDot state="good" size="sm" pulse label={`Онлайн · ${liveElapsedLabel(sinceMs, now)}`} />
  );
}

function DailyBarChart({ bars }: { bars: DailyBar[] }) {
  if (bars.length === 0) {
    return (
      <EmptyState
        title="Данных за период нет"
        description="Нет данных о присутствии за выбранный период."
      />
    );
  }

  return (
    <DailyBarsChart
      days={bars}
      ariaLabel="График онлайна по дням"
      segmentsOf={(bar) => [{ seconds: bar.total_seconds, fill: MODE_HEX.online }]}
      readout={(active) =>
        active ? (
          <span className="tabular-nums text-ink-2">
            {active.day} · <span className="text-good">{fmtDuration(active.total_seconds)}</span>
            {active.boost_seconds > 0 ? ` · буст ${fmtDuration(active.boost_seconds)}` : ''}
            {active.queue_seconds > 0 ? ` · очередь ${fmtDuration(active.queue_seconds)}` : ''}
            {active.seed_seconds > 0 ? ` · сид ${fmtDuration(active.seed_seconds)}` : ''}
          </span>
        ) : (
          <span className="text-ink-3">Наведите на столбец для точных чисел</span>
        )
      }
    />
  );
}
