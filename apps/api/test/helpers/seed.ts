/**
 * Row seeders shared by the API tests: one `seedPlayer`, `seedServer` and
 * `seedRole`, so a test states what it needs and gets a row that went through
 * the same normalisation as production data.
 */
import type { DatabaseClient } from '@squad/db';
import { players, roles, servers } from '@squad/db/schema';
import { normalizePlayerName } from '@squad/shared-config';
import { v7 as uuidv7 } from 'uuid';

const STEAM_SEED_BASE = 76561198300000000n;
let steamCounter = 0n;

/**
 * A SteamID64 no other call of this process, and (through the pid) no other
 * test process of the same run, hands out; seeders share one database.
 */
function nextSteamId64(): bigint {
  steamCounter += 1n;
  return STEAM_SEED_BASE + BigInt(process.pid) * 1_000_000n + steamCounter;
}

/** What {@link seedPlayer} lets a test choose; everything else is generated. */
export interface PlayerSeed {
  /** Canonical name; a unique `Player-<id>` when omitted. */
  name?: string;
  /** SteamID64; a unique one when omitted. Pass a fixed id when the test needs to find the row again. */
  steamId64?: bigint;
  /** EOS id; none when omitted. */
  eosId?: string | null;
  /** Role the player holds; none when omitted. */
  roleId?: string | null;
}

/**
 * Inserts a player. `canonical_name_normalized` is `normalizePlayerName(name)`,
 * the value the name search and the ingest workers compare against, not a bare
 * `toLowerCase()`.
 *
 * @returns The new player's id.
 */
export async function seedPlayer(db: DatabaseClient, seed: PlayerSeed = {}): Promise<string> {
  const id = uuidv7();
  const name = seed.name ?? `Player-${id.slice(0, 8)}`;
  await db.insert(players).values({
    id,
    steamId64: seed.steamId64 ?? nextSteamId64(),
    canonicalName: name,
    canonicalNameNormalized: normalizePlayerName(name),
    eosId: seed.eosId ?? null,
    roleId: seed.roleId ?? null,
  });
  return id;
}

/**
 * Inserts a server whose slug derives from `name` and its own id, so the same
 * display name can be seeded twice.
 *
 * @returns The new server's id.
 */
export async function seedServer(db: DatabaseClient, name: string): Promise<string> {
  const id = uuidv7();
  await db.insert(servers).values({
    id,
    displayName: name,
    slug: `${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${id}`,
  });
  return id;
}

/** Columns of a seeded role a test may set; the rest take the schema defaults. */
export type RoleSeed = Partial<Omit<typeof roles.$inferInsert, 'id'>>;

/**
 * Inserts a non-system role with a unique name and the schema defaults (no
 * panel access, no role flags) unless the seed says otherwise.
 *
 * @returns The new role's id.
 */
export async function seedRole(db: DatabaseClient, seed: RoleSeed = {}): Promise<string> {
  const id = uuidv7();
  await db.insert(roles).values({
    name: `Role-${id}`,
    color: 'neutral',
    isSystemRole: false,
    ...seed,
    id,
  });
  return id;
}
