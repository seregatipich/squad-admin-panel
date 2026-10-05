import type { ReactNode } from 'react';

export type RingGaugeTone = 'accent' | 'good' | 'warn' | 'crit';

/* Явные словари вместо `stroke-${tone}`: Tailwind читает исходники как текст
   и не увидит класс, собранный во время выполнения. */
const STROKE_CLASS: Record<RingGaugeTone, string> = {
  accent: 'stroke-accent',
  good: 'stroke-good',
  warn: 'stroke-warn',
  crit: 'stroke-crit',
};

/**
 * Тон по доле заполнения: чем ближе к краю, тем тревожнее цвет. Пороги
 * задаёт вызывающий код — для слотов сервера это 75/95, для диска другие.
 */
export function ringTone(pct: number, warnAt = 75, critAt = 95): RingGaugeTone {
  if (pct >= critAt) return 'crit';
  if (pct >= warnAt) return 'warn';
  return 'accent';
}

/**
 * Круговой индикатор заполнения: кольцо со сплошной дорожкой и цветной дугой,
 * в центре — произвольная подпись (число, процент).
 *
 * Снаружи это одна картинка с доступным именем: дуга и дорожка сами по себе
 * для программы чтения с экрана ничего не значат, поэтому `label` обязателен и
 * должен называть и показатель, и значение («Заполнено 42 из 100 слотов»).
 *
 * @param pct Доля заполнения в процентах; значение вне 0…100 подрезается.
 * @param tone Цвет дуги; по умолчанию акцентный.
 * @param size Сторона в пикселях.
 * @param thickness Толщина кольца в пикселях.
 * @param label Доступное имя картинки.
 * @param children Подпись в центре кольца.
 */
export function RingGauge({
  pct,
  tone = 'accent',
  size = 56,
  thickness = 6,
  label,
  children,
}: {
  pct: number;
  tone?: RingGaugeTone;
  size?: number;
  thickness?: number;
  label: string;
  children?: ReactNode;
}) {
  const clamped = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0;
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - clamped / 100);

  return (
    <div
      role="img"
      aria-label={label}
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={thickness}
          className="stroke-raised"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={thickness}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className={`${STROKE_CLASS[tone]} transition-[stroke-dashoffset] duration-500`}
        />
      </svg>
      <span
        aria-hidden="true"
        className="absolute inset-0 grid place-items-center text-xs font-semibold tabular-nums text-ink"
      >
        {children}
      </span>
    </div>
  );
}
