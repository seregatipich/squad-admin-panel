/**
 * Longest time a connected SSH log source may deliver no line while players are online before the
 * panel calls it stale (#175). A live Squad server writes many lines per second, so five minutes
 * of silence with players on is a stall; an empty or seeding server is legitimately quiet and is
 * never judged by this threshold. Provisional until the owner records the largest inter-line gap
 * over a day on a real server.
 */
export const LOG_SOURCE_STALE_AFTER_MS = 300_000;

/**
 * Interval at which `worker-log-ingest` rewrites a live tail's `log-source:status:<id>` key, so a
 * connected but silent tail never lets the key (TTL {@link LOG_SOURCE_STATUS_TTL_SECONDS}) expire.
 */
export const LOG_SOURCE_STATUS_REFRESH_MS = 30_000;

/** Time to live of the `log-source:status:<id>` key. */
export const LOG_SOURCE_STATUS_TTL_SECONDS = 600;

/**
 * Consecutive failed connection attempts after which the worker reports a source as `error`
 * instead of `connecting`; two failures are tolerated as a blip.
 */
export const LOG_SOURCE_ERROR_AFTER_ATTEMPTS = 3;

/**
 * The only failure reasons a log source ever reports (#175). `worker-log-ingest` maps every ssh2
 * and socket error to one of these before it reaches the `log-source:status:<id>` key, and the api
 * emits nothing else, because `GET /api/v1/servers` needs only `server:view` and a raw error
 * message names the game host and port. Shown to users as is, so the texts are Russian.
 */
export const LOG_SOURCE_ERROR_REASONS = {
  authFailed: 'ключ не принят сервером',
  hostKeyChanged: 'ключ хоста изменился или отклонён',
  connectionRefused: 'хост недоступен или отказал в соединении',
  hostNotFound: 'имя хоста не определяется',
  timeout: 'истекло время ожидания соединения',
  tailExited: 'tail на хосте завершился',
  connectionClosed: 'соединение закрыто',
  unknown: 'не удалось подключиться',
} as const;

/** One of the texts in {@link LOG_SOURCE_ERROR_REASONS}. */
export type LogSourceErrorReason =
  (typeof LOG_SOURCE_ERROR_REASONS)[keyof typeof LOG_SOURCE_ERROR_REASONS];

const KNOWN_REASONS: ReadonlySet<string> = new Set(Object.values(LOG_SOURCE_ERROR_REASONS));

/**
 * Reduces a stored status `error` to a reason that is safe to show: a known reason is returned
 * unchanged, any other text (a key written by an older worker that stored the raw ssh2 message)
 * becomes the generic reason, and an empty value stays `null`.
 *
 * @param text - The `error` of a `log-source:status:<id>` key.
 */
export function safeLogSourceReason(text: string | null | undefined): LogSourceErrorReason | null {
  if (!text) return null;
  return KNOWN_REASONS.has(text)
    ? (text as LogSourceErrorReason)
    : LOG_SOURCE_ERROR_REASONS.unknown;
}
