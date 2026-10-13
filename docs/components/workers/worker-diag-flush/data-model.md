# worker-diag-flush — Data model

The worker owns no schema: it consumes one Redis Stream and writes one Postgres table.

## Redis Stream `diag:queue`

Owner: [`@squad/diag`](../../diag/README.md) (producers `XADD` with `MAXLEN ~ 100000`, about 30 MiB at ~300 bytes/entry). Entry fields, as a flat `[k, v, ...]` list:

| Field | Required | Notes |
|---|---:|---|
| `id` | yes | UUIDv7; primary-key half |
| `ts` | yes | ISO 8601; primary-key half; normalised to UTC on parse |
| `component`, `kind`, `message` | yes | Free text; `kind` is a dotted event type |
| `severity` | yes | `debug`, `info`, `warn`, `error`, `fatal` (CHECK at INSERT) |
| `server_id`, `actor_player_id` | no | UUIDs |
| `request_id` | no | Tracing id |
| `payload` | no | JSON string, defaults to `'{}'` |

## Consumer group

`diag-flush`, created with `XGROUP CREATE diag:queue diag-flush $ MKSTREAM`: the group reads only entries added after its first creation, and `BUSYGROUP` on later starts is swallowed. Consumer name `diag-flush-${pid}` changes on restart, which is why pending entries are taken over by `XAUTOCLAIM`.

## Postgres `diagnostic_events`

Schema: [`packages/db/src/schema/diagnostic-events.ts`](../../../../packages/db/src/schema/diagnostic-events.ts), partitioned (rotation by `worker-event-partition`). Primary key `(id, ts)`, which provides idempotency through `ON CONFLICT (id, ts) DO NOTHING`; `server_id` references `servers` with `ON DELETE SET NULL`; `payload` is `jsonb` default `{}`.

`flushBatch` builds one parameterised multi-row INSERT with 10 args per row and explicit casts (`::timestamptz`, `::uuid` for `server_id` and `actor_player_id`, `::jsonb`), because `sql.unsafe` does not infer types.

A re-delivered batch (worker died after the INSERT, before `XACK`) hits the primary key and is dropped silently, so no duplicates land.

## Heartbeat

`worker:heartbeat:diag-flush`, TTL 30 s, via `@squad/shared-config`.
