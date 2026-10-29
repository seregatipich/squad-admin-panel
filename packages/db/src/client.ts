import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { warnIfPrivilegedRole } from './role-check.js';
import * as schema from './schema/index.js';

export type DatabaseClient = ReturnType<typeof createDatabaseClient>;

/** Hard-coded historical default, kept as the fallback for every caller that does not set `DATABASE_POOL_MAX`. */
const DEFAULT_POOL_MAX = 16;

/**
 * Per-session PostgreSQL timeouts, in milliseconds; `0` disables one.
 *
 * - `statementTimeoutMs` — `statement_timeout`: cancels one statement that
 *   runs longer (SQLSTATE `57014`).
 * - `lockTimeoutMs` — `lock_timeout`: cancels a statement that waits longer
 *   for a lock, including advisory locks such as the `audit_log` chain lock
 *   (SQLSTATE `55P03`).
 * - `idleInTransactionSessionTimeoutMs` —
 *   `idle_in_transaction_session_timeout`: terminates a session left idle
 *   inside an open transaction, releasing its locks (SQLSTATE `25P03`).
 *
 * See https://www.postgresql.org/docs/16/runtime-config-client.html.
 */
export interface SessionTimeouts {
  statementTimeoutMs: number;
  lockTimeoutMs: number;
  idleInTransactionSessionTimeoutMs: number;
}

/**
 * The API's request-path budget. Interactive requests never legitimately run
 * a 30 s statement; a runaway one now fails instead of pinning a pool
 * connection, and a request stuck behind a lock (the global `audit_log` chain
 * lock included) fails after 10 s instead of queueing every later request.
 */
export const API_SESSION_TIMEOUTS: SessionTimeouts = {
  statementTimeoutMs: 30_000,
  lockTimeoutMs: 20_000,
  idleInTransactionSessionTimeoutMs: 60_000,
};

/**
 * The default for background workers: generous, so a slow but legitimate
 * batch is not cancelled, while a hung statement, lock wait or abandoned
 * transaction is still bounded. config-sync deliberately keeps a transaction
 * open across bridge and RCON I/O (seconds), well inside the idle budget.
 */
export const WORKER_SESSION_TIMEOUTS: SessionTimeouts = {
  statementTimeoutMs: 10 * 60_000,
  lockTimeoutMs: 60_000,
  idleInTransactionSessionTimeoutMs: 10 * 60_000,
};

/**
 * For long jobs whose statements may legitimately run for a long time
 * (leaderboard and presence recomputation, partition DDL, statistics): no
 * statement or lock timeout, but an abandoned transaction is still ended.
 */
export const LONG_JOB_SESSION_TIMEOUTS: SessionTimeouts = {
  statementTimeoutMs: 0,
  lockTimeoutMs: 0,
  idleInTransactionSessionTimeoutMs: 10 * 60_000,
};

/**
 * Every timeout off, explicitly: the migrator and the audit-chain verifier
 * use it so a role- or database-level default (`ALTER ROLE … SET
 * statement_timeout`) cannot cancel a migration or a full-chain read.
 */
export const NO_SESSION_TIMEOUTS: SessionTimeouts = {
  statementTimeoutMs: 0,
  lockTimeoutMs: 0,
  idleInTransactionSessionTimeoutMs: 0,
};

/** `lock_timeout` the migrator uses when `MIGRATE_LOCK_TIMEOUT_MS` is unset or empty. */
export const DEFAULT_MIGRATE_LOCK_TIMEOUT_MS = 30_000;

/**
 * The migrator's budget: no statement or idle-in-transaction timeout (a
 * migration may legitimately run for minutes), but a finite `lock_timeout`.
 * Every pending migration runs in one transaction, so a DDL statement that
 * queues behind a long-running api or worker transaction would otherwise block
 * the deploy, and every query queued behind that DDL, indefinitely; with a
 * lock timeout it fails with SQLSTATE 55P03 and the deploy aborts before any
 * app container is replaced.
 *
 * @param env - The process environment (or a test stand-in).
 *   `MIGRATE_LOCK_TIMEOUT_MS` is the lock timeout in milliseconds, `0`
 *   disables it, unset or empty keeps {@link DEFAULT_MIGRATE_LOCK_TIMEOUT_MS}.
 * @returns The session timeouts for the migrator connection.
 * @throws Error when `MIGRATE_LOCK_TIMEOUT_MS` is not a non-negative integer.
 */
export function migrationSessionTimeouts(env: NodeJS.ProcessEnv): SessionTimeouts {
  const raw = env.MIGRATE_LOCK_TIMEOUT_MS ?? '';
  if (raw !== '' && !/^\d+$/.test(raw)) {
    throw new Error(`MIGRATE_LOCK_TIMEOUT_MS must be a non-negative integer (got '${raw}')`);
  }
  return {
    ...NO_SESSION_TIMEOUTS,
    lockTimeoutMs: raw === '' ? DEFAULT_MIGRATE_LOCK_TIMEOUT_MS : Number(raw),
  };
}

