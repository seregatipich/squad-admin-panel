# worker-clan-guard - Flows

## Startup

`runWorker` (`@squad/worker-kit`): read `DATABASE_URL`/`REDIS_URL` (missing is fatal, exit 1), open Postgres and Redis, start the heartbeat and diag emitter, build the tick via `setup()` (`createClanGuardDeps`), install SIGINT/SIGTERM handlers, emit `clan_guard.started`, run one tick immediately (a failure of this first tick is fatal, exit 1), then arm a `setInterval` of `CLAN_GUARD_INTERVAL_MS`. A SIGTERM received before the interval is armed runs shutdown after the first tick.

## Tag matching

`matchProtectedTag(rawName, tag)` returns `false` for an empty tag and only considers the **start** of the name (`Player [ABC]` never matches `[ABC]`):

- Folding first: name and tag are NFKD-decomposed, stripped of control/zero-width characters and combining marks, trimmed and lower-cased, so `[T​ST]`, `［ＴＳＴ］` and a leading no-break space still match. Look-alike letters from another script (Cyrillic `А` for Latin `A`) are not unified.
- Plain prefix: the name starts with the tag. If the tag ends in a letter or digit, the next name character must not be a letter or digit (or the name must end). Bare `ALT` matches `ALT Player`, `alt|Player`, `RU_Impostor`, but not `Altair`, `rush_pro`, `RU2Player`. A tag with its own trailing symbol (`[ABC]`, `=ALT=`) is a plain prefix.
- Re-wrapped: the name starts with the tag wrapped in `[]`, `()`, `<>` or `{}`, so bare `TST` matches `[TST] Impostor`.

`findImpostorMatch` walks protected clans in load order, skips clans whose member set contains the player, and returns the first match.

## Enforcement tick

1. Load settings. `enabled = false`: emit `clan_guard.skipped_disabled`, return `{ skipped: true, ... }` with no further queries.
2. Load protected clans; none: return without loading players.
3. For each online player: skip without `eos_id`; skip without a `findImpostorMatch`; look up the latest `warn` ledger row of this session (`findLastWarn`); then:
   - **No warn yet:** insert the `warn` ledger row, enqueue `AdminWarn` `[eos_id, message]`, insert the `clan.tag_protection.warn` audit row, `warned += 1`.
   - **Warn younger than the grace period:** nothing.
   - **Grace elapsed and role has `panel_access`:** enqueue another `AdminWarn`, `warned += 1`; no ledger or audit row for the repeat.
   - **Grace elapsed otherwise:** enqueue `AdminKick`. If a `kick` ledger row exists for this session, `kicked += 1` and stop; else insert the `kick` ledger row and `clan.tag_protection.kick` audit row, then `kicked += 1`.
   - Any exception increments `errors`, emits `clan_guard.player_failed`, and the loop continues.
4. Return `{ skipped, warned, kicked, errors }` (logged at `info` as `clan-guard tick`).

Consequences:

- Commands are fire-and-forget: success means appended to `rcon:commands:<serverId>`, not executed. While the player stays connected `AdminKick` is re-enqueued every tick (and `kicked` incremented), but only the first is recorded.
- A panel-access holder is re-warned every tick after the grace period.
- The first warn writes its ledger row before the RCON enqueue, because that row is the "already warned" marker. If the ledger insert fails nothing is sent (counted as an error). If the enqueue fails after it, the player is not re-warned: the grace period runs from the ledger row, so the next detection after it kicks. The audit insert comes last and is not transactional.

## Failure handling

- A failure outside the per-player `try` (e.g. loading settings) rejects the tick; after the first tick the kit logs `clan-guard tick failed` at `error` and keeps the interval. There is no `run_failed` diagnostic event.
- If the interval fires while a tick is running, the call is skipped and `previous clan-guard tick still running; skipping` is logged at `warn`.

## Graceful shutdown

Clear the interval, emit `clan_guard.stopped`, stop the heartbeat, `sql.end({ timeout: 5 })`, `redis.quit()`, exit 0 (1 if cleanup threw).
