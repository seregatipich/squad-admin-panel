# `db` — Configuration

## Environment variables

| Name | Required | Default | Description |
|---|---:|---|---|
| `DATABASE_URL` | Yes | — | Connection string `postgres://admin:<POSTGRES_PASSWORD>@<host>:5432/admin`. Host is `postgres` inside Compose, `127.0.0.1` on the host, in CI and in host-side tests (the port is published). Sensitive. |
| `POSTGRES_PASSWORD` | Yes (Compose) | — | Password of the `admin` superuser created by the `postgres` image. Sensitive. |
| `TEST_DATABASE_URL` | No | `DATABASE_URL` | Dedicated database for integration tests (see [local-test-setup.md](../../development/local-test-setup.md)). Sensitive. |

## Session timeouts

Every connection carries `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` as postgres.js `connection` (startup) parameters, so they apply from the first statement and override role/database defaults. Every connection built from `sessionTimeoutParameters` (the API, every worker through `runWorker`, the migrator) and the audit-chain verifier also carries `client_connection_check_interval = 10000` (`CLIENT_CONNECTION_CHECK_INTERVAL_MS`): while a statement runs, the server checks every 10 s that its client is still connected and ends the statement when it is gone, so a worker killed mid-query (a deploy recreating its container) no longer leaves a long statement running for hours (D-025; `packages/db/test/client-connection-check.test.ts`). The four operator CLIs (`db:dossier-reconcile`, `db:combat-bleed-out-weapons`, `db:combat-non-vehicle-pawns`, `db:server-daily-teamkills`) set it too through `createOperatorSql` (`packages/db/src/operator-sql.ts`, not exported from the package), so a run stopped with Ctrl-C does not leave its statement behind; it is the only parameter they set, so their statements keep the server's default timeouts. It needs PostgreSQL 14+ on Linux (15+ also on macOS and BSD): a server that cannot check refuses the setting and the connection fails, which is why the panel runs Postgres only in Linux containers. Profiles are in `packages/db/src/client.ts`:

| Profile | statement | lock | idle in transaction | Used by |
|---|---|---|---|---|
| `API_SESSION_TIMEOUTS` | 30 s | 20 s | 60 s | `apps/api` (`plugins/database.ts`) |
| `WORKER_SESSION_TIMEOUTS` (default of `createDatabaseClient` and `runWorker`) | 10 min | 60 s | 10 min | rcon, log-ingest, automation, discord, config-sync, scheduler, ban-sync, diag-flush and every `runWorker` worker without its own profile |
| `LONG_JOB_SESSION_TIMEOUTS` | off | off | 10 min | leaderboard-aggregator, presence-daily, event-partition, stats (`postgres.timeouts` in `runWorker`) |
| `NO_SESSION_TIMEOUTS` | off | off | off | the migrator, `scripts/verify-audit-chain.ts` |

A statement over budget fails with SQLSTATE `57014`, a lock wait with `55P03` (the global `audit_log` chain lock counts), an idle transaction has its session terminated (`25P03`). A query that legitimately needs longer raises its own budget in a transaction with `SET LOCAL statement_timeout = ...` (`GET /api/v1/audit/verify-chain` raises it to its 10-minute lock TTL; `GET /api/v1/combat-events` lowers it for its filtered count). Values are sent as strings because postgres.js drops a falsy startup parameter, so a numeric `0` would not disable anything.

## Pool

`createDatabaseClient`: `max 16`, `idle_timeout 30`, `connect_timeout 10`, `prepare false`. The migrator uses `max: 1`. Tests build their own client with `max: 3` and a no-op `onnotice`.

## Drizzle config

`packages/db/drizzle.config.ts` (dialect `postgresql`, schema `./dist/schema/index.js` i.e. compiled output, out `./drizzle`, `strict`) is read by `drizzle-kit generate` and `studio`. Only `pnpm db:studio` connects, so only it needs `DATABASE_URL`.

## Notes

- Sessions live in the `sessions` table, not Redis; the `__Host-sid` cookie is `sessions.id`. Redis holds `rcon:status:{id}`, `worker:heartbeat:{name}` and `config-blame:{tip_version_id}`.
- The `postgres` Compose service uses `postgres:18-alpine`; user and database `admin`, port 5432 published, data in the `pgdata18` volume mounted at `/var/lib/postgresql` ([major upgrade](../../operations/postgres-major-upgrade.md)). Reset a dev database with `docker compose down -v && docker compose up -d postgres && pnpm db:migrate`.
