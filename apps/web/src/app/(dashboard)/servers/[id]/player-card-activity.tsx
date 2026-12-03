'use client';
import { useMemo } from 'react';
import { Button, SegmentedControl } from '@/components/ui';
import { type DailyPresence, type PresenceDayTotals, presenceDays } from '@/lib/presence-daily';
import { DailyBarsChart } from '../../all-players/[id]/DailyBarsChart';
import {
  formatPlayedHours,
  PRESENCE_RANGES,
  type PresenceRange,
  type ProfilePlayer,
} from './player-card-helpers';

/** «Онлайн» на графике — игра и сидинг вместе; буст — отдельным сегментом. */
const onlineSeconds = (day: PresenceDayTotals) => (day.play_minutes + day.seed_minutes) * 60;
const boostSeconds = (day: PresenceDayTotals) => day.boost_minutes * 60;

export function PlayerActivity({
  profile,
  matches,
  online,
  series,
  range,
  failed,
  onRetry,
  onRangeChange,
}: {
  profile: ProfilePlayer | null;
  matches: number | null;
  /** `online_servers` профиля не пуст. */
  online: boolean;
  series: readonly DailyPresence[];
  range: PresenceRange;
  failed: boolean;
  onRetry: () => void;
  onRangeChange: (value: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
      <dl className="grid grid-cols-3 gap-2 sm:grid-cols-1">
        <StatPill
          label="Онлайн"
          value={
            profile?.total_time_played_seconds != null
              ? formatPlayedHours(profile.total_time_played_seconds)
              : '—'
          }
          hint={online ? 'сейчас в игре' : undefined}
        />
        <StatPill
          label="Часы в Steam"
          value={
            profile?.steam_playtime_minutes
              ? formatPlayedHours(profile.steam_playtime_minutes * 60)
              : '—'
          }
        />
        <StatPill label="Матчи" value={matches !== null ? String(matches) : '—'} />
      </dl>
      <PresenceChart
        series={series}
        range={range}
        failed={failed}
        onRetry={onRetry}
        onRangeChange={onRangeChange}
      />
    </div>
  );
}

function StatPill({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-ctl border border-line bg-raised px-2.5 py-2 text-center">
      <dd className="text-lg font-semibold tabular-nums text-ink">{value}</dd>
      <dt className="text-2xs text-ink-3">
        {label}
        {hint ? <span className="ml-1 text-good">· {hint}</span> : null}
      </dt>
    </div>
  );
}

/**
 * График активности: stacked-бары «онлайн + буст» по дням за выбранный
 * диапазон (30/90/365). Чистый SVG без зависимостей; ось Y — сетка по часам
 * (`niceHourMax` подбирает круглый максимум), наведение на столбец показывает
 * точные часы строкой над графиком — тот же паттерн, что в профиле игрока.
 * Сам график данные не тянет — серию грузит карточка; при её сбое вместо
 * пустых столбцов (они читались бы как «не играл») показывается ошибка с повтором.
 */
function PresenceChart({
  series,
  range,
  failed,
  onRetry,
  onRangeChange,
}: {
  series: readonly DailyPresence[];
  range: PresenceRange;
  failed: boolean;
  onRetry: () => void;
  onRangeChange: (value: string) => void;
}) {
  const dayCount = Number(range);
  const shown = useMemo(() => presenceDays(series, dayCount, Date.now()), [series, dayCount]);

  return (
    <figure className="flex flex-col rounded-card border border-line bg-raised/50 p-3">
      <figcaption className="mb-1 flex flex-wrap items-center justify-between gap-2 text-2xs text-ink-3">
        <span className="inline-flex items-center gap-3">
          Активность
          <SegmentedControl
            items={PRESENCE_RANGES.map((r) => ({ value: r.value, label: r.label }))}
            value={range}
            onChange={onRangeChange}
            size="sm"
            ariaLabel="Диапазон графика активности"
          />
        </span>
        <span className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2 rounded-[2px] bg-accent" /> онлайн
          </span>
          <span className="inline-flex items-center gap-1">
            <i className="inline-block size-2 rounded-[2px] bg-good" /> буст
          </span>
        </span>
      </figcaption>
      {failed ? (
        <div
          role="alert"
          className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center text-xs text-ink-3"
        >
          <p>Не удалось загрузить график активности.</p>
          <Button size="sm" onClick={onRetry}>
            Повторить
          </Button>
        </div>
      ) : (
        <DailyBarsChart
          days={shown}
          ariaLabel={`График ежедневной активности за ${dayCount} дней`}
          segmentsOf={(d) => [
            { seconds: onlineSeconds(d), className: 'fill-accent/80' },
            { seconds: boostSeconds(d), className: 'fill-good/80' },
          ]}
          barTitle={(d) =>
            `${d.day}: онлайн ${formatPlayedHours(onlineSeconds(d))}${
              d.boost_minutes > 0 ? `, буст ${formatPlayedHours(boostSeconds(d))}` : ''
            }`
          }
          readout={(active) =>
            active ? (
              <span className="tabular-nums text-ink-2">
                {active.day} ·{' '}
                <span className="text-accent">{formatPlayedHours(onlineSeconds(active))}</span>
                {active.boost_minutes > 0 ? (
                  <span className="text-good">
                    {' '}
                    · буст {formatPlayedHours(boostSeconds(active))}
                  </span>
                ) : null}
              </span>
            ) : (
              <span className="text-ink-3">Наведите на столбец или выберите день стрелками</span>
            )
          }
        />
      )}
    </figure>
  );
}
