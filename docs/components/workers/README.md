# Workers

All workers live in one workspace package, `@squad/workers` ([`apps/workers/`](../../../apps/workers/)), and ship as one `workers` image. Each is a standalone Node 26 process that reports liveness via `worker:heartbeat:{name}` (TTL 30 s, [`packages/shared-config/src/heartbeat.ts`](../../../packages/shared-config/src/heartbeat.ts)) and shuts down gracefully on `SIGINT`/`SIGTERM`, including a signal received during the first call to the database, Redis or the bridge. The API aggregates heartbeats at `/api/v1/health/workers`.

## Package layout

| Path | Holds |
|---|---|
| `src/<worker>/` | One worker's code; the entry point is `src/<worker>/index.ts` |
| `test/<worker>/` | That worker's tests |
| `test/_shared/` | The shared heartbeat/`SIGTERM` contract (`contract.ts`), the Vitest setup files and the database-isolation regression test |
| `dist/<worker>/index.js` | Build output (`tsconfig.build.json`, `src` only); the workers image runs it from `/app/apps/workers` with `WORKER=<worker>` |

One `package.json`, one `tsconfig.json` (type-checks `src` and `test` without emitting) and one [`vitest.config.ts`](../../../apps/workers/vitest.config.ts) with a project per worker, named after its directory, carrying that worker's setup (global setup and per-slot database clone, Redis database per slot, timeouts, `fileParallelism`); the files of a worker that mock modules or touch the environment move to a second project, `<worker>-isolated` ([Test isolation](../../development/testing.md#test-isolation)), so `--project '<worker>*'` selects both. Coverage thresholds are keyed by `src/<worker>/**`. Run one worker's suite with `pnpm --filter @squad/workers exec vitest run --project '<worker>*'`; coverage is global, so use `--coverage` on the whole suite (a single project leaves the other thresholded workers at 0 %).

