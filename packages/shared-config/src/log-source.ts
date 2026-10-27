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
