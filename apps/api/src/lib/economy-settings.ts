import type { DatabaseClient } from '@squad/db';
import { type EconomySettingsRow, economySettings } from '@squad/db/schema';

/**
 * How long a read of the `economy_settings` singleton is reused. The row is
 * read by the hottest endpoint (`GET /api/v1/me`, on every page render) and by
 * every economy route, yet only changes when an admin saves the settings page.
 * The settings route invalidates the cache at once after its write commits, so
 * the window only matters for writes made outside this process (workers, SQL).
 */
export const ECONOMY_SETTINGS_TTL_MS = 5_000;

interface CacheEntry {
  /** The in-flight or settled read; concurrent callers share one query. */
  row: Promise<EconomySettingsRow | null>;
  expiresAt: number;
}

/**
 * One entry per database client: an API process has a single client, and
 * keying by it keeps two apps in one process (the integration tests build one
 * per test) from reading each other's settings.
 */
const cache = new WeakMap<DatabaseClient, CacheEntry>();

/**
 * Reads the `economy_settings` singleton, from a process-local cache while it
 * is fresh.
 *
 * Do not use it where the row is read to be written back or audited (a
 * read-modify-write must see the committed row); query the table directly there.
 *
 * @param db - Database client.
 * @returns The singleton row, or `null` when it has not been created yet.
 */
export function loadEconomySettings(db: DatabaseClient): Promise<EconomySettingsRow | null> {
  const hit = cache.get(db);
  if (hit && hit.expiresAt > Date.now()) return hit.row;

  const row = db
    .select()
    .from(economySettings)
    .limit(1)
    .then((rows) => rows[0] ?? null);
  const entry: CacheEntry = { row, expiresAt: Date.now() + ECONOMY_SETTINGS_TTL_MS };
  cache.set(db, entry);
  // A failed read must not be served again for the rest of the window.
  row.catch(() => {
    if (cache.get(db) === entry) cache.delete(db);
  });
  return row;
}

/**
 * Drops the cached settings of `db`, so the next {@link loadEconomySettings}
 * reads the table. Call it after any write to `economy_settings` commits.
 *
 * @param db - Database client the settings were written through.
 */
export function invalidateEconomySettingsCache(db: DatabaseClient): void {
  cache.delete(db);
}