Workers do not depend on each other: a file under `src/<a>/` never imports from `src/<b>/`. [`test/worker-boundaries.test.ts`](../../../apps/workers/test/worker-boundaries.test.ts) enforces it and also requires every worker to have an entry point, a test directory and a Vitest project. Code two workers need goes into a workspace package such as [`@squad/worker-kit`](#worker-kit).

## Startup and shutdown contract

Workers with asynchronous startup create `createGracefulShutdownController()` before the first `await` and call `markReady()` after the initial pass, before scheduling intervals or entering the main loop. The controller buffers a signal received during startup and runs cleanup once; a repeated signal joins the same cleanup. Every worker except `diag-flush` runs on [`@squad/worker-kit`](#worker-kit) and gets this from `runWorker`.

## Worker kit

[`packages/worker-kit`](../../../packages/worker-kit/) holds the lifecycle the workers share. A worker's `src/<worker>/index.ts` ends with one `runWorker({ name, entrypoint: import.meta.url, ... })` call (`log` defaults to `createWorkerLog(name)`):

- `postgres` / `redis` declare what the worker opens. A missing `DATABASE_URL` or `REDIS_URL` is logged `fatal` and exits `1`; `optional: true` lets the worker run without it (no Redis means no heartbeat and a no-op diag emitter). `postgres.drizzle` builds the Drizzle client as `ctx.db`; `postgres.options` overrides the default `{ max: 4, prepare: false }`; `postgres.service` opens the database like the long-running services (`createDatabaseClient`: pool sized by `DATABASE_POOL_MAX`, privileged-role warning) and implies `drizzle`. `redis.commandTimeoutMs` sets the ioredis command timeout (default 5 s, see [Redis command timeouts](#redis-command-timeouts)); `redis.logSource` copies the worker's log lines into the panel log stream under that source. Pools get session timeouts as startup parameters: `WORKER_SESSION_TIMEOUTS` (10 min statement, 60 s lock wait, 10 min idle in a transaction) unless `postgres.timeouts` names another profile (`LONG_JOB_SESSION_TIMEOUTS`: no statement or lock timeout); a `connection` entry in `postgres.options` wins. See [db configuration](../db/configuration.md#session-timeouts).
- The heartbeat is published with `heartbeatStatus` (default `running`); `<name_with_underscores>.started` / `.stopped` diag events are emitted unless `lifecycleDiag: false`.
- `setup(ctx)` runs synchronously and returns `ticks`: each has `intervalMs`, `run`, `failureMessage`, an `overlap` policy (`'skip'`, `{ warn }`, `'allow'`) and a `firstRunFailure` policy (`'fatal'` default, or `'log'`). A tick with `runAtStartup: false` skips the startup pass and first runs one interval after the worker is ready. `setup` may also return `startedPayload`, a `beforeFirstTick` hook, a `heartbeatStatus` that reads what `setup` built, a `healthy` gate and a `cleanup` hook (see below).
- `loops` are long-running jobs such as stream consumers: each receives `{ shouldStop, markProgress }` and runs until `shouldStop()` is true. A loop that returns or throws before shutdown is fatal (logged, exit `1`, the container restarts), and one that does not call `markProgress` for its `staleAfterMs` stops the heartbeat like a stale tick (a loop without `staleAfterMs` stays out of the gate). `stop` ends a blocked read at once. `healthy: () => boolean` is a further heartbeat gate, `false` stops the beat.
- Each pass has a timeout (`timeoutMs`, default 10 min). On expiry the runner logs `failureMessage`, emits `<name_with_underscores>.tick_timeout` (payload `timeoutMs`, cumulative `overruns`, `intervalMs`) and aborts the `AbortSignal` passed to `run(signal)`; the process is never killed. A pass that ignores the signal keeps the overlap guard held, so a hung pass is never started twice; pass the signal to fetch/query calls.
- The heartbeat reflects tick progress: once intervals are armed, the beat is skipped while any tick has not completed within `staleAfterMs` (default `intervalMs × staleAfterIntervals + timeoutMs`; `staleAfterIntervals` defaults to 3). The API sees `ts` age past `2 × interval` (behind), then a missing key (lost, `worker.heartbeat_lost`). Startup passes and `beforeFirstTick` are exempt.
- On `SIGINT`/`SIGTERM` the kit clears the intervals, calls each loop's `stop`, waits for in-flight passes (at most `shutdownTickWaitMs`, default 20 s, then logs `shutdown gave up waiting for in-flight passes` and aborts them) and, side by side, for the loops to return (the same cap; a loop that ignores its stop request is logged as `shutdown gave up waiting for loops` and left behind), runs the plan's `cleanup`, emits `stopped`, stops the heartbeat, closes Postgres and quits Redis. `shutdownWatchdogMs` (unset by default) bounds the whole sequence: past it the process exits `0` anyway. Keep `shutdownTickWaitMs` below the container `stop_grace_period` (30 s for every worker in `infrastructure/docker/compose.yml` and `infrastructure/docker/compose.stand.yml`, 130 s for the scheduler). Importing a worker's entry file from a test does not start it.

Exports for workers with their own loops: `positiveIntEnv(name, fallback)`, `integerEnv(name, fallback, { min, max })` (both fail fast on a malformed value), `requiredEnv(name, log?)` (exits 1 when unset), `createWorkerRedis(url, { commandTimeout, log? })` (shared ioredis options; reconnect delay exponential 400 ms to 2 s, half of each step randomised), `BoundedChain(maxDepth, onDrop)` (serialized promise chain that drops and reports new work past `maxDepth`; worker-rcon's per-server chat queue), `publishEnvelope(redis, envelope)` (XADD to `events:server:<id>` or `events:global`, capped at `EVENT_STREAM_MAXLEN`) and `publishEnvelopeOnce(redis, envelope, dedupGroup)` (adds the producer-side `dedup:<group>:<event_id>` key, written only after the XADD so a failed publish can be retried). `tsconfig.json` and `tsconfig.build.json` extend the shared [`.config/tsconfig.base.json`](../../../.config/tsconfig.base.json).

Only `diag-flush` keeps its own `main()`: it deliberately stays free of `@squad/db` and the kit.

Consumer-group workers (discord, automation, log-ingest, ban-sync) read their streams with `runStreamConsumer` from `src/stream-consumer.ts`: it discovers the streams, creates the group on each (a stream present at the first discovery starts at `bootStartId`, default `$`, every later one at `0`), reclaims stale entries, reads, and runs the worker's `handle` under the at-least-once rules (optional `dedup:<group>:<key>` marker checked before and set after the side effect, `XACK` last, a malformed entry acked after a warning, `'retry'` leaves an entry pending). Shared pieces live in `src/event-streams.ts`: `parseStreamEnvelope`, `ensureConsumerGroup`, `discoverEventStreams`, `scanStreams` and `LIVE_SERVER_STREAM`; the sidecar's `:shadow` stream is excluded in exactly one place. The reclaim sweep is `reclaimPendingEntries` from `src/stream-reclaim.ts`: it follows the `XAUTOCLAIM` cursor to the end and moves an entry whose handler keeps failing to the capped `events:dlq` stream after 10 deliveries (unless every entry of the sweep failed, which is read as an outage and holds the delivery count; see the data-flow doc) (`maxDeliveries` overrides the limit; `deadLetterStream` overrides the stream, which only tests do) (see [data flow](../../architecture/data-flow.md#reclaim-and-retries)).

### Redis command timeouts

A Redis blip must fail a command, not hang a tick, so worker clients set ioredis `commandTimeout` (with `maxRetriesPerRequest: null`, commands still wait out a reconnect up to that timeout):

| Client | `commandTimeout` | Reason |
| --- | --- | --- |
| `runWorker` default client (including `metrics-sampler`, `scheduler`, `config-sync`) | 5 s | No blocking reads. `config-sync` reads streams with `XREADGROUP ... BLOCK 5000` on a `duplicate()` (`duplicateForBlockingRead`) whose timeout is the block window plus 10 s, because ioredis applies `commandTimeout` client-side. |
| `automation`, `rcon`, `log-ingest`, `ban-sync`, `discord` (`redis.commandTimeoutMs`) and `diag-flush` main client and their `duplicate()`s | 15 s | They issue `XREADGROUP ... BLOCK` (at most 5 s); the timeout must stay above the longest block window, and `duplicate()` inherits it. |
| `config-sync` outbox relay client | 5 s (`ADMINS_CFG_RELAY_XADD_TIMEOUT_MS`) | |

Every worker contract test uses [`apps/workers/test/_shared/contract.ts`](../../../apps/workers/test/_shared/contract.ts): it clears the heartbeat key, waits for a new heartbeat, sends `SIGTERM` twice and requires exit code `0`.

## Implemented workers

Every directory under `apps/workers/src/` has a row here, each with a `worker-<name>` service in `infrastructure/docker/compose.yml`.

| Worker | Purpose |
|---|---|
| [rcon](./rcon/README.md) | Valve-RCON supervisor: roster and server-info polling, ShowServerInfo keepalive, publishes `rcon:status:{id}` |
| [log-ingest](./log-ingest/README.md) | Tails `docker logs -f squad-{uuid}` via bridge, parses Squad log lines, emits events to Redis Streams |
| [config-sync](./config-sync/README.md) | Consumes Admins.cfg sync events and writes managed role/group segments through the bridge |
| [event-partition](./event-partition/README.md) | Hourly partition rotation for the partitioned tables and retention of the journal tables ([windows](./event-partition/configuration.md#journal-table-retention-windows)) |
| [role-expirer](./role-expirer/README.md) | Clears expired player roles, revokes sessions, audits, enqueues Admins.cfg sync via the outbox |
| [steam-refresh](./steam-refresh/README.md) | Refreshes seven-day-stale Steam profile, ban, ownership and playtime snapshots in bounded batches |
| [leaderboard-aggregator](./leaderboard-aggregator/README.md) | Recomputes `player_stat_periods` every 15 min, materialises the running named season |
| [presence-daily](./presence-daily/README.md) | Hourly rebuild of `player_daily_presence`, `server_daily_stats`, `player_coplay` |
| [ban-sync](./ban-sync/README.md) | Downloads third-party ban lists and merges them into `external_bans` (never deleting); serves `bansync:manual` requests |
| [clan-priority-expirer](./clan-priority-expirer/README.md) | Records expired clan reserved-slot priority windows once and enqueues an Admins.cfg sync per active server |
| [metrics-sampler](./metrics-sampler/README.md) | Polls `bridge.host_metrics` every 15 s, writes a packed 8-int tuple to the `host:metrics` stream |
| [worker-diag-flush](./worker-diag-flush/README.md) | Reads the `diag:queue` stream via `XREADGROUP`, batches inserts into `diagnostic_events` (directory `apps/workers/src/diag-flush/`) |
| [discord](./discord/README.md) | Event relay to webhooks, panel-role sync to a guild, status-channel rename and read-only slash commands |
| [automation](./automation/README.md) | Trigger-rule engine: evaluates `automation_rules` against events and executes the matching action |
| [scheduler](./scheduler/README.md) | Scheduled restarts, season finalisation and stale ban-list fetch alerts, ticking every 30 s by default |
| [audit-archiver](./audit-archiver/README.md) | Deployed stub: heartbeat only, archiving of `audit_log` rows older than 90 days is not implemented |

Directories are `apps/workers/src/<name>/`, tests `apps/workers/test/<name>/`.

## Adding a worker

1. Create `apps/workers/src/<name>/index.ts` and `apps/workers/test/<name>/`, add any new dependency to `apps/workers/package.json`, and add a project named `<name>` (through `plainWorker` or `cloneDbWorker`) to `apps/workers/vitest.config.ts` (`test/worker-boundaries.test.ts` fails without one).
2. Build `src/<name>/index.ts` on `runWorker`. A worker that cannot use `runWorker` must call `startHeartbeat` from [`shared-config`](../shared-config/README.md) and register `createGracefulShutdownController()` before asynchronous startup, calling `markReady()` before it reports readiness.
3. Cover heartbeat and repeated `SIGTERM` through the shared contract test (`test/_shared/contract.ts`, spawning `dist/<name>/index.js`).
4. Define its `worker-<name>` service in `infrastructure/docker/compose.base.yml` and add an `extends` entry to `infrastructure/docker/compose.yml` (with the `<<: *workers-image` anchor, which names the one workers image and its build) and to `infrastructure/docker/compose.stand.yml` (with `image: ${WORKERS_IMAGE:?WORKERS_IMAGE_is_required}`); in `compose.base.yml` give it `WORKER: <name>` and the secret files its database and Redis URLs come from (copy a neighbouring worker's `environment`, `secrets` and `labels`); `scripts/infra.test.ts` fails when a deployment misses it, when the worker is on no network or the wrong one (`networks: [data]`, plus `egress` only if it calls the internet; [deployment.md](../../operations/deployment.md#networks)) and when a secret it mounts is not declared ([deployment.md](../../operations/deployment.md#compose-files)). Its tests run with the rest of `@squad/workers` in `pnpm test:cov` and `ci` ([ci.md](../../development/ci.md#jobs)). Every worker already runs as `1000:${PANEL_GID:-987}` (`x-worker`); one that needs the bridge socket adds the socket directory mount and relies on that primary group: the bridge's `SO_PEERCRED` check looks at the peer's primary GID, and `group_add` groups are not visible across the user-namespace boundary.
5. Document it in `docs/components/workers/<name>/README.md` (plus any further pages the worker needs), add a row to the table above and link it from [`docs/README.md`](../../README.md).
