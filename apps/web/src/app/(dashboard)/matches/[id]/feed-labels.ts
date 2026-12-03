import type { MatchFeedType } from '@/lib/data/matches';

/** Russian label of a combat feed row type (`matches/service.rs:27`). */
export const FEED_TYPE_LABELS: Readonly<Record<MatchFeedType, string>> = {
  damage: 'Урон',
  wound: 'Ранение',
  death: 'Смерть',
  revive: 'Подъём',
  vehicle_damaged: 'Урон технике',
  vehicle_destroyed: 'Техника уничтожена',
  deployable_damaged: 'Урон постройке',
  deployable_destroyed: 'Постройка уничтожена',
  fob_built: 'FOB построен',
  rally_placed: 'Ралли поставлено',
  flag_captured: 'Точка захвачена',
  marker_placed: 'Метка на карте',
};

export function feedTypeLabel(type: string): string {
  return type in FEED_TYPE_LABELS ? FEED_TYPE_LABELS[type as MatchFeedType] : type;
}

/** `+12:05` from the match start; `—` when either time is unknown. */
export function feedOffset(at: string, startedAt: string | null): string {
  if (!startedAt) return '—';
  const seconds = Math.round((Date.parse(at) - Date.parse(startedAt)) / 1000);
  if (!Number.isFinite(seconds)) return '—';
  const sign = seconds < 0 ? '−' : '+';
  const abs = Math.abs(seconds);
  const minutes = Math.floor(abs / 60);
  return `${sign}${minutes}:${String(abs % 60).padStart(2, '0')}`;
}

/** Rating change as `+1.2` / `−0.4`; `null` when either side is missing. */
export function ratingDelta(before: number | null, after: number | null): string | null {
  if (before === null || after === null) return null;
  const delta = Math.round((after - before) * 10) / 10;
  if (delta === 0) return '0';
  return `${delta > 0 ? '+' : '−'}${Math.abs(delta)}`;
}
