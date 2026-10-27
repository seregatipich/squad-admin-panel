/**
 * Postgres error-code detection that survives driver wrapping: drizzle-orm wraps
 * the postgres-js error, so the SQLSTATE can sit on `err.cause` (or deeper)
 * rather than on the thrown object, and a flat `err.code === '23505'` check
 * would miss it and answer 500 instead of the intended 4xx. This is the one
 * cause-chain walker of the API and the workers; do not hand-roll another.
 *
 * @see https://www.postgresql.org/docs/current/errcodes-appendix.html
 */

/** Unique-constraint violation. */
export const PG_UNIQUE_VIOLATION = '23505';
/** Foreign-key violation. */
export const PG_FOREIGN_KEY_VIOLATION = '23503';

/** Check-constraint violation, also raised by triggers such as `players_last_owner_guard`. */
export const PG_CHECK_VIOLATION = '23514';

/** How many `cause` links are followed before giving up. */
const MAX_CAUSE_DEPTH = 5;

/** The fields of a driver error this module reads. */
interface PgErrorLike {
  code?: unknown;
  constraint_name?: unknown;
  constraint?: unknown;
  cause?: unknown;
}

/**
 * Returns the first error in the `cause` chain of `err` (itself included, at most
 * {@link MAX_CAUSE_DEPTH} links) for which `matches` is true, or `null`.
 */
function findInCauseChain(
  err: unknown,
  matches: (candidate: PgErrorLike) => boolean,
): PgErrorLike | null {
  let current: unknown = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth += 1) {
    if (typeof current !== 'object') return null;
    const candidate = current as PgErrorLike;
    if (matches(candidate)) return candidate;
    current = candidate.cause;
  }
  return null;
}

function constraintOf(candidate: PgErrorLike): unknown {
  return candidate.constraint_name ?? candidate.constraint;
}

/**
 * Whether `err`, or any error in its `cause` chain, carries SQLSTATE `code`.
 *
 * @param err - Anything thrown by a database call.
 * @param code - The five-character SQLSTATE to look for.
 * @returns `true` when a matching `code` is found within the first
 *   {@link MAX_CAUSE_DEPTH} links of the chain.
 */
export function hasPgErrorCode(err: unknown, code: string): boolean {
  return findInCauseChain(err, (candidate) => candidate.code === code) !== null;
}

/**
 * The SQLSTATE and constraint name of the first error in the cause chain that
 * carries a string `code`; `{}` when none does.
 */
export function pgErrorDetails(err: unknown): { code?: string; constraint?: string } {
  const found = findInCauseChain(err, (candidate) => typeof candidate.code === 'string');
  if (!found) return {};
  const constraint = constraintOf(found);
  return {
    code: found.code as string,
    ...(typeof constraint === 'string' ? { constraint } : {}),
  };
}

/**
 * Whether a database error is a Postgres unique-constraint violation
 * (SQLSTATE 23505), on the error itself or a few `cause` links down.
 *
 * @param err - Whatever a query rejected with.
 * @param constraint - When given, only a violation of this named constraint
 *   matches, so callers can tell e.g. a slug conflict from a primary-key one.
 * @returns True for a matching unique violation in the first five links.
 */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  return (
    findInCauseChain(
      err,
      (candidate) =>
        candidate.code === PG_UNIQUE_VIOLATION &&
        (constraint === undefined || constraintOf(candidate) === constraint),
    ) !== null
  );
}

/**
 * Whether `err` is a violation with SQLSTATE `code` of the constraint (or trigger
 * check) named `constraint`, anywhere in the cause chain.
 */
export function isConstraintViolation(err: unknown, code: string, constraint: string): boolean {
  return (
    findInCauseChain(
      err,
      (candidate) => candidate.code === code && candidate.constraint_name === constraint,
    ) !== null
  );
}

/**
 * Resolves the constraint a unique violation (SQLSTATE `23505`) broke, or `null`
 * when `err` is not one. The cause chain is walked because the drizzle wrapper
 * carries only a "Failed query: ..." message. For a unique index the constraint
 * name is the index name; `''` means the violation names no constraint.
 */
export function uniqueViolationConstraint(err: unknown): string | null {
  const found = findInCauseChain(err, (candidate) => candidate.code === PG_UNIQUE_VIOLATION);
  if (!found) return null;
  return typeof found.constraint_name === 'string' ? found.constraint_name : '';
}
