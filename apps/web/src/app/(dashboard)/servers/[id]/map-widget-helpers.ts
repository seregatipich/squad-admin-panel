import { ApiError } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

/**
 * Pure helpers for the current/next-map widget (`MapWidget`). Kept
 * side-effect-free and framework-free so they're trivial to unit test.
 */

export interface DeprecationGate {
  deprecated: boolean;
}

/**
 * Formats the elapsed time since a match started, for the widget's "идёт N
 * мин" label. Returns "—" when there is no open match (`startedAtIso` is
 * null — e.g. log-ingest hasn't written the `matches` row yet).
 */
export function formatMatchElapsed(startedAtIso: string | null, nowMs: number): string {
  if (!startedAtIso) return '—';
  const startedMs = Date.parse(startedAtIso);
  if (Number.isNaN(startedMs)) return '—';
  const elapsedMin = Math.max(0, Math.floor((nowMs - startedMs) / 60_000));
  if (elapsedMin < 60) return `${elapsedMin} мин`;
  const hours = Math.floor(elapsedMin / 60);
  const mins = elapsedMin % 60;
  return `${hours} ч ${String(mins).padStart(2, '0')} мин`;
}

/**
 * Whether the layer picker's submit button may be enabled: nothing selected
 * never submits; a deprecated layer additionally requires the explicit
 * "Понимаю, слой устаревший" checkbox to be ticked.
 */
export function canSubmitLayer(layer: DeprecationGate | null, confirmChecked: boolean): boolean {
  if (!layer) return false;
  if (layer.deprecated && !confirmChecked) return false;
  return true;
}

/**
 * Filters the layer picker by a case-insensitive substring of the display name or of the layer id,
 * so both «Kohat Toi» and «Kohat_RAAS_v2» find the layer.
 */
export function filterLayers<T extends { name: string; layer_id: string | null }>(
  rows: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter(
    (row) =>
      row.name.toLowerCase().includes(q) || (row.layer_id?.toLowerCase().includes(q) ?? false),
  );
}

const MAP_ERROR_TEXT: Record<string, string> = {
  unknown_layer: 'Такого слоя нет в каталоге.',
  deprecated_layer_confirmation_required: 'Слой устаревший — подтвердите выбор галочкой.',
  rcon_unavailable: 'RCON сервера недоступен. Проверьте, что сервер запущен.',
  rcon_failed: 'Сервер не принял команду RCON.',
  forbidden: 'Недостаточно прав для управления картой.',
  unauthenticated: 'Сессия истекла. Войдите заново.',
};

/**
 * Russian text for a failed map action, so an API code such as `unknown_layer`
 * never reaches the operator.
 *
 * @param error Value thrown by `POST /api/v1/servers/:id/map/*`; an `ApiError`
 *   carries the route's `{ error }` code in its body.
 * @returns Message for the widget's error banner.
 */
export function describeMapError(error: unknown): string {
  if (error instanceof ApiError) {
    const code = error.codeOrStatus();
    const text = typeof code === 'string' ? MAP_ERROR_TEXT[code] : undefined;
    if (text) return text;
  }
  return describeLoadError(error);
}
