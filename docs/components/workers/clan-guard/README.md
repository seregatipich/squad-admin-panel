# worker-clan-guard

## Purpose

Enforces clan tag protection. Every `CLAN_GUARD_INTERVAL_MS` (default 120 s) it looks at online players whose in-game name starts with the tag of a protected clan they do not belong to, warns them over RCON, and kicks them if the name is unchanged after a grace period. Warnings and kicks go to the moderation ledger and the audit log.

## Responsibilities

- Run `runClanGuardTick` at startup and on every interval; read the kill-switch and grace period from the singleton `clan_guard_settings` row each tick and skip the tick while `enabled` is false.
- Load protected clans (`clans.is_tag_protected`, not soft-deleted) with member sets, and online players (open `player_sessions` with `mode = 'online'`).
- First detection in a session: `AdminWarn`, a `moderation_actions` row (`phase: warn`) and an audit row. Past the grace period: `AdminKick` (recorded once per session), or another `AdminWarn` for holders of a `panel_access` role.
- Publish `worker:heartbeat:clan-guard` and emit `clan_guard.*` diagnostics.

## What it does not do

- No bridge or RCON connection: commands are appended to `rcon:commands:<serverId>` and executed by `worker-rcon`. A warn waits for the result (up to 3 s per attempt) before its ledger marker is written; a kick is re-sent on every tick and does not wait ([flows](flows.md)).
- No bans (strongest action is `AdminKick`) and no kicks of `panel_access` role holders (admin self-lockout protection).
- Ignores players without `eos_id` or without an open online session.
- Does not manage clans or tags (API `/api/v1/clans`, `/api/v1/settings/clan-guard`). No HTTP API, no port.

## Code location

```
apps/workers/
  src/clan-guard/index.ts  - runWorker() wiring: env, tick interval, overlap guard
  src/clan-guard/tick.ts   - runClanGuardTick(), matchProtectedTag(), findImpostorMatch(), message builder
  src/clan-guard/deps.ts   - Postgres/Redis implementations of the tick's dependencies
  test/clan-guard/         - see testing.md
```

Depends on `@squad/worker-kit`, `@squad/db`, `@squad/shared-types` (`rconCommandRequestSchema`), `@squad/diag`. `worker-rcon` consumes the commands it appends; the player page's activity feed («Наказания») shows its `clan_tag_protection` ledger rows.

## Related docs

- [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md)
- [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
- [rcon worker](../rcon/README.md)
