# worker-diag-flush — Configuration

| Name | Required | Default | Description |
|---|---:|---|---|
| `DATABASE_URL` | yes | — | Postgres connection string (`postgres(url, { max: 2 })`); fatal exit if missing |
| `REDIS_URL` | yes | — | ioredis connection string; fatal exit if missing, no loopback default. In compose `redis://:${REDIS_PASSWORD}@redis:6379` |
| `DIAG_FLUSH_BATCH_SIZE` | no | `100` | `COUNT` for `XREADGROUP`. Positive integer; anything else stops the worker at startup |
| `DIAG_JOURNALD_FORWARD` | no | `true` | `false` disables the journald forwarder (e.g. local dev without `panel-host-bridge`) |
| `DIAG_JOURNALD_UNIT` | no | `panel-host-bridge` | Systemd unit the forwarder tails |
| `DIAG_JOURNALD_SINCE` | no | `30s ago` | `--since` window of the initial `journalctl -f`; larger replays more history on restart |
| `LOG_LEVEL` | no | `info` | Pino log level |
| `HOSTNAME` | no | unset | Included in the heartbeat payload; Docker sets it |

## Hard-coded constants

| Constant | Value |
|---|---|
| Consumer group / consumer | `diag-flush` / `diag-flush-${process.pid}` |
| `XREADGROUP BLOCK` | 1000 ms |
| Reclaim | every 30 s, entries idle over 60 s |
| Stream key / producer `MAXLEN` | `diag:queue` (`DIAG_STREAM_KEY`) / 100000 (`DIAG_STREAM_MAXLEN`, set by producers) |
| Postgres pool | `max: 2`, `WORKER_SESSION_TIMEOUTS` values inlined (the worker does not depend on `@squad/db`) |
| Heartbeat | 5 s interval, 30 s TTL |

## Compose

The service `worker-diag-flush` (see `infrastructure/docker/compose.yml`) needs neither the bridge socket nor `network_mode: host`. For the journald forwarder it runs as `user: '1000:1000'` with `group_add: ['${JOURNAL_GID:-999}']` and mounts `/var/log/journal` and `/etc/machine-id` read-only.

- The journal files are `0640 root:systemd-journal`; `JOURNAL_GID` is the host's `systemd-journal` GID, written to `.env` by `infrastructure/operations/install-host-bridge.sh` and `infrastructure/operations/bootstrap.sh` and to `.env.stand` by `infrastructure/operations/deploy-stand.sh`. A wrong GID does not make `journalctl` fail, it silently reads nothing: check `docker compose exec worker-diag-flush journalctl -u panel-host-bridge -n 1` after changing it.
- A host with only the volatile journal (`/run/log/journal`) must also bind that path, or set `Storage=persistent` in `/etc/systemd/journald.conf` and restart `systemd-journald`.
- `infrastructure/docker/worker.Dockerfile` installs `systemd` (the `journalctl` binary) only when `WORKER=diag-flush`.

## Tuning

- Throughput: raise `DIAG_FLUSH_BATCH_SIZE` (500 to 1000); each batch is one INSERT round-trip.
- Replicas: consumers in the group see disjoint entries and the pid suffix keeps names unique; a dead replica's pending entries are taken over by the reclaim sweep.
- `BLOCK_MS` is not env-configurable.

Local run: `DATABASE_URL=... REDIS_URL=... WORKER=diag-flush pnpm --filter @squad/workers dev`.
