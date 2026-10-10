# `db` — Configuration

---

## Environment variables

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `DATABASE_URL` | Yes | — | all | PostgreSQL connection string in `postgres://user:pass@host:port/dbname` format | Yes |
| `POSTGRES_PASSWORD` | Yes (migrator container) | — | Docker Compose `postgres` service | Password for the `admin` Postgres superuser created by the `postgres` Docker image | Yes |
| `TEST_DATABASE_URL` | No | falls back to `DATABASE_URL` | test | Override the database URL for Tier 2 integration tests to target a dedicated test database | Yes |

---

## `DATABASE_URL` format

```
postgres://admin:<POSTGRES_PASSWORD>@<host>:5432/admin
```

| Scenario | `<host>` value | Notes |
|---|---|---|
| Inside Docker Compose (`api`, workers) | `postgres` | Service name resolves via Compose DNS |
| Host-side migration run | `127.0.0.1` | Postgres port is published on the host in `docker/compose.yml` |
| CI (GitHub Actions) | `127.0.0.1` | Postgres service container started in the job |
| Tier 2 integration tests on host | `127.0.0.1` | Same as host-side migration |

**Example (host-side migrate):**

```bash
DATABASE_URL=postgres://admin:changeme@127.0.0.1:5432/admin pnpm db:migrate
```

**Example (inside Docker Compose):**

```yaml
environment:
  DATABASE_URL: postgres://admin:${POSTGRES_PASSWORD}@postgres:5432/admin
```

---

## Connection pool settings

### Production (`apps/api`)

Set in `packages/db/src/client.ts` (`createDatabaseClient`):

| Setting | Value | Notes |
|---|---|---|
| `max` | `16` | Maximum simultaneous connections |
| `idle_timeout` | `30` | Seconds before an idle connection is returned to the pool |
| `connect_timeout` | `10` | Seconds before a new connection attempt times out |
| `prepare` | `false` | Prepared statements disabled; required if running behind PgBouncer in transaction mode |

### Test / integration

Tests create their own client directly using `postgres(url, { max: 3, onnotice: () => undefined })`. The lower ceiling of 3 prevents port exhaustion when multiple test files run in parallel. The `onnotice` suppresses Postgres NOTICE messages from triggers during tests.

### Session timeouts

Every connection carries `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout` as postgres.js `connection` (startup) parameters, so they apply from the first statement and override role/database defaults. Profiles live in `packages/db/src/client.ts`:

| Profile | `statement_timeout` | `lock_timeout` | `idle_in_transaction_session_timeout` | Used by |
|---|---|---|---|---|
| `API_SESSION_TIMEOUTS` | 30 s | 20 s | 60 s | `apps/api` (`plugins/database.ts`) |
| `WORKER_SESSION_TIMEOUTS` (default of `createDatabaseClient` and `runWorker`) | 10 min | 60 s | 10 min | rcon, log-ingest, automation, discord, config-sync, scheduler, ban-sync, diag-flush and every `runWorker` worker without its own profile |
| `LONG_JOB_SESSION_TIMEOUTS` | off | off | 10 min | leaderboard-aggregator, presence-daily, event-partition, stats (`postgres.timeouts` in `runWorker`) |
| `NO_SESSION_TIMEOUTS` | off | off | off | the migrator (`src/migrate.ts`), `scripts/verify-audit-chain.ts` |

A statement over budget fails with SQLSTATE `57014` (`canceling statement due to statement timeout`), a lock wait over budget with `55P03` (`canceling statement due to lock timeout`; the global `audit_log` chain lock counts), and a transaction left idle has its session terminated (`25P03`). A query that legitimately needs longer raises its own budget inside a transaction with `SET LOCAL statement_timeout = …` — `GET /api/v1/audit/verify-chain` raises it to its 10-minute lock TTL, `GET /api/v1/combat-events` lowers it for its filtered count. The values are sent as strings because postgres.js drops a falsy startup parameter, so a numeric `0` would not disable anything.

### Migration runner

`packages/db/src/migrate.ts` uses `max: 1` — a single connection is sufficient for sequential DDL execution — and `NO_SESSION_TIMEOUTS`, so a role- or database-level `statement_timeout` cannot cancel a migration.

---

## Drizzle configuration

`packages/db/drizzle.config.ts` is read by `drizzle-kit generate` (through `pnpm db:generate`) and `drizzle-kit studio`:

```ts
defineConfig({
  dialect: 'postgresql',
  schema: './dist/schema/index.js',  // compiled output, not source
  out: './drizzle',
  ...(url ? { dbCredentials: { url } } : {}),  // url = process.env.DATABASE_URL
  strict: true,
  verbose: true,
});
```

`pnpm db:generate` needs no database: it diffs the schema against the latest snapshot in `drizzle/meta`. Only `pnpm db:studio` connects, so only it needs `DATABASE_URL`.

---

## Session storage notes

Sessions are stored in the `sessions` table in Postgres, not in Redis. The `__Host-sid` cookie value is the `sessions.id` column. Redis stores RCON status (`rcon:status:{id}`), worker heartbeats (`worker:heartbeat:{name}`), and the config-blame cache (`config-blame:{tip_version_id}`). There is no Redis-backed session store.

---

## Docker Compose Postgres service

The `postgres` service in `docker/compose.yml` uses the official `postgres:18-alpine` image. The database and user named `admin` are created automatically from `POSTGRES_USER` and `POSTGRES_DB` environment variables. Port `5432` is published on the host for external access (migrations, Drizzle Studio, test runs).

Data is persisted in the `pgdata18` named volume, mounted at `/var/lib/postgresql` (the image keeps the cluster in `18/docker` below it; see [Postgres major upgrade](../../operations/postgres-major-upgrade.md)). To reset the database:

```bash
docker compose down -v   # drops the pgdata18 volume
docker compose up -d postgres
DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm db:migrate
```
