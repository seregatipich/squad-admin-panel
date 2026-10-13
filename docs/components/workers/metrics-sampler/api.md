# worker-metrics-sampler - API surface

No HTTP surface. It calls the bridge RPC `host_metrics` every 15 s (see [bridge API](../../bridge/api.md)).

## Redis stream `host:metrics`

`MAXLEN ~ 5760` (24 h at 15 s). One field `v`: JSON array of 8 integers, decoded by `unpackHostMetrics` in `packages/shared-config/src/metrics-pack.ts`:

```
[cpu_x100, ram_used_bytes, disk_used_bytes, net_rx_bps, net_tx_bps, la1_x100, la5_x100, la15_x100]
```

`_x100` values are `round(value * 100)`; the rest are rounded integers (bytes, bytes/s). The entry id's millisecond prefix is the sample timestamp; there is no `ts` field.

## Other Redis keys

- `worker:heartbeat:metrics-sampler` - every 5 s, TTL 30 s.
- `container:metrics:<serverId>` - see [flows.md](./flows.md).
- `diag:queue` - diagnostic events below.

## Diagnostic events

Component `worker-metrics-sampler`. No per-cycle events (the 15 s cadence would be noise).

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `metrics_sampler.started` | `info` | After `startHeartbeat`, before the sampler starts | `pid` |
| `metrics_sampler.stopped` | `info` | SIGTERM/SIGINT handler | `sig` |
| `redis.memory.high` | `warn` | Redis `used_memory` reaches 80% of `maxmemory` | `used_bytes`, `max_bytes`, `ratio` |

`redis.memory.high` fires on crossing, repeats at most hourly while above, and re-arms once usage drops under 80%. A Redis without `maxmemory` is never reported. The stack runs `noeviction`, so a full Redis makes every `XADD` fail.
