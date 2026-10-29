import type { AllowedConfigFile } from '@squad/shared-config';
import { and, desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import type { AdminsCfgSyncTransaction } from './admins-cfg-sync.js';
import type { DatabaseClient } from './client.js';
import { configVersions } from './schema/config-versions.js';

/**
 * Name of the advisory lock that serializes writes of one config file of one
 * server. Every panel writer of a config file (the API's config editor and its
 * drift, reset, restore and unban paths) must take the lock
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

/**
 * Runs `work` holding the session-level advisory lock `lockName` on one reserved connection, with
 * no transaction open; `work` gets a client bound to that connection. Excludes the
 * transaction-level holders of the same key ({@link withConfigFileLock}).
 *
 * The lock is released by `pg_advisory_unlock`, and what happens next depends on the connection:
 * when the server answered (the unlock, or a lock that failed with any server error, a
 * `PostgresError`) the connection is released to the pool; when it is lost, the handle is dropped,
 * since the dead session took the lock with it and the patched driver never reuses or releases a
 * closed reserved connection (`patches/postgres@3.4.9.patch`). A live session whose unlock failed
 * is ended with `pg_terminate_backend`, which takes the lock with it. Only when that also fails is
 * the unlock error thrown: the handle is dropped, and its orphaned session keeps the lock and its
 * pool slot until the session dies. `work`'s error wins over any unlock error; otherwise its result
 * is returned, so a committed write is still reported. After a failed lock the lock error is
 * thrown, and only a lock that is actually held (granted just before a cancel) is unlocked first,
 * with the same ending, so an unlock never logs PostgreSQL's "you don't own a lock" WARNING. No pool query runs while the connection is held, so a pool of any size cannot deadlock.
 */
export async function withConfigWriteLock<T>(
  db: Pick<DatabaseClient, '$client'>,
  lockName: string,
  work: (lockedDb: Pick<DatabaseClient, 'select' | 'insert'>) => Promise<T>,
): Promise<T> {
  const connection = await db.$client.reserve();
  /** Runs `unlock`; resolves the unlock error only when a live session may still hold the lock. */
  const endLock = async (
    unlock: () => Promise<unknown>,
  ): Promise<{ error: unknown } | undefined> => {
    try {
      await unlock();
    } catch (error) {
      if (!(error instanceof postgres.PostgresError)) return undefined;
      try {
        await connection`SELECT pg_terminate_backend(pg_backend_pid())`;
      } catch (terminateError) {
        // A lost connection is the terminate working: the session ended and freed the lock.
        if (!(terminateError instanceof postgres.PostgresError)) return undefined;
      }
      // An answered terminate (success, a `false` result, or a server error) left the session alive.
      return { error };
    }
    connection.release();
    return undefined;
  };
  try {
    await connection`SELECT pg_advisory_lock(hashtextextended(${lockName}, 0))`;
  } catch (lockError) {
    if (lockError instanceof postgres.PostgresError) {
      await endLock(
        () => connection`
          SELECT pg_advisory_unlock(hashtextextended(${lockName}, 0)) FROM pg_locks
           WHERE locktype = 'advisory' AND pid = pg_backend_pid() AND granted AND objsubid = 1
             AND ((classid::bigint << 32) | objid::bigint) = hashtextextended(${lockName}, 0)`,
      );
    }
    throw lockError;
  }
  let outcome: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    // drizzle reads `options` (type parsers) off the client; a reserved connection does not carry it.
    const bound = Object.assign(connection, { options: db.$client.options });
    outcome = { ok: true, value: await work(drizzle(bound)) };
  } catch (error) {
    outcome = { ok: false, error };
  }
  const orphaned = await endLock(
    () => connection`SELECT pg_advisory_unlock(hashtextextended(${lockName}, 0))`,
  );
  if (!outcome.ok) throw outcome.error;
  if (orphaned) throw orphaned.error;
  return outcome.value;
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
  const tip = await configVersionTip(db, input.serverId, input.name);
  if (tip?.sha256.equals(input.sha256)) {
    return { unchanged: true, previousSha256: tip.sha256 };
  }
  const inserted = await insertConfigVersion(db, input, tip?.id ?? null);
  return { unchanged: false, ...inserted, previousSha256: tip?.sha256 ?? null };
}

/**
 * Reads the current tip (latest version) of one config file, or `null` when it has no history.
 * Only consistent with a following {@link insertConfigVersion} under the file's write lock.
 */
export async function configVersionTip(
  db: Pick<DatabaseClient, 'select'>,
  serverId: string,
  name: AllowedConfigFile,
): Promise<{ id: string; sha256: Buffer } | null> {
  const [tip] = await db
    .select({ id: configVersions.id, sha: configVersions.sha256 })
    .from(configVersions)
    .where(and(eq(configVersions.serverId, serverId), eq(configVersions.filename, name)))
    .orderBy(desc(configVersions.createdAt))
    .limit(1);
  return tip ? { id: tip.id, sha256: Buffer.from(tip.sha) } : null;
}

/** Inserts a `config_versions` row linked to `parentVersionId`. */
export async function insertConfigVersion(
  db: Pick<DatabaseClient, 'insert'>,
  input: ConfigVersionInput,
  parentVersionId: string | null,
): Promise<{ versionId: string; createdAt: Date }> {
  const [inserted] = await db
    .insert(configVersions)
    .values({
      serverId: input.serverId,
      filename: input.name,
      content: input.content,
      sha256: input.sha256,
      parentVersionId,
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
  return { versionId: inserted.id, createdAt: inserted.createdAt };
}
