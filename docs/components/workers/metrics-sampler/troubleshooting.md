# worker-metrics-sampler - Troubleshooting

## History endpoint returns an empty array

```bash
redis-cli XLEN host:metrics
redis-cli GET worker:heartbeat:metrics-sampler
docker compose logs worker-metrics-sampler --since 5m | grep -E 'failed|warn|error'
```

Heartbeat absent: the worker is not running. `metrics sample failed: ...` on every tick: see below.

## `metrics sample failed` repeating

`bridge.hostMetrics()` fails: the bridge is down or the worker is not in the `panel` primary group.

1. `sudo systemctl status panel-host-bridge`.
2. `docker inspect worker-metrics-sampler | grep User` must be `0:<panel_gid>`.
3. `PANEL_GID` in `.env` must match `getent group panel | cut -d: -f3`.

`group_add: panel` does not fix this: `SO_PEERCRED` only sees the primary GID across the user-namespace boundary.

## `XLEN host:metrics` above 5760

`MAXLEN ~` is approximate; Redis trims lazily. Self-correcting.
