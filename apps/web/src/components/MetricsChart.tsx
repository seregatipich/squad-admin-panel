'use client';

import { Card, EmptyState } from '@/components/ui';
import { CHART_AREA_OPACITY, CHART_AXIS, CHART_FRAME, CHART_GRID } from '@/lib/chart-tokens';

interface Point {
  timestamp: string;
  value: number;
}

interface Props {
  points: Point[];
  label: string;
  unit: string;
  color: string;
  /** Minimum top of the Y axis; grows to fit the data when a value exceeds it. */
  maxY?: number;
  formatValue?: (v: number) => string;
}

const W = 600;
const H = 160;
const PAD = { top: 10, right: 10, bottom: 20, left: 50 };
const INNER_W = W - PAD.left - PAD.right;
const INNER_H = H - PAD.top - PAD.bottom;

function defaultFormat(v: number): string {
  if (v >= 1_073_741_824) return `${(v / 1_073_741_824).toFixed(1)} GB`;
  if (v >= 1_048_576) return `${(v / 1_048_576).toFixed(0)} MB`;
  if (v >= 1024) return `${(v / 1024).toFixed(0)} KB`;
  return `${v.toFixed(1)}`;
}

/** Служебный ярлык над значением — единственное место, где §1 разрешает капслок. */
const LABEL_CLASS = 'text-2xs uppercase tracking-[0.1em] text-ink-3';

/**
 * Карточка одной метрики: ярлык, текущее значение и линия за период.
 *
 * Цвет линии приходит пропсом и различает соседние метрики, а не оценивает их
 * (§5); оценку даёт шкала слева.
 */
export function MetricsChart({ points, label, unit, color, maxY, formatValue }: Props) {
  const fmt = formatValue ?? defaultFormat;

  if (points.length === 0) {
    return (
      <Card>
        <span className={LABEL_CLASS}>{label}</span>
        <EmptyState title="Нет данных" description="За выбранный период измерений не было." />
      </Card>
    );
  }

  const values = points.map((p) => p.value);
  const dataMax = Math.max(...values);
  // `maxY` is a floor, not a ceiling: container CPU is summed across cores and can exceed 100 %.
  const yMax = maxY === undefined ? dataMax * 1.1 || 1 : Math.max(maxY, dataMax);
  const yMin = 0;

  // Scale X by timestamp so missing samples show as a gap instead of being squeezed together.
  const times = points.map((p) => new Date(p.timestamp).getTime());
  const firstTime = times[0] ?? 0;
  const timeSpan = (times[times.length - 1] ?? 0) - firstTime;
  const xScale = (i: number) => {
    if (timeSpan > 0) return PAD.left + (((times[i] ?? 0) - firstTime) / timeSpan) * INNER_W;
    return PAD.left + (i / (points.length - 1 || 1)) * INNER_W;
  };
  const yScale = (v: number) => PAD.top + INNER_H - ((v - yMin) / (yMax - yMin)) * INNER_H;

  const pathD = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xScale(i).toFixed(1)} ${yScale(p.value).toFixed(1)}`)
    .join(' ');

  const currentValue = values[values.length - 1] ?? 0;
  const lastX = xScale(points.length - 1).toFixed(1);
  const firstX = xScale(0).toFixed(1);
  const baseY = (PAD.top + INNER_H).toFixed(1);
  const areaD = `${pathD} L ${lastX} ${baseY} L ${firstX} ${baseY} Z`;
  const gradientId = `metric-fill-${label.replace(/\W+/g, '-')}`;

  return (
    <Card>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <span className={LABEL_CLASS}>{label}</span>
        <span className="font-mono text-[17px] font-medium tabular-nums" style={{ color }}>
          {fmt(currentValue)} {unit}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        // Без «none»: растянутый по ширине график врёт наклоном — одна и та же
        // нагрузка выглядит обвалом на узкой карточке и полкой на широкой.
        className="h-auto w-full"
        role="img"
        aria-label={label}
      >
        <title>{label}</title>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={CHART_AREA_OPACITY} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <line
          x1={PAD.left}
          y1={PAD.top + INNER_H}
          x2={PAD.left + INNER_W}
          y2={PAD.top + INNER_H}
          stroke={CHART_FRAME}
          strokeWidth="1"
        />
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const y = yScale(yMin + frac * (yMax - yMin));
          const val = yMin + frac * (yMax - yMin);
          return (
            <g key={frac}>
              <line
                x1={PAD.left}
                y1={y}
                x2={PAD.left + INNER_W}
                y2={y}
                stroke={CHART_GRID}
                strokeOpacity="0.6"
                strokeWidth="0.5"
              />
              <text x={PAD.left - 4} y={y + 3} textAnchor="end" fill={CHART_AXIS} fontSize="11">
                {fmt(val)}
              </text>
            </g>
          );
        })}
        <path d={pathD} fill="none" stroke={color} strokeWidth="1.5" />
        <path d={areaD} fill={`url(#${gradientId})`} stroke="none" />
      </svg>
    </Card>
  );
}
