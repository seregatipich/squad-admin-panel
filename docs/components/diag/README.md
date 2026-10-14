# `diag` — panel-internal diagnostic event emitter

`@squad/diag` ([`packages/diag`](../../../packages/diag/src/index.ts)) is the producer half of the panel's diagnostic trail: any Node component (api, workers) calls `diag.emit()` to push a structured event into the Redis Stream `diag:queue`. [`worker-diag-flush`](../workers/worker-diag-flush/README.md) batches the stream into the partitioned Postgres table `diagnostic_events` (owned by [`db`](../db/README.md)). `pino` logs are not queryable and `audit_log` is for human-actor mutations (and its hash chain is too costly for high-volume events), so internal state changes (lifecycle steps, reconciler decisions, RCON state, ping failures) go here.

## API

```ts
const diag = createDiag({ redis, log }); // redis: Pick<Redis,'xadd'>, log: Pick<Logger,'warn'|'debug'>; no side effects
await diag.emit({
  component: 'reconciler',        // producer name
  kind: 'container.unexpected_exit', // dotted event kind
  severity: 'error',              // 'info' | 'warn' | 'error' | 'fatal'
  serverId, actorPlayerId, requestId, // optional
  message: 'container exited without preceding stop request',
  payload: { exit_code: 137 },    // optional, default {}
});
```

Types and constants are in [`types.ts`](../../../packages/diag/src/types.ts); `DIAG_STREAM_KEY` and `DIAG_STREAM_MAXLEN` are also re-exported from `@squad/shared-config` (`packages/shared-config/src/diag.ts`) so consumers need no runtime dependency on `@squad/diag`. The API app wires it in `apps/api/src/lib/diag.ts`.

## Contract

- **Best effort, never rejects.** If `xadd` rejects, `emit()` logs `log.warn({ diag_event, err }, 'diag emit failed; using pino fallback')` with the full event and resolves. Callers must not wrap it in try/catch nor couple the request path to Redis liveness. There is no retry, buffering, batching, runtime validation, dedupe or rate limit on the producer side; one `emit` is one `XADD`. A synchronously throwing `xadd` is not caught.
- On success it logs `diag emitted` at debug.
- Never put secrets or PII (RCON passwords, cookies, tokens) in `payload`; the caller controls it.
- No env vars, feature flags or kill switch: the Redis client and logger are injected, so connection settings (typically `REDIS_URL`) live with the consumer.

## Stream `diag:queue`

- `XADD diag:queue MAXLEN ~ 100000 * ...` on every call (`DIAG_STREAM_MAXLEN`; approximate trim, a safety net bounding Redis memory if the flush worker stalls). The consumer group is `diag-flush`.
- Entry fields in order: `id` (UUIDv7 generated client-side; the Postgres row reuses it, so replays are idempotent), `ts` (ISO 8601 UTC at emit time; picks the daily partition), `component`, `severity`, `kind`, optional `server_id` / `actor_player_id` / `request_id` (omitted entirely when undefined, never empty strings; absence becomes SQL `NULL`), `message`, `payload` (`JSON.stringify(payload ?? {})`).
- The producer uses camelCase (`serverId`, `actorPlayerId`, `requestId`); stream and table use snake_case; `emit()` translates.
- Unlike `audit_log`, `diagnostic_events` allows UPDATE/DELETE: the wipe path truncates it and `worker-event-partition` drops old daily partitions. Schema: [`db`](../db/data-model.md).

## Troubleshooting

- **Events missing in `diagnostic_events`**: check `worker-diag-flush` first (`docker compose ps worker-diag-flush`, `redis-cli XLEN diag:queue` climbing toward 100000 means nothing consumes it). Then grep for the fallback: `docker compose logs api worker-rcon worker-log-ingest --since 1h | grep 'diag emit failed'` (Redis was unreachable; the warn line carries the full event). Otherwise the component may simply not call `emit` there.
- **Empty `server_id` / `actor_player_id` / `request_id` in the stream**: the call site passes `''` instead of `undefined`.
- **Queue inspection**: `redis-cli XLEN diag:queue`, `XREVRANGE diag:queue + - COUNT 10`, `XINFO STREAM diag:queue`, `XPENDING diag:queue diag-flush`. `XTRIM diag:queue MAXLEN 0` is destructive (wipe only).

## Testing

`packages/diag/test/emit.test.ts` uses `vi.fn()` stubs for `xadd` and the logger (no Redis): it asserts the stream key, `MAXLEN`, field serialization (payload as JSON) and that a rejecting `xadd` results in `log.warn` without throwing. Real-Redis and flush coverage live in `apps/workers/test/diag-flush/`. Run: `pnpm --filter @squad/diag test`. See [testing](../../development/testing.md).
