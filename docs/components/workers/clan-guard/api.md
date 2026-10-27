# worker-clan-guard - API surface

No HTTP surface. The worker is timer-driven, reads Postgres, and writes Redis streams and Postgres tables.

## Exported functions

[`src/tick.ts`](../../../../apps/workers/src/clan-guard/tick.ts): `runClanGuardTick(deps)` (one pass, returns `{ skipped, warned, kicked, errors }`), `matchProtectedTag(rawName, tag)` (rules in [flows.md](./flows.md)), `findImpostorMatch(rawName, clans, playerId)` (first protected clan the player is not a member of with a matching tag; `{ clanId, clanName, tag }` or `null`), `buildClanGuardMessage(tag, clanName)`.

[`src/deps.ts`](../../../../apps/workers/src/clan-guard/deps.ts): `createClanGuardDeps(db, redis)` and its implementations. Importing `src/index.ts` from a test does not start the worker.

## Redis stream written: `rcon:commands:<serverId>`

`sendRconCommand` appends one entry per warn or kick, fire-and-forget (no result key is awaited):

```
XADD rcon:commands:<serverId> MAXLEN ~ 500 * request <json>
```

```json
{
  "request_id": "<uuid v7>",
  "command": "AdminWarn" | "AdminKick",
  "args": ["<player eos_id>", "<message>"],
  "actor_player_id": null,
  "enqueued_at": "<ISO 8601>"
}
```

Validated with `rconCommandRequestSchema` (strict, `args` at most 8 items of 1024 characters); a violation throws and counts as a per-player error. Message text: `Тег <tag> защищён кланом <clan name>. Смените ник.` (line breaks in tag/clan name replaced by a space, trimmed).

## Postgres writes

- `moderation_actions`: `action_type = 'clan_tag_protection'`, `author_system_label = 'clan-guard'`, `reason` = the message, `context = { phase, clan_id, tag, matched_name }`.
- `audit_log`: system actor `clan-guard`; `action_type` `clan.tag_protection.warn` or `.kick`; `target_type = 'player'`, `target_id` = player UUID; `context = { server_id, clan_id, message }`.

## Heartbeat and diagnostics

`worker:heartbeat:clan-guard`: every 5 s, TTL 30 s, status `running`. Diagnostic events on `diag:queue` (`component: 'worker-clan-guard'`; no per-tick success event):

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `clan_guard.started` | `info` | After startup wiring, before the first pass | `{ pid }` |
| `clan_guard.stopped` | `info` | SIGTERM/SIGINT handler | `{ sig }` |
| `clan_guard.skipped_disabled` | `info` | Every tick that finds `enabled = false` | `{}` |
| `clan_guard.warn_undelivered` | `warn` | The first warn of a session was `not_sent`, `rejected`, still `pending` or failed to enqueue: no marker was written, it is sent again next tick | `{ playerId, serverId, delivery }` |
| `clan_guard.kick_undelivered` | `warn` | A kick after the grace period ended the same way: no `kick` ledger row was written, it is sent again next tick | `{ playerId, serverId, delivery }` |
| `clan_guard.player_failed` | `error` | Enforcement for one player threw (RCON enqueue, ledger or audit write) | `{ playerId, serverId, err }` |

## Related HTTP routes (API)

- `GET /api/v1/settings/clan-guard` (any panel user): `{ enabled, grace_period_seconds, updated_at, updated_by_player_id }`; defaults `true` and `300` when the row is missing.
- `PATCH /api/v1/settings/clan-guard` (`canManageClans`): updates `enabled` and/or `grace_period_seconds` (integer 0-3600); audited as `clan_guard.settings.update`.
