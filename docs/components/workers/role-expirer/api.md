# API

No HTTP API and no port; the worker is driven by one timer. Grants are written by the API (`players.role_expires_at` by the role routes).

## Code

Tick entry point: `runRoleExpiryTick` in [`src/tick.ts`](../../../../apps/workers/src/role-expirer/tick.ts) (returns `{ expired, enqueued }`, batch default 500). It has `createRoleExpiryDeps(db, redis, { batchSize? })`. [`src/system-events.ts`](../../../../apps/workers/src/role-expirer/system-events.ts) holds the live-bus channel name; audit rows go through `appendAuditEntry` from `@squad/db`.

## Redis

| Surface | Direction | Details |
|---|---|---|
| `worker:heartbeat:role-expirer` | write | Every 5 s, TTL 30 s, status `running`. |
| `diag:queue` | write | Diagnostic events below. |
| `session:<sessionId>` | `DEL` | Per revoked session, after the DB delete commits. |
| `live-bus` channel | publish | `session.revoked` frames. |

`session.revoked`: `{ type: 'session.revoked', ts, data: { player_id, session_id } }`. No domain event goes on a Redis stream: Admins.cfg work is an `admins_cfg_sync_outbox` row that `worker-config-sync` relays to `events:admins-cfg-sync:<serverId>`.

### Admins.cfg sync outbox payload

```json
{ "reason": "player.role.expire", "actor_player_id": null,
  "enqueued_at": "<ISO 8601>", "request_id": "role-expirer:<ISO 8601>" }
```

## Diagnostic events

Component `worker-role-expirer`.

| Kind | Severity | Emitted when |
|---|---|---|
| `role_expirer.started` / `.stopped` | `info` | Startup `{ pid }` / SIGINT, SIGTERM `{ sig }`. |
| `role_expirer.run_ok` | `info` | An expiry pass cleared at least one assignment (idle passes emit nothing). `{ expired, enqueued }`. |
| `role_expirer.run_failed` | `error` | The expiry pass threw; rethrown to the runner. |
| `role_expirer.session_notify_failed` | `warn` | Redis fan-out for one player failed after the commit. |
