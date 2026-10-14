# `db` — database schema

Postgres 18+ via Drizzle ORM. Source of truth for the operational data model. The schema lives in TypeScript ([`packages/db/src/schema/`](../../../packages/db/src/schema/)); migrations are SQL ([`packages/db/drizzle/`](../../../packages/db/drizzle/)). The package owns no business logic; it provides the schema and inferred row types, the client factory, the migration runner and a few shared write helpers.

- [api.md](api.md) — entry points, client, config-file / audit / event write helpers, migration runner.
- [configuration.md](configuration.md) — `DATABASE_URL`, pool settings, session timeouts.
- [data-model.md](data-model.md) — table index and non-obvious invariants.

## Migrations

```bash
DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm db:migrate
pnpm db:generate <slug>   # after a schema edit; review packages/db/drizzle/<n>_<slug>.sql
```

The generated SQL is not authoritative: audit triggers, monthly partitions and functional indexes are hand-written into the migration. The runner (`packages/db/src/migrate.ts`) reads `DATABASE_URL`, opens one connection with no session timeouts, applies the files not yet recorded in `__drizzle_migrations`, and prints `migrations applied`. Rules: [operations/migrations.md](../../operations/migrations.md).

## Audit chain

`audit_log` rows are hashed by the `audit_log_append()` trigger (SHA-256 of the previous `row_hash` plus the canonical row, see [data-model.md](data-model.md#audit_log)). Verify:

```bash
DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm verify:audit-chain
```

`scripts/verify-audit-chain.ts` walks `id` order, recomputes each hash and exits 1 on the first mismatch, printing the offending `id`. Exit 0 means the chain is intact; use it to tell a trigger-blocked mutation (`audit_log is append-only`, expected) from real corruption. [`architecture/security.md`](../../architecture/security.md) covers the integrity model.

## Testing

Schema surface tests (`packages/db/test/schema.test.ts`) need no database; `client.test.ts` and the API tests need Postgres. Setup, env vars and per-test databases: [docs/development/local-test-setup.md](../../development/local-test-setup.md) and [testing.md](../../development/testing.md).

```bash
pnpm --filter @squad/db exec vitest run
```

- Tests cannot delete from `audit_log` (append-only); they delete their own `players` rows (sessions, tokens and histories cascade, `audit_log` actor columns are `NO ACTION`, so scope assertions by unique `action_type`/`target_id`).
- Test clients use `postgres(url, { max: 3, onnotice: () => undefined })` to avoid exhausting connections and to silence trigger NOTICEs.

## Troubleshooting

- `EAI_AGAIN postgres` / `ENOTFOUND postgres` in host-side tests: the `postgres` hostname only resolves inside the Compose network. Use `127.0.0.1` (the port is published).
- `audit_log is append-only` on a DELETE/UPDATE: expected; the trigger refuses it.
- `config_versions is append-only` on server delete: the delete trigger must have `WHEN (pg_trigger_depth() = 0)`; check with `SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = 'config_versions'::regclass`.
- `panel_meta_singleton` violation: only `id = 1` may exist; use `UPDATE`.
- Requests hang or fail with `connection timeout exceeded`: the pool (`max: 16`) is held by long queries or `idle in transaction` sessions. Find them in `pg_stat_activity` (`state = 'idle in transaction'`), terminate with `pg_terminate_backend(pid)` if safe, and do not hold a transaction across slow I/O (bridge, RCON).
- SQLSTATE `57014` (statement timeout), `55P03` (lock timeout) or `25P03` (idle-in-transaction): the statement exceeded its [session-timeout profile](configuration.md#session-timeouts). A `55P03` on an `INSERT INTO audit_log` means another transaction held the global audit-chain lock that long, usually one that kept working after its audit insert ([audit insert last](data-model.md#audit_log)). Find the slow statement and lock holder in `pg_stat_activity` (`xact_start`, `wait_event_type`); for a legitimately long query use `SET LOCAL statement_timeout` or `LONG_JOB_SESSION_TIMEOUTS` instead of raising the profile.
- A migration present in the repo but "already applied" with the column missing: the database was migrated from another branch. Compare `SELECT * FROM __drizzle_migrations ORDER BY created_at` with `drizzle/meta/_journal.json`; fix forward with a new `IF NOT EXISTS` migration rather than resetting a shared database.
