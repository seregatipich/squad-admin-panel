# worker-diag-flush — API

No HTTP, RPC or CLI surface (launched by the standard worker `CMD`). The public surface is the functions below, exported for tests, plus the effects on Redis and Postgres.

## Exported functions (`apps/workers/diag-flush/src/index.ts`)

- `flushBatch({ sql, redis, group, stream, entries })`: takes `[streamId, flatFieldList]` tuples from `XREADGROUP`, inserts all valid rows in one INSERT, then `XACK`s and `XDEL`s every id (valid and malformed). `redis` needs `xack` and `xdel`. Row-level Postgres rejections are isolated; other errors reject before the `XACK` (see [flows.md](flows.md#failure-handling)).
- `parseEntry(fields)`: converts one flat field list to a typed row, or `null` for an entry Postgres would reject. Required: `id`, `ts`, `component`, `severity`, `kind`, `message`; `payload` defaults to `'{}'`.
- `reclaimPendingEntries({ ..., consumer, minIdleMs, batchSize })`: follows the `XAUTOCLAIM` cursor to the end, flushes the claimed entries, returns how many.
- `emitStarted(diag)` / `emitStopped(diag, sig)`: lifecycle diag emits.

## Diagnostic events emitted

Two lifecycle events to the stream it drains (per-iteration events would saturate it), `component: 'worker-diag-flush'`, severity `info`:

| Kind | Trigger | Payload |
|---|---|---|
| `diag_flush.started` | After `XGROUP CREATE` and the heartbeat start, before the loop | `pid` |
| `diag_flush.stopped` | In the shutdown handler | `sig` |

## Journald forwarder (`src/journald-bridge.ts`)

Spawns `journalctl -u <unit> -o json -f --since <since>` (`stdio: ['ignore', 'pipe', 'pipe']`) and `XADD`s every line whose wrapped `MESSAGE` JSON has `DIAG_EVENT: "1"` into `diag:queue`.

- `startJournaldForwarder({ redis, log, unitName?, since?, spawnFn? })` returns `{ stop(), drain(), isRunning() }`. `stop()` sends `SIGTERM` to the child. `drain()` resolves once the child exited and every in-flight handler settled (immediately if both are already true); shutdown calls `stop()` then `drain()` before closing the clients.
- `parseJournaldLine(line)` returns the diag fields or `null` for blank, non-JSON, no-`MESSAGE`, non-diag lines, or lines missing a required string (`component`, `kind`, `severity`, `message`). `ts` falls back to now; the payload is everything except `DIAG_EVENT`, `component`, `kind`, `severity`, `message`, `ts`.
- `handleJournaldLine(line, opts)` calls `redis.xadd('diag:queue', 'MAXLEN', '~', 100_000, '*', 'id', uuidv7(), 'ts', ..., 'component', ..., 'severity', ..., 'kind', ..., 'message', ..., 'payload', JSON)`, the same field shape `parseEntry` and `@squad/diag.emit` use. Returns `true` on XADD, `false` on skip, throws if `xadd` rejects (the caller logs a warning).

## Health

`worker:heartbeat:diag-flush` (JSON heartbeat payload, TTL 30 s), `status` `ok` or `degraded (journald forwarder down)`; aggregated at `GET /api/v1/health/workers`. Env: [configuration.md](./configuration.md).
