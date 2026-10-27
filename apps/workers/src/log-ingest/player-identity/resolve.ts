import { type DatabaseClient, players } from '@squad/db';
import { eq, or, type SQL } from 'drizzle-orm';

/** The `players` row an EOS id and/or SteamID resolved to. */
export interface IdentityMatch {
  id: string;
  eosId: string | null;
  steamId64: bigint | null;
  /** The EOS id and SteamID belong to two different `players` rows. */
  conflicting: boolean;
}

/**
 * Finds the player row for an EOS id and/or SteamID. Each column is unique,
 * so at most two rows match; when they differ (an EOS-only row and a
 * Steam-only row for the same person), the EOS row wins and the match is
 * flagged `conflicting` so no backfill tries to merge them. Every log-ingest
 * handler resolves identities through this one function, so a player split
 * over two rows resolves to the same row everywhere.
 *
 * @param db - Database to read `players` from.
 * @param identity - EOS id and/or SteamID64 (decimal string); either may be null.
 * @returns The matching row, or `null` when neither identifier is known.
 */
export async function resolveByIdentity(
  db: DatabaseClient,
  identity: { eosId: string | null; steamId64: string | null },
): Promise<IdentityMatch | null> {
  const filters: SQL[] = [];
  if (identity.eosId) filters.push(eq(players.eosId, identity.eosId));
  if (identity.steamId64) filters.push(eq(players.steamId64, BigInt(identity.steamId64)));
  if (filters.length === 0) return null;
  const rows = await db
    .select({ id: players.id, eosId: players.eosId, steamId64: players.steamId64 })
    .from(players)
    .where(filters.length === 1 ? filters[0] : or(...filters))
    .limit(2);
  if (rows.length === 0) return null;
  const byEos = identity.eosId ? rows.find((row) => row.eosId === identity.eosId) : undefined;
  const chosen = byEos ?? rows[0];
  if (!chosen) return null;
  return { ...chosen, conflicting: rows.length > 1 };
}
