# worker-presence-daily - API surface

No HTTP surface, no bridge RPC. Exports of [`src/index.ts`](../../../../apps/workers/presence-daily/src/index.ts) (the worker only starts when the module is the entry script): `PresenceTickDeps` (`{ sql, diag, now? }`), `runPresenceDailyTick`, `runEconomyAccrual` (each day in its own `try`), `runCoplayFullRebuild` (failures reported, never thrown).

## Redis

- `worker:heartbeat:presence-daily` - every 5 s, TTL 30 s, status `idle`.
- `diag:queue` - diagnostic events. The worker reads no keys and joins no consumer groups.

## Diagnostic events

Component `worker-presence-daily`. Window fields `fromDay`/`toDay` are UTC `YYYY-MM-DD`.

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `presence_daily.started` / `.stopped` | `info` | Startup (from `runWorker`) / SIGTERM, SIGINT | `pid` / `sig` |
| `presence_daily.run_ok` / `.run_failed` | `info` / `error` | `recomputeDailyPresence` result | `fromDay`, `toDay`, `rows` (ok); `fromDay`, `toDay` (failed) |
| `server_daily_stats.run_ok` / `.run_failed` | `info` / `error` | `recomputeServerDailyStats` result | same |
| `coplay.run_ok` / `.run_failed` | `info` / `error` | `recomputeCoplayWindow` result | same |
| `economy_accrual.run_ok` | `info` | Every day accrued without error | `fromDay`, `toDay`, `economyEnabled`, `players`, `transactions`, `balanceDelta`, `shortfallForgiven` |
| `economy_accrual.run_failed` | `error` | `accrueDailyBonuses` threw; one event per failed day | `fromDay`, `toDay`, `day` |
| `coplay.full_rebuild_ok` / `.full_rebuild_failed` | `info` / `error` | `COPLAY_FULL_REBUILD=1` rebuild | `rows` / none |

Each step catches its own error, so one failing step does not stop the next. The accrual sums are totals across the window; `economyEnabled` is true when any day saw the economy enabled; `economy_accrual.run_ok` is skipped when any day failed.

Logs are Pino JSON tagged `service: "worker-presence-daily"` (`presence daily recompute ok|failed`, `server daily stats rollup ok|failed`, `coplay recompute ok|failed`, `economy accrual ok|failed`, `coplay full rebuild ok|failed`, `presence tick failed`).
