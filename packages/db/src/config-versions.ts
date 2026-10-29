import type { AllowedConfigFile } from '@squad/shared-config';
import { and, desc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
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
 * A connection that is lost or whose unlock failed is never released to the pool (a live one is
 * terminated through itself so the lock dies with it), and `work`'s error wins over an unlock
 * error. postgres.js crashes the process on a query written to a closed reserved connection, so
 * its close is tracked (as `begin` does) and later statements are refused. No pool query runs
 * while the connection is held, so a pool of any size cannot deadlock.
 */
export async function withConfigWriteLock<T>(
  db: Pick<DatabaseClient, '$client'>,
  lockName: string,
  work: (lockedDb: Pick<DatabaseClient, 'select' | 'insert'>) => Promise<T>,
): Promise<T> {
  const connection = await db.$client.reserve();
  let lost: Error | undefined;
  const watchClose = (internal: { onclose?: (err: Error) => void }) => {
    internal.onclose = (err) => {
      lost = err;
    };
    return true;
  };
  try {
    await connection.unsafe('SELECT 1', [], { onexecute: watchClose } as object);
    await connection`SELECT pg_advisory_lock(hashtextextended(${lockName}, 0))`;
  } catch (err) {
    if (!lost) connection.release();
    throw err;
  }
  const guarded = {
    options: db.$client.options,
    unsafe: (query: string, params: unknown[]) => {
      if (!lost) return connection.unsafe(query, params as never[]);
      const refused = Promise.reject(lost);
      return Object.assign(refused, { values: () => refused });
    },
  };
  let result: T | undefined;
  let failure: { error: unknown } | undefined;
  try {
    result = await work(drizzle(guarded as never));
  } catch (error) {
    failure = { error };
  }
  if (lost) throw failure ? failure.error : lost;
  try {
    await connection`SELECT pg_advisory_unlock(hashtextextended(${lockName}, 0))`;
  } catch (unlockError) {
    if (!lost)
      await connection`SELECT pg_terminate_backend(pg_backend_pid())`.catch(() => undefined);
    throw failure ? failure.error : unlockError;
  }
  connection.release();
  if (failure) throw failure.error;
  return result as T;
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
