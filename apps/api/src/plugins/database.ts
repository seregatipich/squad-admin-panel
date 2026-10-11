import { API_SESSION_TIMEOUTS, createDatabaseClient } from '@squad/db';
import fp from 'fastify-plugin';
import type { AppConfig } from '../config.js';

/** Seconds `app.close()` lets in-flight queries finish before the pool is torn down. */
const POOL_CLOSE_TIMEOUT_SECONDS = 5;

/**
 * Decorates `app.db` with the drizzle client and ends its postgres.js pool on
 * `app.close()`, so a graceful shutdown drains queries instead of dropping
 * them when the process exits. Every pooled connection runs under
 * {@link API_SESSION_TIMEOUTS} (30 s statement, 20 s lock wait, 60 s idle in
 * a transaction); a route that legitimately needs longer raises its own
 * budget with `SET LOCAL statement_timeout` inside a transaction, as
 * `GET /api/v1/audit/verify-chain` does.
 */
export default fp<{ config: AppConfig }>(async (app, opts) => {
  const db = createDatabaseClient(opts.config.DATABASE_URL, {
    timeouts: API_SESSION_TIMEOUTS,
    warn: (message) => app.log.warn(message),
  });
  app.decorate('db', db);
  app.addHook('onClose', async () => {
    await db.$client.end({ timeout: POOL_CLOSE_TIMEOUT_SECONDS });
  });
});
