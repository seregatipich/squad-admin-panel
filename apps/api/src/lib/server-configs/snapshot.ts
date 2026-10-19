/**
 * Read side of the config snapshots of external servers (issue #212): the
 * file list and file content an external server's config routes answer with,
 * built from `config_versions` tips and the latest push in
 * `config_snapshot_state` instead of the bridge.
 */

import type { DatabaseClient } from '@squad/db';
import { configSnapshotState, configVersions, servers } from '@squad/db/schema';
import { type AllowedConfigFile, configFileClass } from '@squad/shared-config';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { maskConfigSecrets } from '../config-secrets.js';
import { isSnapshotFile, SNAPSHOT_FILES } from '../config-snapshots.js';
import { isExternalRuntime } from '../server-runtime.js';
import { hex } from './common.js';

type Db = Pick<DatabaseClient, 'select' | 'selectDistinctOn' | 'query'>;

/** The latest push of one server, or null when none has arrived yet. */
export interface SnapshotState {
  receivedAt: Date;
  files: ReadonlySet<string>;
}

/** Whether `serverId` is an active external server. */
export async function isExternalServer(db: Db, serverId: string): Promise<boolean> {
  const row = await db.query.servers.findFirst({
    where: and(eq(servers.id, serverId), isNull(servers.deletedAt)),
    columns: { runtime: true },
  });
  return isExternalRuntime(row?.runtime);
}

export async function loadSnapshotState(db: Db, serverId: string): Promise<SnapshotState | null> {
  const [row] = await db
    .select({ receivedAt: configSnapshotState.receivedAt, files: configSnapshotState.files })
    .from(configSnapshotState)
    .where(eq(configSnapshotState.serverId, serverId))
    .limit(1);
  return row ? { receivedAt: row.receivedAt, files: new Set(row.files) } : null;
}

/**
 * One entry of the external server's file list. Same fields as a container
 * server's list item, plus where the copy came from and that it is read-only.
 */
export interface SnapshotFileItem {
  name: AllowedConfigFile;
  size: number;
  sha256: string | null;
  behavior: ReturnType<typeof configFileClass>;
  /** The latest push carried the file and the panel holds a version of it. */
  exists: boolean;
  unreadable: false;
  source: 'snapshot';
  /** When the latest push that carried the file arrived; null when it is missing. */
  snapshot_at: Date | null;
  writable: false;
}

/**
 * The file list of an external server: every snapshot file (the allowlist
 * without `License.cfg`), present when the latest push carried it.
 *
 * @returns The items and the time of the latest push (null = none yet).
 */
export async function listSnapshotFiles(
  db: Db,
  serverId: string,
): Promise<{ items: SnapshotFileItem[]; snapshot_at: Date | null }> {
  const state = await loadSnapshotState(db, serverId);
  const tips = await db
    .selectDistinctOn([configVersions.filename], {
      filename: configVersions.filename,
      sha: configVersions.sha256,
      size: sql<number>`octet_length(${configVersions.content})`,
    })
    .from(configVersions)
    .where(eq(configVersions.serverId, serverId))
    .orderBy(configVersions.filename, desc(configVersions.createdAt));
  const tipByFile = new Map(tips.map((tip) => [tip.filename, tip]));
  const items = SNAPSHOT_FILES.map((name): SnapshotFileItem => {
    const tip = tipByFile.get(name);
    const present = Boolean(state?.files.has(name) && tip);
    return {
      name,
      size: present && tip ? Number(tip.size) : 0,
      sha256: present && tip ? hex(tip.sha) : null,
      behavior: configFileClass(name),
      exists: present,
      unreadable: false,
      source: 'snapshot',
      snapshot_at: present ? (state?.receivedAt ?? null) : null,
      writable: false,
    };
  });
  return { items, snapshot_at: state?.receivedAt ?? null };
}

/**
 * The stored copy of one file of an external server, or null when the latest
 * push did not carry it (deleted on the host, never pushed, or `License.cfg`).
 * `sha256` is the digest of the stored, masked content.
 */
export async function readSnapshotFile(db: Db, serverId: string, name: AllowedConfigFile) {
  if (!isSnapshotFile(name)) return null;
  const state = await loadSnapshotState(db, serverId);
  if (!state?.files.has(name)) return null;
  const [tip] = await db
    .select({ content: configVersions.content, sha: configVersions.sha256 })
    .from(configVersions)
    .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, name)))
    .orderBy(desc(configVersions.createdAt), desc(configVersions.id))
    .limit(1);
  if (!tip) return null;
  return {
    name,
    content: maskConfigSecrets(name, tip.content),
    sha256: hex(tip.sha),
    behavior: configFileClass(name),
    source: 'snapshot' as const,
    snapshot_at: state.receivedAt,
    writable: false as const,
  };
}