/**
 * How often, in milliseconds, the server checks that the client of a running statement is still
 * connected (`client_connection_check_interval`: PostgreSQL 14+ on Linux, 15+ also on macOS and
 * BSD; a server that cannot check refuses a nonzero value, so a connection to Postgres on Windows
 * fails, and the panel only runs Postgres in Linux containers). A process that dies
 * mid-query (a deploy recreating a worker container) otherwise leaves its backend running the
 * statement until it finishes, which for the long jobs (no `statement_timeout`) took hours and
 * piled up on every deploy (D-025).
 */
export const CLIENT_CONNECTION_CHECK_INTERVAL_MS = 10_000;

/**
 * Renders {@link SessionTimeouts} as postgres.js `connection` parameters, plus
 * {@link CLIENT_CONNECTION_CHECK_INTERVAL_MS}, which every session gets. They
 * travel in the startup packet, so they apply to every pooled connection
 * from its first statement and override role/database defaults; a single
 * transaction can still override them with `SET LOCAL`.
 *
 * The values are strings on purpose: postgres.js leaves every falsy
 * parameter out of the startup packet, so a numeric `0` ("disabled") would
 * silently fall back to the role/database default instead of disabling it.
 *
 * @param timeouts - The timeouts to apply.
 * @returns Startup parameters to spread into the postgres.js `connection` option.
 */
export function sessionTimeoutParameters(timeouts: SessionTimeouts): Record<string, string> {
  return {
    statement_timeout: String(timeouts.statementTimeoutMs),
    lock_timeout: String(timeouts.lockTimeoutMs),
    idle_in_transaction_session_timeout: String(timeouts.idleInTransactionSessionTimeoutMs),
    client_connection_check_interval: String(CLIENT_CONNECTION_CHECK_INTERVAL_MS),
  };
}

/**
 * Opens the single connection of an operator CLI (`pnpm db:dossier-reconcile`,
 * `db:combat-bleed-out-weapons`, `db:combat-non-vehicle-pawns`,
 * `db:server-daily-teamkills`). It sets only
 * {@link CLIENT_CONNECTION_CHECK_INTERVAL_MS}, so a run stopped with Ctrl-C or
 * killed mid-statement no longer leaves its statement running on the server
 * (D-025). The statement, lock and idle timeouts stay at the server's
 * defaults on purpose: an operator run may legitimately scan or rewrite for a
 * long time and is watched by the person who started it.
 *
 * @param url - PostgreSQL connection URL.
 * @returns A postgres.js client with `max: 1` that drops server notices.
 */
export function createOperatorSql(url: string): postgres.Sql {
  return postgres(url, {
    max: 1,
    onnotice: () => undefined,
    connection: {
      client_connection_check_interval: String(CLIENT_CONNECTION_CHECK_INTERVAL_MS),
    },
  });
}

/**
 * Every process that calls this (the API, plus log-ingest, rcon, discord,
 * automation and config-sync, each with their own pool) used to hard-code
 * `max: 16` with no way to size it down. Summed across every process the
 * panel runs, that pool budget (~130+ connections) comfortably exceeds
 * Postgres's un-tuned `max_connections` default of 100, so a load spike can
 * starve everything else — including an operator's own `psql` and the
 * migrator — of a connection.
 *
 * `DATABASE_POOL_MAX`, when set, overrides the per-process pool size; a
 * worker deployment can set it to 2–4 while the API keeps a larger pool,
 * without a code change. See `.env.example` for the recommended budget.
 */
function resolvePoolMax(): number {
  const raw = process.env.DATABASE_POOL_MAX;
  if (!raw) return DEFAULT_POOL_MAX;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_POOL_MAX;
}

/** Options of {@link createDatabaseClient}. */
export interface DatabaseClientOptions {
  /** Session timeouts of every pooled connection; defaults to {@link WORKER_SESSION_TIMEOUTS}. */
  timeouts?: SessionTimeouts;
  /**
   * Receives the warning logged once per process when the connection runs as a
   * superuser or as the owner of `audit_log`/`config_versions` (see
   * {@link warnIfPrivilegedRole}); defaults to `console.warn`.
   */
  warn?: (message: string) => void;
}

/**
 * Creates the pooled Drizzle client of one process.
 *
 * @param url - PostgreSQL connection URL.
 * @param options - See {@link DatabaseClientOptions}.
 * @returns The Drizzle client; its postgres.js pool is `$client`. Starting it
 *   also runs the non-blocking privileged-role check of {@link warnIfPrivilegedRole}.
 */
export function createDatabaseClient(url: string, options: DatabaseClientOptions = {}) {
  const sql = postgres(url, {
    max: resolvePoolMax(),
    idle_timeout: 30,
    connect_timeout: 10,
    prepare: false,
    connection: sessionTimeoutParameters(options.timeouts ?? WORKER_SESSION_TIMEOUTS),
  });
  void warnIfPrivilegedRole(sql, options.warn ?? ((message) => console.warn(message)));
  return drizzle(sql, { schema });
}

export { schema };
