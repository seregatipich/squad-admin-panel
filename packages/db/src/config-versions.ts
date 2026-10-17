import type { AllowedConfigFile } from '@squad/shared-config';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { AdminsCfgSyncTransaction } from './admins-cfg-sync.js';
import type { DatabaseClient } from './client.js';
import { configVersions } from './schema/config-versions.js';

/**
 * Name of the advisory lock that serializes writes of one config file of one
 * server. Every panel writer of a config file (the API's config editor and
 * rotation editor, the scheduler's rotation-profile apply) must take the lock
 * through {@link withConfigFileLock}, so the key is derived in this one place.
 */
export function configFileLockName(serverId: string, name: AllowedConfigFile): string {
  return `config-write:${serverId}:${name}`;
}

/**
 * Runs `work` in a transaction holding the per-(server, file) advisory lock
 * ({@link configFileLockName}), so two writes of one file cannot interleave
 * their disk write and history insert. The lock is released at commit
 * or rollback, and `work` must run its queries on the transaction it receives.
 */
export async function withConfigFileLock<T>(
  db: Pick<DatabaseClient, 'transaction'>,
  serverId: string,
  name: AllowedConfigFile,
  work: (tx: AdminsCfgSyncTransaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${configFileLockName(serverId, name)}, 0))`,
    );
    return work(tx);
  });
}

/** What {@link appendConfigVersion} records for one config write. */
export interface ConfigVersionInput {
  serverId: string;
  name: AllowedConfigFile;
  /** The text stored in history; secrets are already masked by the caller. */
  content: string;
  /** SHA-256 of the bytes written to disk, which is what dedup compares. */
  sha256: Buffer;
  authorPlayerId: string | null;
  /** Author shown when `authorPlayerId` is null (the table requires one of the two). */
  authorLabel: string;
  authorIp: string | null;
  message: string | null;
}

/** Outcome of {@link appendConfigVersion}. */
export type AppendedConfigVersion =
  | { unchanged: true; previousSha256: Buffer }
  | { unchanged: false; versionId: string; createdAt: Date; previousSha256: Buffer | null };

/**
 * Appends a `config_versions` row for a config write, linked to the file's
 * current tip through `parent_version_id`. When the tip already has the same
 * `sha256` nothing is inserted and `unchanged` is returned, so a rewrite of
 * identical bytes never grows the history.
 *
 * Call it inside {@link withConfigFileLock}, before the disk write: the tip
 * read and the insert are only consistent under that lock, and a failed disk
 * write then rolls the row back instead of leaving history that never reached
 * the disk.
 */
export async function appendConfigVersion(
  db: Pick<DatabaseClient, 'select' | 'insert'>,
  input: ConfigVersionInput,
): Promise<AppendedConfigVersion> {
  const [tip] = await db
    .select({ id: configVersions.id, sha: configVersions.sha256 })
    .from(configVersions)
    .where(
      and(eq(configVersions.serverId, input.serverId), eq(configVersions.filename, input.name)),
    )
    .orderBy(desc(configVersions.createdAt))
    .limit(1);
  if (tip && Buffer.from(tip.sha).equals(input.sha256)) {
    return { unchanged: true, previousSha256: Buffer.from(tip.sha) };
  }
  const [inserted] = await db
    .insert(configVersions)
    .values({
      serverId: input.serverId,
      filename: input.name,
      content: input.content,
      sha256: input.sha256,
      parentVersionId: tip?.id ?? null,
      authorPlayerId: input.authorPlayerId,
      authorLabel: input.authorPlayerId ? null : input.authorLabel,
      authorIp: input.authorIp,
      message: input.message,
      // `now()` is the transaction start: two versions appended in one transaction (a snapshot of
      // out-of-band disk bytes and the write that follows it) would tie, and the tip lookup orders
      // by this column.
      createdAt: sql`clock_timestamp()`,
    })
    .returning({ id: configVersions.id, createdAt: configVersions.createdAt });
  if (!inserted) throw new Error('config_versions insert returned no row');
  return {
    unchanged: false,
    versionId: inserted.id,
    createdAt: inserted.createdAt,
    previousSha256: tip ? Buffer.from(tip.sha) : null,
  };
}
