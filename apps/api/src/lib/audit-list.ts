/** Redis key that serialises `GET /api/v1/audit/verify-chain` runs. */
export const AUDIT_VERIFY_LOCK_KEY = 'audit:verify-chain:lock';

/**
 * Up to this many rows `GET /api/v1/audit` counts exactly; past it `total`
 * is the planner's `pg_class.reltuples` estimate (`total_is_estimate: true`).
 * Counting stops at the cap, so the per-poll cost stays bounded however long
 * the append-only log grows.
 */
export const AUDIT_EXACT_COUNT_CAP = 10_000;

/**
 * Deepest row (`(page - 1) * page_size`) the OFFSET pagination reaches; a
 * deeper `page` answers 400. Postgres reads and discards every skipped row
 * (0.9 s at an offset of 900 000), and the keyset `cursor` has no such limit.
 */
export const AUDIT_MAX_OFFSET = 100_000;

/**
 * Redis key holding the last `GET /api/v1/audit` total as `{ total, isEstimate, newestId }`. The list
 * takes no filters, so one total (no user data) is shared by every caller. `newestId` is the
 * `audit_log.id` the total was counted at: the log is append-only, so an entry is valid exactly while
 * that is still the newest row.
 */
export const AUDIT_TOTAL_CACHE_KEY = 'audit:list:total';
