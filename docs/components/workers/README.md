# Workers

All workers live in one workspace package, `@squad/workers` ([`apps/workers/`](../../../apps/workers/)), and ship as one `workers` image. Each is a standalone Node 26 process that:

- reports liveness via `worker:heartbeat:{name}` (TTL 30 s) using [`packages/shared-config/src/heartbeat.ts`](../../../packages/shared-config/src/heartbeat.ts),
- shuts down gracefully on `SIGINT`/`SIGTERM`, including a signal received during the first call to the database, Redis or the bridge.

Heartbeat keys are aggregated by the API at `/api/v1/health/workers`.

## Package layout

| Path | Holds |
|---|---|
| `src/<worker>/` | One worker's code; the entry point is `src/<worker>/index.ts` |
| `test/<worker>/` | That worker's tests |
| `test/_shared/` | The shared heartbeat/`SIGTERM` contract (`contract.ts`), the Vitest setup files and the database-isolation regression test |
| `dist/<worker>/index.js` | Build output (`tsconfig.build.json`, `src` only); the workers image runs it from `/app/apps/workers` with `WORKER=<worker>` |

One `package.json`, one `tsconfig.json` (type-checks `src` and `test` without emitting) and one
[`vitest.config.ts`](../../../apps/workers/vitest.config.ts). The Vitest config declares a project per
worker, named after its directory, with that worker's setup (global setup and per-slot database
clone, Redis database per slot, timeouts, `fileParallelism`); coverage thresholds are keyed by
`src/<worker>/**`. Run one worker's suite with
`pnpm --filter @squad/workers exec vitest run --project <worker>`. Coverage is global, so combine
`--coverage` with the whole suite: a single project leaves the other thresholded workers at 0 %.

