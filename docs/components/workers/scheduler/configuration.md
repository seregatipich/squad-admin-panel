# worker-scheduler - Configuration

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `DATABASE_URL` | yes | - | Postgres connection for schedules and audit rows | yes |
| `REDIS_URL` | yes | - | Heartbeats and worker-rcon command streams | yes |
| `LOG_LEVEL` | no | `info` | Pino log level | no |
| `SCHEDULER_INTERVAL_MS` | no | `30000` | Pause between the end of one tick and the start of the next (ticks never overlap); a non-numeric, non-positive or above 2147483647 value falls back to the default | no |
| `SCHEDULER_RUN_RETENTION_DAYS` | no | `30` | Age after which the scheduler's hourly sweep deletes `scheduled_task_runs` rows. Integer 1-36500; unset or blank uses the default, anything else stops the worker at startup. `worker-event-partition` also prunes this table (`SCHEDULED_TASK_RUNS_RETENTION_DAYS`, 90); the shorter window wins | no |
| `PANEL_BRIDGE_SOCKET` | no | `/run/panel-host-bridge/bridge.sock` | Host bridge socket used to read/write server config files | no |
| `ROTATION_PROFILE_APPLY_HOUR` | no | `4` | Server-local hour at which the selected weekly profile may first be applied. Integer 0-23; unset or blank uses the default, anything else stops the worker at startup | no |
