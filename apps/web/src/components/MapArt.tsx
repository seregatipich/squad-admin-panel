import type { ReactNode } from 'react';
import { mapImageSrc } from '@/lib/squad-assets';

/**
 * Процедурная «картинка карты»: у слоёв в каталоге нет реальных изображений,
 * поэтому вместо пустого прямоугольника карточка рисует стилизованный ландшафт,
 * детерминированный именем карты — одна и та же карта всегда выглядит
 * одинаково, а соседние серверы на разных картах различаются с первого взгляда.
 */

interface MapPalette {
  skyTop: string;
  skyBottom: string;
  farHill: string;
  nearHill: string;
  road: string;
  water?: string;
}

/** Лес / тайга — запасная палитра и первый элемент списка. */
const DEFAULT_PALETTE: MapPalette = {
  skyTop: '#3f4d3a',
  skyBottom: '#5d6e4e',
  farHill: '#46543a',
  nearHill: '#2e3826',
  road: '#6b6148',
};

/** Палитры по типичным биомам Squad: лес, степь, пустыня, снег, город, побережье, ночь. */
const PALETTES: readonly MapPalette[] = [
  DEFAULT_PALETTE,
  // Степь
  {
    skyTop: '#4a4a38',
    skyBottom: '#6d6a4c',
    farHill: '#57543a',
    nearHill: '#3a3a28',
    road: '#7a6f50',
  },
  // Пустыня
  {
    skyTop: '#5a4a38',
    skyBottom: '#8a7250',
    farHill: '#7a6444',
    nearHill: '#54432c',
    road: '#9a855e',
  },
  // Снег
  {
    skyTop: '#46525e',
    skyBottom: '#74828e',
    farHill: '#7e8a94',
    nearHill: '#565f68',
    road: '#98a2aa',
  },
  // Город / ночь
  {
    skyTop: '#2c3242',
    skyBottom: '#4a5064',
    farHill: '#3a4050',
    nearHill: '#262a36',
    road: '#565c6e',
  },
  // Побережье
  {
    skyTop: '#3e5054',
    skyBottom: '#62807c',
    farHill: '#4a6052',
    nearHill: '#30402e',
    road: '#6b6148',
    water: '#3a5e66',
  },
] as const;

/** Хэш имени карты: выбирает палитру и сдвиги рельефа стабильно. */
function hashName(name: string): number {
  let hash = 5381;
  for (const ch of name) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
  return hash;
}

/** «Gorodok_AAS_v1» → «Gorodok»: режет режим и версию, оставляет название. */
export function mapBaseName(layer: string | null | undefined): string | null {
  if (!layer) return null;
  const parts = layer.split(/[\s_]+/).filter(Boolean);
  const cut = parts.findIndex((p) =>
    /^(raas|aas|invasion|ins|skirmish|tc|destruction|seed|v\d+)$/i.test(p),
  );
  const base = (cut > 0 ? parts.slice(0, cut) : parts).join(' ');
  return base || layer;
}

/** «Gorodok_AAS_v1» → «AAS» — режим слоя отдельной подписью. */
export function layerGamemode(layer: string | null | undefined): string | null {
  if (!layer) return null;
  const match =
    /(?:^|[\s_])(raas|aas|invasion|insurgency|ins|skirmish|tc|destruction|seed)(?:[\s_]|$)/i.exec(
      layer,
    );
  return match?.[1]?.toUpperCase() ?? null;
}

export function MapArt({
  map,
  className = '',
  children,
}: {
  /** Имя слоя/карты из A2S (`a2s_status.map`). */
  map: string | null | undefined;
  className?: string;
  children?: ReactNode;
}) {
  const hash = hashName(map ?? 'unknown');
  const palette = PALETTES[hash % PALETTES.length] ?? DEFAULT_PALETTE;
  const seed = (n: number) => (hash >> n) & 0xff;
  const ridge1 = 52 + (seed(0) % 18);
  const ridge2 = 66 + (seed(4) % 14);
  const sunX = 30 + (seed(8) % 140);
  const roadBend = 96 + (seed(12) % 40);
  // Реальная картинка из public/maps выигрывает у процедурного пейзажа;
  // слаг решает `mapImageSrc` (Mutaha_AAS_v1 → Mutaha.png).
  const imageSrc = mapImageSrc(map);

  return (
    <div
      className={`relative overflow-hidden ${className}`}
      role="img"
      aria-label={map ? `Карта ${map}` : 'Карта неизвестна'}
    >
      {imageSrc ? (
        // biome-ignore lint/performance/noImgElement: static map art from public/
        <img
          src={imageSrc}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
      {imageSrc ? null : (
        <svg
          aria-hidden="true"
          focusable="false"
          viewBox="0 0 200 112"
          preserveAspectRatio="xMidYMid slice"
          className="absolute inset-0 size-full"
        >
          <defs>
            <linearGradient id={`sky${hash}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={palette.skyTop} />
              <stop offset="100%" stopColor={palette.skyBottom} />
            </linearGradient>
          </defs>
          <rect width="200" height="112" fill={`url(#sky${hash})`} />
          <circle cx={sunX} cy="26" r="11" fill="#e8dcc0" opacity="0.5" />
          {palette.water ? (
            <rect x="0" y="70" width="200" height="42" fill={palette.water} />
          ) : null}
          <path
            d={`M0 ${ridge1} Q 40 ${ridge1 - 16} 80 ${ridge1 - 4} T 160 ${ridge1 - 10} L 200 ${ridge1 - 2} V 112 H 0 Z`}
            fill={palette.farHill}
          />
          <path
            d={`M0 ${ridge2} Q 50 ${ridge2 - 12} 100 ${ridge2 + 2} T 200 ${ridge2 - 6} V 112 H 0 Z`}
            fill={palette.nearHill}
          />
          <path
            d={`M0 112 L ${roadBend} ${ridge2 + 4} L ${roadBend + 14} ${ridge2 + 4} L 44 112 Z`}
            fill={palette.road}
            opacity="0.55"
          />
          {/* Миллиметровая сетка как на тактической карте. */}
          <g stroke="#ffffff" strokeOpacity="0.07" strokeWidth="0.6">
            {[25, 50, 75, 100, 125, 150, 175].map((x) => (
              <line key={x} x1={x} y1="0" x2={x} y2="112" />
            ))}
            {[28, 56, 84].map((y) => (
              <line key={y} x1="0" y1={y} x2="200" y2={y} />
            ))}
          </g>
        </svg>
      )}
      {children}
    </div>
  );
}