Workers do not depend on each other: a file under `src/<a>/` never imports from `src/<b>/`.
[`test/worker-boundaries.test.ts`](../../../apps/workers/test/worker-boundaries.test.ts) enforces it and
also requires every worker to have an entry point, a test directory and a Vitest project. Code two
workers need goes into a workspace package such as [`@squad/worker-kit`](#worker-kit).

## Startup and shutdown contract

Workers with asynchronous startup must create
`createGracefulShutdownController()` before the first `await`. After the
initial pass has completed, call `markReady()` before scheduling intervals or
entering the main loop. The controller buffers a signal received during
startup and runs cleanup once; a repeated signal joins the same cleanup.

Workers built on [`@squad/worker-kit`](#worker-kit) get this from `runWorker`.

## Worker kit

[`packages/worker-kit`](../../../packages/worker-kit/) (`@squad/worker-kit`) holds the lifecycle the
periodic workers share. A worker's `src/index.ts` creates its logger with
`createWorkerLog(name)` (kept at module level for the worker's exported
functions) and ends with one `runWorker({ name, log, entrypoint: import.meta.url, ... })` call:

- `postgres` / `redis` declare what the worker opens. A missing `DATABASE_URL` or `REDIS_URL` is
  logged as `fatal` and exits with code `1`; `optional: true` lets the worker run without it
  (without Redis there is no heartbeat and the diag emitter is a no-op). `postgres.drizzle`
  also builds the Drizzle client as `ctx.db`; `postgres.options` overrides the default
  `{ max: 4, prepare: false }`. Every pool gets session timeouts as startup parameters:
  `WORKER_SESSION_TIMEOUTS` (10 min statement, 60 s lock wait, 10 min idle in a transaction) unless
  `postgres.timeouts` names another profile — long jobs pass `LONG_JOB_SESSION_TIMEOUTS` (no statement
  or lock timeout); a `connection` entry in `postgres.options` wins over both. See
  [db configuration](../db/configuration.md#session-timeouts).
- The heartbeat `worker:heartbeat:<name>` is published with `heartbeatStatus` (default `running`),
  and `<name_with_underscores>.started` / `.stopped` diag events are emitted unless
  `lifecycleDiag: false`.
- `setup(ctx)` runs synchronously and returns `ticks`: each has an `intervalMs`, a `run`, a
  `failureMessage`, an `overlap` policy (`'skip'`, `{ warn }`, or `'allow'`) and a `firstRunFailure`
  policy (`'fatal'`, the default, or `'log'`). It may also return `startedPayload` and a
  `beforeFirstTick` hook for one-shot startup work.
- Each pass has a timeout (`timeoutMs`, default 10 min). On expiry the runner logs the pass
  `failureMessage` (`tick timed out after N ms`), emits `<name_with_underscores>.tick_timeout`
  (payload `timeoutMs`, cumulative `overruns`, `intervalMs`) and aborts the `AbortSignal` passed to
  `run(signal)`. The process is never killed. A pass that ignores the signal keeps running and keeps
  the overlap guard held, so a hung pass is never started twice; its late rejection is logged at
  `warn`. A pass that honours the signal should pass it to its fetch/query calls.
- The heartbeat reflects tick progress. After the intervals are armed, the beat is skipped while any
  tick job has not completed (a late completion counts) within `staleAfterMs` (default
  `intervalMs × staleAfterIntervals + timeoutMs`; `staleAfterIntervals` defaults to 3 and is a
  `WorkerSpec` option). The key format `worker:heartbeat:<name>` and the 30 s TTL are unchanged:
  the API sees `ts` age past `2 × interval` (behind), then a missing key (lost, `worker.heartbeat_lost`).
  Startup passes and `beforeFirstTick` are not subject to the stale check.
- On `SIGINT`/`SIGTERM` the kit clears the intervals, waits for in-flight passes (at most
  `shutdownTickWaitMs`, default 20 s; after that it logs `shutdown gave up waiting for in-flight
  passes`, aborts their signals and carries on), emits `stopped`, stops the heartbeat, closes
  Postgres and quits Redis. Keep `shutdownTickWaitMs` below the container's `stop_grace_period`
  (30 s for every worker in `docker/compose.yml` and `docker/compose.stand.yml`, 130 s for the
  scheduler, whose own loop waits up to 120 s for a running tick; Docker's default of 10 s
  would SIGKILL mid side effect). `scripts/infra-contracts/compose-stop-grace.test.ts` enforces it.
  Importing a worker's entry file from a test does not start it.

`positiveIntEnv(name, fallback)`, `integerEnv(name, fallback, { min, max })` (both fail fast on a
malformed value), `requiredEnv(name, log?)` (exits 1 when unset), `createWorkerRedis(url, { commandTimeout, log? })`
(the shared ioredis options; its reconnect delay is exponential from 400 ms to 2 s with half of each
step randomised so workers do not reconnect in lockstep) are exported for workers that run their own loops, and so is `BoundedChain(maxDepth, onDrop)`: a
serialized promise chain that drops (and reports) new work past `maxDepth` instead of growing
without bound (worker-rcon's per-server chat queue). `publishEnvelope(redis, envelope)` appends a domain event to `events:server:<id>` (or `events:global`) capped at `EVENT_STREAM_MAXLEN`; `publishEnvelopeOnce(redis, envelope, dedupGroup)` adds the producer-side `dedup:<group>:<event_id>` key, written only after the XADD so a failed publish can be retried.
Workers with a different lifecycle (a supervisor, a stream consumer, several loops with an ordered
teardown) keep their own `main()`.

### Redis command timeouts

A Redis blip must fail a command, not hang a tick, so worker Redis clients set ioredis
`commandTimeout` (with `maxRetriesPerRequest: null`, commands still wait out a reconnect up to that
timeout):

| Client | `commandTimeout` | Reason |
| --- | --- | --- |
| `runWorker` default client, `metrics-sampler`, `scheduler`, `config-sync` main | 5 s | No blocking reads; same as the API. `config-sync` reads its streams with `XREADGROUP ... BLOCK 5000` on a `duplicate()` (`duplicateForBlockingRead`) whose timeout is the block window plus 10 s: ioredis applies `commandTimeout` client-side, so the same read on the 5 s client timed out on every idle pass. |
| `automation`, `diag-flush`, `rcon`, `log-ingest`, `ban-sync`, `discord` main client and the connections they `duplicate()` | 15 s | These issue `XREADGROUP ... BLOCK` (at most 5 s). The timeout must stay above the longest block window, and `duplicate()` inherits it; raise it first if a block window grows. |
| `config-sync` outbox relay client | 5 s (`ADMINS_CFG_RELAY_XADD_TIMEOUT_MS`) | Already set before this change. |

Every worker contract test uses
[`apps/workers/test/_shared/contract.ts`](../../../apps/workers/test/_shared/contract.ts).
The shared test clears the heartbeat key, waits for a newly published
heartbeat, sends `SIGTERM` twice and requires a clean exit with code `0`.


Workers that read the domain event streams as a consumer group (worker-discord, worker-automation)
share `parseStreamEnvelope`, `ensureConsumerGroup`, `discoverEventStreams` and `LIVE_SERVER_STREAM`
from the same package (`src/event-streams.ts`); the sidecar's `:shadow` stream is excluded in
exactly one place. Their reclaim sweep (worker-log-ingest, worker-automation and both worker-discord
loops) is `reclaimPendingEntries` from `src/stream-reclaim.ts`: it follows the `XAUTOCLAIM` cursor to
the end and moves an entry whose handler keeps failing to the capped `events:dlq` stream after 10
deliveries (see [data flow](../../architecture/data-flow.md#reclaim-and-retries)).

## Implemented workers

Every directory under `apps/workers/src/` has a row here, 19 in total, each with a `worker-<name>` service in `docker/compose.yml`.

| Worker | Purpose | Directory |
|---|---|---|
| [rcon](./rcon/README.md) | Valve-RCON supervisor — roster and server-info polling, ShowServerInfo keepalive, publishes `rcon:status:{id}` | [`apps/workers/src/rcon/`](../../../apps/workers/src/rcon/) |
| [log-ingest](./log-ingest/README.md) | Tails `docker logs -f squad-{uuid}` via bridge, parses Squad log lines, emits events to Redis Streams | [`apps/workers/src/log-ingest/`](../../../apps/workers/src/log-ingest/) |
| [config-sync](./config-sync/README.md) | Consumes Admins.cfg sync events and writes managed role/group segments through the bridge | [`apps/workers/src/config-sync/`](../../../apps/workers/src/config-sync/) |
| [event-partition](./event-partition/README.md) | Hourly partition rotation for the partitioned tables (`events`, `diagnostic_events`, `player_sessions`, `chat_messages`, `bonus_transactions`, `combat_events`) and retention of the journal tables (see [retention windows](./event-partition/configuration.md#journal-table-retention-windows)) | [`apps/workers/src/event-partition/`](../../../apps/workers/src/event-partition/) |
| [role-expirer](./role-expirer/README.md) | Clears expired player roles, revokes sessions, audits the change, and enqueues Admins.cfg sync through the outbox; also VIP expiry reminders and subscription renewals | [`apps/workers/src/role-expirer/`](../../../apps/workers/src/role-expirer/) |
| [seed-reward](./seed-reward/README.md) | Reconciles rolling 30-day seed totals with the configured reward role | [`apps/workers/src/seed-reward/`](../../../apps/workers/src/seed-reward/) |
| [steam-refresh](./steam-refresh/README.md) | Refreshes seven-day-stale Steam profile, ban, ownership, and Squad playtime snapshots in bounded batches | [`apps/workers/src/steam-refresh/`](../../../apps/workers/src/steam-refresh/) |
| [leaderboard-aggregator](./leaderboard-aggregator/README.md) | Recomputes `player_stat_periods` leaderboard aggregates every 15 min (all-time rows at most hourly); also rebuilds the rolling 30-day bonus accrual window `player_bonus_accruals` (ECON-5) and materialises the running named season over its explicit window (LEAD-7) | [`apps/workers/src/leaderboard-aggregator/`](../../../apps/workers/src/leaderboard-aggregator/) |
| [presence-daily](./presence-daily/README.md) | Hourly rebuild of `player_daily_presence`, `server_daily_stats` and `player_coplay` for yesterday and today, plus daily economy bonus accrual; optional one-shot full co-play rebuild | [`apps/workers/src/presence-daily/`](../../../apps/workers/src/presence-daily/) |
| [ban-sync](./ban-sync/README.md) | Downloads enabled third-party ban lists, parses them and merges them into `external_bans` (never deleting rows); also serves manual sync requests from the `bansync:manual` stream | [`apps/workers/src/ban-sync/`](../../../apps/workers/src/ban-sync/) |
| [clan-guard](./clan-guard/README.md) | Warns and then kicks online players whose name carries a protected clan tag they do not own, via RCON commands queued for worker-rcon | [`apps/workers/src/clan-guard/`](../../../apps/workers/src/clan-guard/) |
| [clan-priority-expirer](./clan-priority-expirer/README.md) | Records expired clan reserved-slot priority windows once and enqueues an Admins.cfg sync per active server | [`apps/workers/src/clan-priority-expirer/`](../../../apps/workers/src/clan-priority-expirer/) |
| [metrics-sampler](./metrics-sampler/README.md) | Polls `bridge.host_metrics` every 15 s, writes packed 8-int tuple to `host:metrics` Redis Stream | [`apps/workers/src/metrics-sampler/`](../../../apps/workers/src/metrics-sampler/) |
| [worker-diag-flush](./worker-diag-flush/README.md) | Reads `diag:queue` Redis Stream via `XREADGROUP`, batches inserts into `diagnostic_events` Postgres table | [`apps/workers/src/diag-flush/`](../../../apps/workers/src/diag-flush/) |
| [media-publisher](./media-publisher/README.md) | Publishes stored media to YouTube/Telegram from the `media_publications` queue, with backoff and YouTube daily-quota deferral | [`apps/workers/src/media-publisher/`](../../../apps/workers/src/media-publisher/) |
| [discord](./discord/README.md) | Three loops: relays Squad server events to Discord webhooks (DISCORD-2), syncs panel roles to a Discord guild (DISCORD-5), and renames a live status channel plus registers read-only slash commands (DISCORD-6) | [`apps/workers/src/discord/`](../../../apps/workers/src/discord/) |
| [automation](./automation/README.md) | AUTO-1 trigger-rule engine: evaluates `automation_rules` against events and executes the matching action | [`apps/workers/src/automation/`](../../../apps/workers/src/automation/) |
| [scheduler](./scheduler/README.md) | Rotation calendar (ROT-4), scheduled tasks (AUTO-2), map auto-selection (GAME-1) and season finalisation (LEAD-7), ticking every 30 s by default | [`apps/workers/src/scheduler/`](../../../apps/workers/src/scheduler/) |

## Stubs and placeholders

| Worker | Status | Directory |
|---|---|---|
| [audit-archiver](./audit-archiver/README.md) | Deployed, but a stub: it publishes a heartbeat whose status says archiving is not implemented (cold-archiving `audit_log` rows older than 90 days is planned) | [`apps/workers/src/audit-archiver/`](../../../apps/workers/src/audit-archiver/) |

## Adding a worker

1. Create `apps/workers/src/<name>/index.ts` and `apps/workers/test/<name>/`.
2. Build `src/<name>/index.ts` on [`@squad/worker-kit`](#worker-kit): `createWorkerLog` and `runWorker`. A worker that cannot use `runWorker` must call `startHeartbeat` from [`shared-config`](../shared-config/README.md) and register `createGracefulShutdownController()` before asynchronous startup, calling `markReady()` before it reports readiness.
3. Add any new dependency to `apps/workers/package.json`, and a project named `<name>` to `apps/workers/vitest.config.ts` (`test/worker-boundaries.test.ts` fails without one).
4. Cover heartbeat and repeated `SIGTERM` through the shared worker contract test (`test/_shared/contract.ts`, spawning `dist/<name>/index.js`).
5. Add it to both `docker/compose.yml` and `docker/compose.stand.yml` with `WORKER: <name>` (`scripts/infra-contracts/compose-stand-parity.test.ts` fails when the two disagree). Its tests run with the rest of `@squad/workers` in `pnpm test:cov`, and so `ci` ([ci.md](../../development/ci.md#jobs)). If the worker needs the bridge socket, set `user: "0:${PANEL_GID:-987}"` (primary GID `panel`) — the bridge's `SO_PEERCRED` check looks at the peer's primary GID; supplementary groups added via `group_add` are not visible to the bridge across the user-namespace boundary.
6. Create a `docs/components/workers/<name>/` directory with the standard 7-file set (`README.md`, `api.md`, `configuration.md`, `data-model.md`, `flows.md`, `testing.md`, `troubleshooting.md`), add a row to the table above and link it from [`docs/README.md`](../../README.md).
