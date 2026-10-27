/** The generic drift sweep set and the guards of the drift routes. */

import { configVersions } from '@squad/db/schema';
import {
  ALLOWED_CONFIG_FILES,
  type AllowedConfigFile,
  GAME_WRITTEN_FILES,
} from '@squad/shared-config';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { isAllowed } from './common.js';

/**
 * Managed-segment files: their drift story is owned by dedicated machinery, not the generic sweep.
 * Only `Admins.cfg` carries one; `LayerRotation.cfg` is a plain file edited in the config editor.
 */
export const MANAGED_SEGMENT_FILES: readonly string[] = ['Admins.cfg'];

/** The generic drift sweep set: every allowlisted file except managed-segment files and the panel-managed `License.cfg`. */
export const DRIFT_SWEEP_FILES: readonly AllowedConfigFile[] = ALLOWED_CONFIG_FILES.filter(
  (f) => f !== 'License.cfg' && !MANAGED_SEGMENT_FILES.includes(f),
);

/**
 * `'game_written_file'` when `name` is in `GAME_WRITTEN_FILES` (`@squad/shared-config`) and must not be
 * overwritten whole (drift revert, reset to the depot default, history restore), else `null`.
 * `drift/accept` and the editor `PUT` with `base_sha256` stay available (a `PUT` without it is
 * refused with `409 stale_base` while the file exists), and bans are removed line by line through
 * the unban path.
 */
export function gameWrittenFileError(name: string): 'game_written_file' | null {
  return (GAME_WRITTEN_FILES as readonly string[]).includes(name) ? 'game_written_file' : null;
}

export type DriftState = 'in_sync' | 'drift' | 'missing' | 'unreachable' | 'unknown';

/** Why a file is excluded from generic drift resolution (not allowlisted, panel-managed, or owned by the managed-segment machinery), or `null` when it takes part. */
export function driftGuardError(
  name: string,
): 'file_not_in_allowlist' | 'panel_managed_file' | 'managed_file' | null {
  if (!isAllowed(name)) return 'file_not_in_allowlist';
  if (name === 'License.cfg') return 'panel_managed_file';
  if (MANAGED_SEGMENT_FILES.includes(name)) return 'managed_file';
  return null;
}

/** Latest `config_versions` row of a file (id, stored content, sha256), or `null` when the file has no history. */
export async function readTipVersion(
  app: FastifyInstance,
  serverId: string,
  name: string,
): Promise<{ id: string; content: string; sha: Buffer } | null> {
  const rows = await app.db
    .select({ id: configVersions.id, content: configVersions.content, sha: configVersions.sha256 })
    .from(configVersions)
    .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, name)))
    .orderBy(desc(configVersions.createdAt))
    .limit(1);
  const row = rows[0];
  return row ? { id: row.id, content: row.content, sha: row.sha } : null;
}
