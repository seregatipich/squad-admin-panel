import type { AllowedConfigFile } from '@squad/shared-config';
import { and, desc, eq, sql } from 'drizzle-orm';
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

/** Writers waiting for, or holding, one of a pool's {@link withConfigWriteLock} slots. */
const writeSlots = new WeakMap<object, { free: number; waiting: Array<() => void> }>();

/**
 * Takes one of the `max / 2` slots of a pool. A running writer holds a reserved connection and
 * needs a second one for its queries, so letting more writers than that reserve at once could
 * leave none for the holder's own statements.
 */
async function takeWriteSlot(client: DatabaseClient['$client']): Promise<() => void> {
  const slots = writeSlots.get(client) ?? {
    free: Math.max(1, Math.floor(client.options.max / 2)),
    waiting: [],
  };
  writeSlots.set(client, slots);
  if (slots.free > 0) {
    slots.free -= 1;
  } else {
    await new Promise<void>((resolve) => slots.waiting.push(resolve));
  }
  return () => {
    const next = slots.waiting.shift();
    if (next) next();
    else slots.free += 1;
  };
}

/**
 * Runs `work` holding the session-level advisory lock `lockName` on a connection reserved from the
 * pool, with no transaction open while `work` runs. For writers that call the bridge: a
 * transaction held across that IO would be killed by the API's `idle_in_transaction_session_timeout`.
 * The lock excludes the transaction-level holders of the same key ({@link withConfigFileLock},
 * `withAdminsCfgServerLock`) because Postgres shares one lock table between both kinds. `work`
 * runs its queries on the pool, not on the reserved connection. The lock is released in `finally`
 * (and by Postgres itself if the connection drops). A wait for a lock held elsewhere is bounded
 * by the session `lock_timeout`, like the transaction-level lock it replaces.
 *
 * At most `max / 2` callers per pool reserve a connection at once (see {@link takeWriteSlot}); the
 * rest queue in process.
 *
 * @param lockName - {@link configFileLockName}, or `adminsCfgLockName` for `Admins.cfg`.
 */
export async function withConfigWriteLock<T>(
  db: Pick<DatabaseClient, '$client'>,
  lockName: string,
  work: () => Promise<T>,
): Promise<T> {
  const releaseSlot = await takeWriteSlot(db.$client);
  try {
    const connection = await db.$client.reserve();
    try {
      await connection`SELECT pg_advisory_lock(hashtextextended(${lockName}, 0))`;
      try {
        return await work();
      } finally {
        await connection`SELECT pg_advisory_unlock(hashtextextended(${lockName}, 0))`;
      }
    } finally {
      connection.release();
    }
  } finally {
    releaseSlot();
  }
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

/** Inserts a `config_versions` row linked to `parentVersionId` (the tip read just before). */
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

/**
 * Appends a `config_versions` row for a config write, linked to the file's
 * current tip through `parent_version_id` ({@link configVersionTip} then
 * {@link insertConfigVersion}). When the tip already has the same
 * `sha256` nothing is inserted and `unchanged` is returned, so a rewrite of
 * identical bytes never grows the history.
 *
 * Call it under the file's write lock ({@link withConfigFileLock}, or
 * {@link withConfigWriteLock} in the API's config writer): the tip read and the
 * insert are only consistent under that lock. Inside a transaction, call it
 * before the disk write so a failed write rolls the row back; a caller that
 * holds no transaction orders the steps itself.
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
