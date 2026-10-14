import * as schema from '@squad/db/schema';
import { panelMeta, players, roles } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { claimFirstOwner } from '../src/lib/first-owner.js';
import { testSteamId } from './helpers/snapshot-restore.js';
import { createIsolatedSchema } from './integration/isolated-db.js';

/**
 * Edge cases of `claimFirstOwner` that `first-owner.test.ts` leaves out: the
 * host sentinel write failing (the database stays authoritative) and an Owner
 * that already exists although `panel_meta.first_owner_claimed` was never set
 * (an install that predates the flag), which must close the claim instead of
 * handing a second player the Owner role.
 */

const FIRST = testSteamId(188900);
const SECOND = testSteamId(188901);

let isolated: Awaited<ReturnType<typeof createIsolatedSchema>>;
let sql: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;
let ownerRoleId: string;
const playerIds = new Map<bigint, string>();

async function roleOf(steamId64: bigint): Promise<string | null> {
  const [row] = await db
    .select({ roleId: players.roleId })
    .from(players)
    .where(eq(players.steamId64, steamId64));
  return row?.roleId ?? null;
}

async function claimedFlag(): Promise<boolean | undefined> {
  const [row] = await db.select().from(panelMeta).where(eq(panelMeta.id, 1));
  return row?.firstOwnerClaimed;
}

describeIfDb('claimFirstOwner edge cases', () => {
  beforeAll(async () => {
    isolated = await createIsolatedSchema();
    sql = postgres(isolated.url);
    db = drizzle(sql, { schema });
    const [ownerRole] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
      .limit(1);
    if (!ownerRole) throw new Error('Owner role fixture is missing');
    ownerRoleId = ownerRole.id;
    for (const steamId64 of [FIRST, SECOND]) {
      const [row] = await db
        .insert(players)
        .values({
          steamId64,
          canonicalName: `FirstOwner ${steamId64}`,
          canonicalNameNormalized: `firstowner ${steamId64}`,
        })
        .returning({ id: players.id });
      if (!row) throw new Error('player seed failed');
      playerIds.set(steamId64, row.id);
    }
  });

  afterAll(async () => {
    await sql?.end({ timeout: 5 }).catch(() => undefined);
    await isolated?.drop();
  });

  it('still claims Owner when writing the host sentinel fails', async () => {
    const bridge = { fileAtomicWrite: vi.fn().mockRejectedValue(new Error('bridge down')) };

    const result = await claimFirstOwner(db, bridge, playerIds.get(FIRST) ?? '', FIRST, true);

    expect(result).toBe('claimed');
    expect(bridge.fileAtomicWrite).toHaveBeenCalledTimes(1);
    expect(await roleOf(FIRST)).toBe(ownerRoleId);
    expect(await claimedFlag()).toBe(true);
  });

  it('closes the claim without a second Owner when an Owner exists but the flag was never set', async () => {
    // Own isolated database: reopen the claim as an install that predates the flag would be.
    await sql`UPDATE panel_meta SET first_owner_claimed = false WHERE id = 1`;
    const bridge = { fileAtomicWrite: vi.fn().mockResolvedValue({ status: 'written' }) };

    const result = await claimFirstOwner(db, bridge, playerIds.get(SECOND) ?? '', SECOND, true);

    expect(result).toBe('already_claimed');
    expect(await roleOf(SECOND)).toBeNull();
    expect(await roleOf(FIRST)).toBe(ownerRoleId);
    expect(await claimedFlag()).toBe(true);
    expect(bridge.fileAtomicWrite).not.toHaveBeenCalled();
  });
});
