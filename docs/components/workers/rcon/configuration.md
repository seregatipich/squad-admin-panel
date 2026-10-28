# worker-rcon — Configuration

| Name | Required | Default | Description |
|---|---:|---|---|
| `DATABASE_URL` | yes | — | PostgreSQL connection string |
| `REDIS_URL` | yes | — | ioredis connection string |
| `APP_ENCRYPTION_KEY` | yes | — | Base64-encoded 32-byte AES key for RCON password blobs |
| `LOG_LEVEL` | no | `info` | Pino log level |
| `BRIDGE_SOCKET` | no | — | Not used by this worker (no special compose `user:` needed) |
| `EXTERNAL_HOST_PRIVATE_ALLOWLIST` | no | blank | Private LAN ranges an external server may be dialled in: blank = all, `none` = none, else comma-separated addresses/CIDRs. Applied to the literal host and every resolved address; a malformed value exits at startup |
| `RCON_ROSTER_INTERVAL_MS` | no | `2000` | Roster refresh cadence. Positive integer; unset or blank keeps the default, any other value stops the worker at startup |
| `RCON_INFO_INTERVAL_MS` | no | `5000` | Server-info refresh cadence; same validation |
| `RCON_COMMAND_JOURNAL` | no | `on` | `off` (any case) is the kill switch of the command journal: no rows are recorded, the flusher does not run and the reconciliation with the game log is off |
| `RCON_RECONCILE_ALLOWED_SUMMARIES` | no | empty | Comma-separated regular expressions (case-insensitive) for the summaries of game-side admin commands that known non-panel clients send; those are not reported as `rcon.unjournaled_command`. An invalid expression stops the worker at startup |

## Hard-coded constants

| Constant | Value | Source |
|---|---|---|
| Reconcile interval | 15 s | `src/index.ts` |
| Full DB-backed poll | 30 s | `ServerPoller.schedulePoll` |
| Refresh-hint debounce / hinted roster follow-up | 100 ms / 1500 ms | `DEFAULT_HINT_DEBOUNCE_MS`, `DEFAULT_HINT_FOLLOW_UP_MS` |
| Keepalive (`ShowServerInfo`) | 90 s | `RconClient.keepalive` |
| Connect / auth / command timeout | 5 s / 5 s / 10 s | `RconClient` |
| Command queue result TTL | 120 s | `RconCommandQueue` |
| Pending reclaim idle / interval | 60 s / 30 s | `RconCommandQueue` |
| Reconnect backoff | 1 s initial, 60 s max; reset after a session of 60 s (`stableConnectionMs`) | `PerServerSupervisor` |
| Session outage cap | 120 s (`sessionOutageCapMs`): longest RCON outage after which open sessions are still resumed | `ServerPoller`, `SupervisorOptions` |
| Presence marker | `rcon:presence:observed:{id}`, TTL 24 h | `ServerPoller.writePresenceMarker` |
| Stale command age | 45 s: an older queued command is dropped, never executed late | `DEFAULT_MAX_COMMAND_AGE_MS` |
| `rcon:status` TTL | 300 s | `StatusPublisher.writeStatus` |
| Heartbeat interval / TTL | 5 s / 30 s | `startHeartbeat` |
| Heartbeat stale-after | 10 min 45 s (reconcile pass), 11 min 30 s (a connected server's polling loop) | `tickStaleAfterMs` in `src/index.ts` |
| Event stream MAXLEN | ~10 000 | `ServerEvents.emitEvent` |

Redis retry delay: `min(2000, 200 * 2^min(attempt, 6))` ms.
