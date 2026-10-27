# worker-clan-guard - Troubleshooting

```bash
redis-cli GET worker:heartbeat:clan-guard
docker compose logs worker-clan-guard --since 10m | grep -E 'clan-guard|failed'
redis-cli XREVRANGE rcon:commands:<serverId> + - COUNT 5
```

## An impostor is not warned

Check in this order:

1. Kill-switch off: `SELECT enabled, grace_period_seconds FROM clan_guard_settings WHERE id = 1;` (the log shows `skipped: true`).
2. The clan is not protected (`is_tag_protected = false`) or is soft-deleted.
3. The tag is not a prefix of the name, or a bare tag is followed by a letter/digit (`ALT` vs `Altair`); see [flows.md](./flows.md).
4. The player is a member of that clan (`clan_members`).
5. No open online session or no `players.eos_id` (skipped silently).
6. The worker is down (no heartbeat) or ticks fail (`clan-guard tick failed`).

## Warned but never kicked

- The player's role has `panel_access = true`: re-warned every tick, never kicked, by design.
- The grace period (`grace_period_seconds`) has not elapsed since the first warn of this session: `SELECT created_at FROM moderation_actions WHERE player_id = '<id>' AND action_type = 'clan_tag_protection' ORDER BY created_at DESC;`.
- A kick the game never received or rejected writes no `kick` row and emits `clan_guard.kick_undelivered` each tick (a warn that did not arrive: `clan_guard.warn_undelivered`): check `worker-rcon` is connected and consuming `rcon:commands:<serverId>` (`redis-cli XLEN`). A kick whose result stayed `pending` for the wait is the same; one that may have reached the game (`indeterminate`) is recorded.

## Warned or kicked repeatedly

- A rejoin restarts the cycle with a fresh warn, by design.
- A kick is re-enqueued every tick while the player is connected; only the first is recorded. A player who stays online after a recorded kick means RCON is not executing it.
- If a ledger or audit insert failed after the enqueue, no warn row exists and the next tick warns again; look for `clan_guard.player_failed`.

## `clan_guard.player_failed`

Payload `playerId`, `serverId`, `err`. Typical causes: `rconCommandRequestSchema` rejection (argument over 1024 characters), Redis error on `XADD`, database error on the ledger/audit insert. Affects one player; the tick continues and reports it in `errors`.

## Restart loop

`DATABASE_URL is required` / `REDIS_URL is required` in the logs: missing variable (exit 1). A failing first tick (Postgres unreachable, `clan_guard_settings` missing because migrations did not run) is also fatal. An invalid `CLAN_GUARD_INTERVAL_MS` throws `CLAN_GUARD_INTERVAL_MS must be a positive integer, got "<value>"` at startup.
