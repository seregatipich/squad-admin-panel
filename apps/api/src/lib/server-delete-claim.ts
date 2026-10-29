import type { DatabaseClient } from '@squad/db';
import { servers } from '@squad/db/schema';
import { and, eq, isNull, lt, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';

/**
 * How long a delete claim stays valid before another call may take it over (a crashed run). Ten
 * minutes sit well above a normal teardown (a minute or two) and below the sum of the per-call
 * bridge budgets only in the pathological case. A takeover is safe because the teardown steps are
 * idempotent and every write that ends a run checks that the run still owns the claim.
 */
const DELETE_CLAIM_LEASE_MINUTES = 10;

/**
 * Thrown by `softDeleteServer` when another delete of the same server is running or has
 * already finished, so the caller must not start a second teardown.
 */
export class ServerDeleteConflictError extends Error {
  readonly statusCode = 409;

  constructor(serverId: string) {
    super(`server ${serverId} is already being deleted or has been deleted`);
    this.name = 'ServerDeleteConflictError';
  }
}

/**
 * Claims a server for deletion by setting `servers.deleting_at` with a conditional UPDATE. A claim
 * older than {@link DELETE_CLAIM_LEASE_MINUTES} belongs to a crashed run and is taken over.
 *
 * @returns the claim timestamp as text: a JS Date would drop the microseconds, and
 *   {@link ownsClaim} compares it for equality.
 * @throws {ServerDeleteConflictError} when another delete holds the server or it is already deleted.
 */
export async function claimDelete(db: DatabaseClient, serverId: string): Promise<string> {
  const claimed = await db
    .update(servers)
    .set({ deletingAt: sql`now()` })
    .where(
      and(
        eq(servers.id, serverId),
        isNull(servers.deletedAt),
        or(
          isNull(servers.deletingAt),
          lt(servers.deletingAt, sql`now() - make_interval(mins => ${DELETE_CLAIM_LEASE_MINUTES})`),
        ),
      ),
    )
    .returning({ claimedAt: sql<string>`${servers.deletingAt}::text` });
  const claimedAt = claimed[0]?.claimedAt;
  if (!claimedAt) throw new ServerDeleteConflictError(serverId);
  return claimedAt;
}

/**
 * The condition that the row still carries the claim taken at `claimedAt`. A write that ends a run
 * matches no row when another run took the claim over after the lease ran out.
 */
export function ownsClaim(claimedAt: string): SQL {
  return sql`${servers.deletingAt} = ${claimedAt}::timestamptz`;
}

/**
 * Clears this run's claim after a failed teardown. A failure to release is logged and swallowed so
 * the caller can rethrow the teardown error; the lease expires the claim anyway.
 */
export async function releaseClaim(
  db: DatabaseClient,
  log: Pick<FastifyBaseLogger, 'warn'>,
  serverId: string,
  claimedAt: string,
): Promise<void> {
  try {
    await db
      .update(servers)
      .set({ deletingAt: null })
      .where(and(eq(servers.id, serverId), isNull(servers.deletedAt), ownsClaim(claimedAt)));
  } catch (err) {
    log.warn({ serverId, err }, 'server-delete: could not release the claim');
  }
}
