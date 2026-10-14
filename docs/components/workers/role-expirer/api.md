# API

No HTTP API and no port; the worker is driven by three timers. Grants, subscriptions, reminder windows and alerts are written by the API (`players.role_expires_at` by the role routes, `vip_subscriptions` by `apps/api/src/routes/vip-subscriptions.ts`, reminder settings by `PUT /api/v1/settings/economy`).

## Code

Tick entry points: `runRoleExpiryTick` in [`src/tick.ts`](../../../../apps/workers/src/role-expirer/tick.ts) (returns `{ expired, enqueued }`, batch default 500), `runRoleExpiryReminderTick` in [`src/reminders.ts`](../../../../apps/workers/src/role-expirer/reminders.ts) (`{ notified }`, batch 1000) and `runSubscriptionRenewalTick` in [`src/renewal.ts`](../../../../apps/workers/src/role-expirer/renewal.ts) (`{ renewed, expired, enqueued }`, batch 500). Each has a `create...Deps(db, redis, { batchSize? })`. [`src/system-events.ts`](../../../../apps/workers/src/role-expirer/system-events.ts) holds the audit entry shape and `publishAlertFrame`; audit rows go through `appendAuditEntry` from `@squad/db`.

## Redis

| Surface | Direction | Details |
|---|---|---|
| `worker:heartbeat:role-expirer` | write | Every 5 s, TTL 30 s, status `running`. |
| `diag:queue` | write | Diagnostic events below. |
| `session:<sessionId>` | `DEL` | Per revoked session, after the DB delete commits. |
| `live-bus` channel | publish | `session.revoked` and `alert.triggered` frames. |

`session.revoked`: `{ type: 'session.revoked', ts, data: { player_id, session_id } }`. `alert.triggered`: `{ type: 'alert.triggered', ts, data: <payload> }`, fanned out by the API only to sockets holding `can_assign_roles`. No domain event goes on a Redis stream: Admins.cfg work is an `admins_cfg_sync_outbox` row that `worker-config-sync` relays to `events:admins-cfg-sync:<serverId>`.

### Alert payloads

`role_expiring` (reminder tick):

```json
{ "event_kind": "role_expiring", "player_id": "<uuid>", "player_name": "<canonical name>",
  "role_id": "<uuid>", "role_name": "<role name>", "expires_at": "<ISO 8601>", "window_days": 3 }
```

`subscription_expired` (renewal tick):

```json
{ "event_kind": "subscription_expired", "player_id": "<uuid>", "player_name": "<canonical name>",
  "subscription_id": "<uuid>", "tier_id": "<uuid>", "tier_name": "<tier name>",
  "reason": "insufficient_balance", "price_bonuses": 100, "balance": 40 }
```

`reason` is one of `insufficient_balance`, `role_conflict`, `role_permanent`, `player_not_found`, `role_grants_panel_access`. `balance` is set only for `insufficient_balance`, otherwise `null`.

### Admins.cfg sync outbox payload

```json
{ "reason": "player.role.expire", "actor_player_id": null,
  "enqueued_at": "<ISO 8601>", "request_id": "role-expirer:<ISO 8601>" }
```

The renewal tick uses `reason: "player.role.assign"` and `request_id: "role-expirer:renewals:<ISO 8601>"`.

## Diagnostic events

Component `worker-role-expirer`.

| Kind | Severity | Emitted when |
|---|---|---|
| `role_expirer.started` / `.stopped` | `info` | Startup `{ pid }` / SIGINT, SIGTERM `{ sig }`. |
| `role_expirer.run_ok` | `info` | An expiry pass cleared at least one assignment (idle passes emit nothing). `{ expired, enqueued }`. |
| `role_expirer.run_failed` | `error` | The expiry pass threw; rethrown to the runner. |
| `role_expirer.session_notify_failed` | `warn` | Redis fan-out for one player failed after the commit. |
| `role_expirer.reminders_ok` / `.reminders_failed` | `info` / `error` | Reminder pass finished `{ notified, windows }` / threw. |
| `role_expirer.renewals_ok` / `.renewals_failed` | `info` / `error` | Renewal pass finished `{ renewed, expired, enqueued }` / scan threw. |
| `role_expirer.renewal_failed` | `error` | One subscription failed inside the batch; the rest continue. `{ subscription_id, player_id }`. |
