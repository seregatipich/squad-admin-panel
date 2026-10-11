import { createHash } from 'node:crypto';
import type { BridgeClient } from '@squad/bridge-client';
import { appendConfigVersion, type DatabaseClient, withConfigFileLock } from '@squad/db';
import { rotationProfiles, servers } from '@squad/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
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

/** Author label of the `config_versions` rows written by the profile apply. */
const ROTATION_SCHEDULER_AUTHOR_LABEL = 'rotation-scheduler';

/**
 * Runs `work` under the per-file lock the API's config editor takes for
 * `LayerRotation.cfg` of `serverId` ({@link withConfigFileLock}, so the two
 * writers exclude each other). `work` receives a recorder that appends a
 * `config_versions` row for the new file content on the lock's transaction:
 * like every panel write it must run before the disk write, so a failed write
 * rolls the row back. Content equal to the history tip adds no row. The lock is
 * released when the transaction ends.
 */
export async function withLayerRotationLock<T>(
  db: DatabaseClient,
  serverId: string,
  work: (recordVersion: (content: string, message: string) => Promise<void>) => Promise<T>,
): Promise<T> {
  return withConfigFileLock(db, serverId, 'LayerRotation.cfg', (tx) =>
    work(async (content, message) => {
      await appendConfigVersion(tx, {
        serverId,
        name: 'LayerRotation.cfg',
        content,
        sha256: createHash('sha256').update(content).digest(),
        authorPlayerId: null,
        authorLabel: ROTATION_SCHEDULER_AUTHOR_LABEL,
        authorIp: null,
        message,
      });
    }),
  );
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
