# `@squad/db` — Public API

Consumed only by `apps/api` and the worker processes; the web app never imports it.

| Import path | Purpose |
|---|---|
| `@squad/db` | `DatabaseClient` type, `createDatabaseClient`, session-timeout profiles, write helpers, `schema` namespace |
| `@squad/db/schema` | Every Drizzle table object and its inferred row / insert types (`ServerRow`, `NewServer`, ...) |
| `packages/db/src/migrate.ts` (`pnpm db:migrate`) | Standalone migration runner |

Table objects and type names are the barrel in [`packages/db/src/schema/index.ts`](../../../packages/db/src/schema/index.ts); `panel_meta` exports only a row type (singleton).

## `createDatabaseClient(url: string, timeouts?): DatabaseClient`

Returns a typed Drizzle client over the `postgres` driver. `DatabaseClient` is `ReturnType<typeof createDatabaseClient>` and is the type of the `app.db` Fastify decorator. Pool settings are fixed in [`packages/db/src/client.ts`](../../../packages/db/src/client.ts): `max 16`, `idle_timeout 30` s, `connect_timeout 10` s, `prepare false` (PgBouncer-compatible). Session timeouts: [configuration.md](configuration.md#session-timeouts).

```ts
const db = createDatabaseClient(process.env.DATABASE_URL!);
app.decorate('db', db);
```

## Config file writes: `withConfigFileLock`, `withConfigWriteLock`, `appendConfigVersion`

Every panel writer of a config file (the API's config editor, drift/reset/restore and unban paths) serializes on one advisory lock and records history through the same helpers.

- `configFileLockName(serverId, name)` is `config-write:<serverId>:<name>`; `withConfigFileLock(db, serverId, name, work)` runs `work(tx)` in a transaction holding `pg_advisory_xact_lock(hashtextextended(<that name>, 0))`. `packages/db/test/config-versions.test.ts` pins both.
- `withConfigWriteLock(db, lockName, work)` holds the session-level advisory lock `hashtextextended(lockName, 0)` on one connection reserved with `db.$client.reserve()` and runs `work(lockedDb)` with no transaction open; `lockedDb` is a client bound to that same connection (each statement autocommits), so a writer needs one connection whatever the pool size. Afterwards it runs `pg_advisory_unlock` and decides from the connection state: when the server answered (the unlock, or a lock that failed with any server error, a `PostgresError`) the connection goes back to the pool; when the connection is lost the handle is dropped, because the dead session took the lock with it and the patched driver never reuses or releases a closed reserved connection. A live session whose unlock failed is ended with `pg_terminate_backend`, which takes the lock with it, and the result of `work` is still returned; only when that terminate fails too is the unlock error thrown, and the dropped handle's orphaned session keeps the lock until it dies. The error of `work` wins over an unlock error. After a failed lock it unlocks only a lock the session actually holds (one granted just before a cancel, found in `pg_locks`), so a lock timeout never logs PostgreSQL's "you don't own a lock" WARNING. `packages/db/test/config-write-lock.test.ts` pins these cases. Session and transaction locks on one key block each other, so it excludes `withConfigFileLock` and `withAdminsCfgServerLock` (lock name `adminsCfgLockName(serverId)`, `admins-cfg-sync:<serverId>`). The API's `writeVersion` uses it so a slow bridge never leaves a transaction idle past `idle_in_transaction_session_timeout`: it writes the disk first and inserts the history row after, and a failed insert leaves disk bytes that the next write snapshots as a `system` version.
- `appendConfigVersion(tx, input)` is `configVersionTip` (the file's history tip) plus `insertConfigVersion` (a `config_versions` row linked through `parent_version_id`); when the tip already has the same `sha256` it inserts nothing and returns `{ unchanged: true }`. Inside `withConfigFileLock` call it before the disk write, so a failed write rolls the row back; `writeVersion` calls the two halves itself around the disk write.

## Audit and event writes: `appendAuditEntry`, `appendAuditEntries`, `insertEventEnvelope`

- `appendAuditEntry(db, entry)` inserts one `audit_log` row (`entry.actor` is `{ kind: 'system', label }` or `{ kind: 'steam', playerId, tokenId? }`; unset optional fields become NULL). `row_hash` is NOT NULL, so the insert carries an empty placeholder and the trigger computes the real chain. `appendAuditEntries(db, entries)` writes several rows in one INSERT. The trigger holds the chain lock until COMMIT, so inside a transaction call them last ([data-model.md](data-model.md#audit_log)). `packages/db/test/audit-append.test.ts` recomputes the v2 hash of rows written this way.
- `insertEventEnvelope(db, envelope)` inserts an `EventEnvelope` into `events` (`ts` becomes `occurred_at`, `type` becomes `kind`) with `ON CONFLICT (event_id, occurred_at) DO NOTHING` and returns `true` when the row was new. The envelope type is structural (`EventEnvelopeRecord`), so the package does not depend on shared-types.

## Bans.cfg observation: `extractBansCfgLines`, `diffBansCfgLines`, `loadBansCfgObservation`, `compactGoneLines`, `resolveBanLineStatus`

`packages/db/src/bans-cfg-observation.ts`, issue #196. `config-sync` stores the changes of a panel-hosted server's `Bans.cfg` as `bans_cfg.changed` events (`BANS_CFG_CHANGED_KIND`) and these functions are the one definition of how they are read.

- `extractBansCfgLines(content)` reduces a file body to its distinct `{ id, expiryUnix }` lines with `parseBanLine`; `diffBansCfgLines(previous, current)` returns the `added` and `removed` lines (a changed expiry is one of each).
- `loadBansCfgObservation(db, serverId)` starts from the server's newest `bans_cfg.checkpoint` event (`BANS_CFG_CHECKPOINT_KIND`, the daily snapshot of the whole observation; none yet means the fold starts empty), then folds the `bans_cfg.changed` events strictly after it oldest first: `{ baselineAt, present: [{ id, expiryUnix, seenAt }], gone: [{ ..., goneAt }], checkpointAt }`; `baselineAt` is `null` when the server was never observed and `checkpointAt` is the time of the checkpoint the fold started from (`null` when none exists). The checkpoint is looked up in the last three days first, so a read does not scan the server's history. The payload is read structurally (the package does not depend on shared-types); malformed lines are skipped.
- `compactGoneLines(gone, now, ledgerBans)` shrinks the `gone` list the worker stores in a checkpoint: the latest vanish per line (id and expiry), and of those only vanishes newer than `BANS_CFG_GONE_HORIZON_DAYS` (90, at least the 90-day log window of the effective-bans view and the 7-day retention of the unmanaged-line list; a test keeps it so) or ones that a ledger ban in force (`InForceLedgerBan`: its ids and creation time) created before the vanish can still read. A ban created later reads only newer vanishes, so dropping the rest changes no reader's answer (`apps/api/test/integration/bans-cfg-gone-horizon.test.ts` runs the effective-bans view from the whole log and from a checkpoint).
- `resolveBanLineStatus(observation, ids, issuedAt, now)` gives a ledger ban's `{ lineInFile, goneAt, expiredInFile }` (ids are matched case-insensitively; only lines that vanished after `issuedAt` count), or `null` before the first observation. The first call for an observation groups its lines by id, so reading every ban of a view does not scan all lines per ban. Rules: [Remote lists](../../operations/remote-lists.md#banscfg-observation-gone_at-and-expired_in_file).

## Migration runner and generator

`pnpm db:migrate` applies `./drizzle` via `drizzle-orm/postgres-js/migrator` on a single connection; applied files are tracked in `__drizzle_migrations` (created on first run) and skipped on re-run, so it is idempotent. In Compose the `migrator` service runs `node dist/migrate.js` (`docker compose run --rm migrator`).

```bash
pnpm db:generate <slug>           # SQL for the schema change
pnpm db:generate <slug> --custom  # empty file for hand-written DDL
```

The generator builds the package, runs `drizzle-kit generate` ([`drizzle.config.ts`](../../../packages/db/drizzle.config.ts), diff of `dist/schema/index.js` against the latest snapshot in `drizzle/meta`, no database touched) and renames the result to the next `NNNN_<slug>.sql` ([`src/generate-migration.ts`](../../../packages/db/src/generate-migration.ts)). Review the file: hash-chain triggers, unmodelled `WHERE` predicates and partition bootstrapping must be added by hand. `test/schema-snapshot.test.ts` fails when schema and snapshot disagree.
