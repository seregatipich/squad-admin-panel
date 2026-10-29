import postgres from 'postgres';
import { CLIENT_CONNECTION_CHECK_INTERVAL_MS } from './client.js';

// Not re-exported from the package barrel: these connections have no statement, lock or idle
// timeouts, which only an operator watching the run may accept.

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
