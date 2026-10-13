# worker-metrics-sampler - Data model

No Postgres access.

| Redis key | Retention | Content |
|---|---|---|
| `host:metrics` | `MAXLEN ~ 5760` | Packed host samples; layout in [api.md](./api.md). Example: `[5000, 104857600, 0, 0, 0, 50, 0, 0]` is CPU 50%, RAM 100 MB, load 0.5. |
| `container:metrics:<serverId>` | `MAXLEN ~ 2880`, TTL renewed on each write | Per-container sample, see [flows.md](./flows.md). |
| `worker:heartbeat:metrics-sampler` | TTL 30 s | Liveness |

Pino uses `redisSinkStream({ redis, defaultSource: 'worker' })`, so log entries also flow to the `panel:logs` stream.
