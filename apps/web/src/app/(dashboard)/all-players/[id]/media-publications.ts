/**
 * Pure helpers for the media-publication UI (VIDEO-4, #160).
 *
 * Kept out of the component so the branch-heavy label logic carries its own
 * unit tests, per this app's coverage split.
 */

import type { ApiError } from '@/lib/api';

export type MediaPublicationDestination = 'youtube' | 'telegram';
type MediaPublicationStatus = 'queued' | 'uploading' | 'published' | 'failed';

export interface MediaPublication {
  id: string;
  media_id: string;
  destination: MediaPublicationDestination;
  status: MediaPublicationStatus;
  external_id: string | null;
  external_url: string | null;
  error: string | null;
  attempts: number;
  next_attempt_at: string | null;
}

export const PUBLICATION_DESTINATIONS = ['youtube', 'telegram'] as const;

const DESTINATION_LABELS: Record<MediaPublicationDestination, string> = {
  youtube: 'YouTube',
  telegram: 'Telegram',
};

export function destinationLabel(destination: MediaPublicationDestination): string {
  return DESTINATION_LABELS[destination];
}

export function publicationsUrl(mediaId: string): string {
  return `/api/v1/media/${encodeURIComponent(mediaId)}/publications`;
}

/** How often a card re-reads a publication that is still queued or uploading. */
export const PUBLICATION_POLL_INTERVAL_MS = 15_000;

/**
 * Upper bound on status re-reads per mount (40 × 15 s = 10 minutes): a job
 * parked on a YouTube quota window can stay queued for hours, and an open tab
 * must not poll it forever. A reload starts a fresh budget.
 */
export const PUBLICATION_POLL_LIMIT = 40;

/** Whether any destination is still on its way — the only case worth polling. */
export function hasPendingPublication(publications: readonly MediaPublication[]): boolean {
  return publications.some(
    (publication) => publication.status === 'queued' || publication.status === 'uploading',
  );
}

export function publicationUrl(mediaId: string, destination: MediaPublicationDestination): string {
  return `${publicationsUrl(mediaId)}/${destination}`;
}

export type MediaKind = 'video' | 'image' | 'external_link';

/** Only a media row backed by a local file can be uploaded to a third party. */
export function isPublishable(kind: MediaKind): boolean {
  return kind !== 'external_link';
}

/**
 * Which destinations actually accept this media kind.
 *
 * The media-publisher worker rejects an image queued to YouTube with an
 * unrecoverable `youtube_unsupported_kind` (publishers/youtube.ts) — the UI
 * must not offer a destination that is guaranteed to fail (#439).
 */
export function destinationsForKind(kind: MediaKind): readonly MediaPublicationDestination[] {
  if (kind === 'image') return PUBLICATION_DESTINATIONS.filter((d) => d !== 'youtube');
  return PUBLICATION_DESTINATIONS;
}

/**
 * A destination is "occupied" only by a publication that isn't `failed` — a
 * failed job must not permanently block its destination slot from being
 * retried (#439).
 */
export function occupiedDestinations(
  publications: readonly MediaPublication[],
): Set<MediaPublicationDestination> {
  return new Set(publications.filter((p) => p.status !== 'failed').map((p) => p.destination));
}

const REQUEST_ERROR_LABELS: Record<string, string> = {
  already_queued: 'Это направление уже в очереди или опубликовано. Статусы обновлены.',
  publication_in_progress: 'Публикация сейчас загружается: убрать её нельзя, дождитесь результата.',
  publication_not_found: 'Публикация не найдена: возможно, её уже убрали.',
  destination_unsupported_for_kind: 'Выбранное направление не принимает этот тип файла.',
  not_a_stored_file: 'У записи нет локального файла для выгрузки.',
  media_not_found: 'Файл не найден: возможно, он удалён.',
};

/**
 * Russian caption for a rejected publish or remove request: the API's error
 * code when it is a known one, else `fallback` (the caller's generic text).
 */
export function publicationRequestErrorLabel(error: ApiError, fallback: string): string {
  const code = error.jsonBody<{ error?: unknown }>()?.error;
  return (typeof code === 'string' ? REQUEST_ERROR_LABELS[code] : undefined) ?? fallback;
}

/**
 * Human status for one publication.
 *
 * `queued` is deliberately split three ways in the UI: the API keeps a
 * quota-blocked job and a backing-off job in the same state as a brand-new
 * one, and an operator staring at "в очереди" for six hours has no way to tell
 * which of the three is happening.
 */
export function statusLabel(publication: MediaPublication): string {
  // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check -- an unknown status from a newer API reads as queued
  switch (publication.status) {
    case 'uploading':
      return 'загружается';
    case 'published':
      return 'опубликовано';
    case 'failed':
      return 'ошибка';
    default: {
      if (publication.error === 'quota_exceeded') return 'ждёт квоту YouTube';
      if (publication.error === 'destination_not_configured') return 'нет настроек интеграции';
      if (publication.attempts > 0) return 'повтор запланирован';
      return 'в очереди';
    }
  }
}

const ERROR_LABELS: Record<string, string> = {
  quota_exceeded: 'Достигнута суточная квота YouTube.',
  telegram_file_too_large: 'Файл больше 50 МБ — Telegram не принимает такие через бота.',
  destination_not_configured: 'Направление не настроено: заполните секреты в настройках.',
  no_local_file: 'У записи нет локального файла для выгрузки.',
  youtube_unsupported_kind: 'YouTube принимает только видео.',
  youtube_auth_failed: 'YouTube отклонил учётные данные — обновите refresh-токен.',
  telegram_rate_limited: 'Telegram временно ограничил частоту запросов.',
};

/**
 * Translates a machine error code, passing an unrecognised one through
 * verbatim — hiding it would leave an operator with a failed publication and
 * no clue why.
 */
export function publicationErrorLabel(error: string | null): string | null {
  if (!error) return null;
  return ERROR_LABELS[error] ?? error;
}
