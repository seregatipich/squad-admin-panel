import type { BridgeClient } from '@squad/bridge-client';
import type { DatabaseClient } from '@squad/db';
import { rotationProfiles, servers } from '@squad/db/schema';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { RotationProfileEntry, RotationProfileTickDeps } from '../rotation-profile-tick.js';
import { writeSystemAuditEntry } from './shared.js';

/** Loads profiles together with each server's configured timezone. */
async function loadRotationProfiles(db: DatabaseClient): Promise<RotationProfileEntry[]> {
  const rows = await db
    .select({
      id: rotationProfiles.id,
      serverId: rotationProfiles.serverId,
      serverTimezone: servers.timezone,
      name: rotationProfiles.name,
      weekday: rotationProfiles.weekday,
      layers: rotationProfiles.layers,
      lastAppliedAt: rotationProfiles.lastAppliedAt,
    })
    .from(rotationProfiles)
    .innerJoin(servers, eq(servers.id, rotationProfiles.serverId))
    // Profiles are applied by rewriting LayerRotation.cfg through the bridge,
    // which only exists for panel-hosted (container) servers.
    .where(and(isNull(servers.deletedAt), eq(servers.runtime, 'container')));
  return rows;
}

/**
 * Runs `work` in a transaction holding the advisory lock the API's
 * `withConfigFileLock` (`apps/api/src/lib/server-configs/write.ts`) takes for
 * `LayerRotation.cfg` of `serverId`: the key expression must stay identical to
 * the API's, or the two writers stop excluding each other. The lock is released
 * when the transaction ends.
 */
export async function withLayerRotationLock<T>(
  db: DatabaseClient,
  serverId: string,
  work: () => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended('config-write:' || ${serverId} || ':' || ${'LayerRotation.cfg'}, 0))`,
    );
    return work();
  });
}

async function setRotationProfileLastAppliedAt(
  db: DatabaseClient,
  profileId: string,
  appliedAt: Date,
): Promise<void> {
  await db
    .update(rotationProfiles)
    .set({ lastAppliedAt: appliedAt, updatedAt: new Date() })
    .where(eq(rotationProfiles.id, profileId));
}

export function createRotationProfileDeps(
  db: DatabaseClient,
  bridge: Pick<BridgeClient, 'fileRead' | 'fileAtomicWrite'>,
): Omit<RotationProfileTickDeps, 'now' | 'diag'> {
  return {
    loadProfiles: () => loadRotationProfiles(db),
    bridge,
    withLayerRotationLock: (serverId, work) => withLayerRotationLock(db, serverId, work),
    setLastAppliedAt: (profileId, appliedAt) =>
      setRotationProfileLastAppliedAt(db, profileId, appliedAt),
    writeAuditEntry: (entry) => writeSystemAuditEntry(db, entry),
  };
}
