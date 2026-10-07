'use client';

import { useId } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatAbsolute } from '@/components/ui';
import {
  CHART_AREA_OPACITY,
  CHART_AXIS,
  CHART_GRID,
  CHART_SERIES,
  CHART_TOOLTIP_STYLE,
} from '@/lib/chart-tokens';

export type MetricKey = 'cpu' | 'ram' | 'disk' | 'net';

export interface MetricPoint {
  ts: number;
  cpu: number;
  ram_pct: number;
  disk_pct: number;
  rx: number;
  tx: number;
}

/** Панель говорит по-русски, поэтому и время в графиках форматируется по-русски. */
const LOCALE = 'ru-RU';

/**
 * Подпись деления оси времени. Локаль задана явно: `toLocaleTimeString()` без
 * неё отдаёт формат хозяйской машины, и соседние графики панели показывают
 * одно и то же время по-разному.
 */
const tickFmt = (t: number) =>
  new Date(t).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * Время в подсказке. Раньше здесь печаталась ISO-строка (`2026-08-22T09:14:05.123Z`) —
 * машинный формат в чужом часовом поясе, который оператору приходилось
 * пересчитывать в уме. Теперь это тот же абсолютный формат, что и во всей
 * панели.
 */
const tooltipLabelFmt = (t: unknown) => formatAbsolute(t as number, LOCALE) ?? '—';

/** Тонкая ось: без линии и делений, только маленькая подпись. */
const AXIS_PROPS = { stroke: CHART_AXIS, tickLine: false, axisLine: false, fontSize: 11 } as const;

/** Заливка под линией: от CHART_AREA_OPACITY до полной прозрачности. */
function AreaGradient({ id, color }: { id: string; color: string }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={color} stopOpacity={CHART_AREA_OPACITY} />
      <stop offset="100%" stopColor={color} stopOpacity={0} />
    </linearGradient>
  );
}

export default function MetricHistoryChart({
  metric,
  data,
}: {
  metric: MetricKey;
  data: MetricPoint[];
}) {
  const uid = `fill-${useId().replace(/:/g, '')}`;
  if (metric === 'cpu' || metric === 'ram' || metric === 'disk') {
    const dataKey = metric === 'cpu' ? 'cpu' : metric === 'ram' ? 'ram_pct' : 'disk_pct';
    const color =
      metric === 'cpu' ? CHART_SERIES.cpu : metric === 'ram' ? CHART_SERIES.ram : CHART_SERIES.disk;
    return (
      <ResponsiveContainer width="100%" height={300}>
        <AreaChart data={data}>
          <defs>
            <AreaGradient id={`${uid}-${metric}`} color={color} />
          </defs>
          <CartesianGrid stroke={CHART_GRID} strokeOpacity={0.6} vertical={false} />
          <XAxis dataKey="ts" tickFormatter={tickFmt} minTickGap={48} {...AXIS_PROPS} />
          <YAxis domain={[0, 100]} unit="%" {...AXIS_PROPS} />
          <Tooltip
            contentStyle={CHART_TOOLTIP_STYLE}
            labelFormatter={tooltipLabelFmt}
            formatter={(v) => (typeof v === 'number' ? `${v.toFixed(2)}%` : String(v))}
          />
          <Area
            type="monotone"
            dataKey={dataKey}
            stroke={color}
            strokeWidth={1.5}
            fill={`url(#${uid}-${metric})`}
            dot={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={300}>
      <AreaChart data={data}>
        <defs>
          <AreaGradient id={`${uid}-rx`} color={CHART_SERIES.rx} />
          <AreaGradient id={`${uid}-tx`} color={CHART_SERIES.tx} />
        </defs>
        <CartesianGrid stroke={CHART_GRID} strokeOpacity={0.6} vertical={false} />
        <XAxis dataKey="ts" tickFormatter={tickFmt} minTickGap={48} {...AXIS_PROPS} />
        <YAxis tickFormatter={(v: number) => `${(v / 1024).toFixed(0)} KB/s`} {...AXIS_PROPS} />
        <Tooltip
          contentStyle={CHART_TOOLTIP_STYLE}
          labelFormatter={tooltipLabelFmt}
          formatter={(v, name) => [
            typeof v === 'number' ? `${(v / 1024).toFixed(2)} KB/s` : String(v),
            name === 'rx' ? 'Вход' : 'Выход',
          ]}
        />
        <Area
          type="monotone"
          dataKey="rx"
          stroke={CHART_SERIES.rx}
          strokeWidth={1.5}
          fill={`url(#${uid}-rx)`}
          dot={false}
        />
        <Area
          type="monotone"
          dataKey="tx"
          stroke={CHART_SERIES.tx}
          strokeWidth={1.5}
          fill={`url(#${uid}-tx)`}
          dot={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
