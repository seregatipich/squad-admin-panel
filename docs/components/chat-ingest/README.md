# `chat-ingest` — shared chat ingestion pipeline

`@squad/chat-ingest` holds everything downstream of "a chat line was observed". Chat arrives from two producers, the log tailer ([`worker-log-ingest`](../workers/log-ingest/README.md)) and the RCON broadcast listener ([`worker-rcon`](../workers/rcon/README.md), `source: 'rcon'`). Both normalise a line to a `ChatInput` and call `handleChat()`, so storage and fan-out cannot drift. API reference: [api.md](api.md).

It does not parse lines (producers do: `apps/workers/src/rcon/chat.ts`, the log-ingest parser), own the schema ([`db`](../db/README.md)), own pattern semantics (`compileChatFlagRules` / `detectChatFlag` in [`shared-config`](../shared-config/README.md)), read environment variables, or open connections; the caller passes `db` and a Redis publisher. No other package imports it. Source: [`src/store.ts`](../../../packages/chat-ingest/src/store.ts) (`handleChat`, `resolvePlayerId`, `PlayerIdCache`, `buildChatFrame`, `recordChatMessage`) and [`src/flag-rules.ts`](../../../packages/chat-ingest/src/flag-rules.ts) (`ChatFlagDetector`).

## Consumers

- `apps/workers/src/log-ingest`: one `ChatFlagDetector`, `handleChat` and `PlayerIdCache` per process; `resolvePlayerId` in `src/chat/commands.ts` for in-game commands. Each `onChat` starts its own `handleChat` call.
- `apps/workers/src/rcon`: detector and cache created in `src/index.ts`, `handleChat` in `src/supervisor/per-server.ts`; calls are chained on a per-server `chatQueue` promise so one server's lines are handled in order. Every parsed RCON chat line also goes to `worker-log-ingest` on `rcon:chat:{serverId}` for command, `chat_keyword` and `!report` handling (outside `handleChat`; see [worker-log-ingest](../workers/log-ingest/api.md#chat-reactions-from-rcon-rconchatserverid)).
- Both consumers call `handleChat` without awaiting and attach a `.catch` that logs. The API subscribes to `live-bus` and forwards `chat.message` frames to browsers ([`live-bus`](../live-bus/README.md)).

## Flow

1. `resolvePlayerId` by EOS / Steam id (may throw, then `handleChat` rejects).
2. `buildChatFrame`, then `PUBLISH live-bus` (skipped when `redis` is null; failure goes to `onPublishError`).
3. No player resolved: return the frame, nothing archived.
4. `detector.detect(message)` (failure goes to `onFlagError`, line archived unflagged), then `recordChatMessage` (failure goes to `onArchiveError`).

| Dependency down | Effect |
|---|---|
| Redis | Live frame lost; archive row still written |
| Rules table unreadable | Line archived unflagged |
| `chat_messages` insert fails | Frame already published; line missing from the archive |
| Identity query fails | `handleChat` rejects before publishing; the caller logs it |

**Player resolution.** A display name is not an identity: anyone can wear `[XX] Victim` and the clan tag is stripped before names are compared. A sender whose ids match nobody (the roster poll has not created the player yet) or who carries no ids (only legacy log formats) is left unresolved, never matched by name. Misses are never cached because the roster poll can create the player at any moment.

**Flag rule cache.** The detector loads `SELECT id, pattern, pattern_type FROM chat_flag_rules WHERE enabled ORDER BY created_at, id` (the oldest enabled matching rule wins), compiles it and reuses it for `ttlMs` (5 s). Concurrent callers on a stale cache share one reload. A failed reload rejects every waiter, is not cached, and no stale set is served; the next `detect` retries. A rule edit is visible within the TTL; each worker process has its own detector, so there is no cross-process invalidation. Empty word patterns and regexes failing `validateChatFlagPattern` are dropped at compile time without a log line; a row with an unknown `pattern_type` is skipped and reported through `onInvalidRule`, never treated as a word.

## Data touched

No tables, migrations or Redis keys of its own; it publishes to the pub/sub channel `live-bus` (the API subscriber in `apps/api/src/plugins/live-bus.ts` uses the same literal).

- `players` (read: `id`, `eos_id`, `steam_id64`), `chat_flag_rules` (read), `chat_messages` (insert).
- `chat_messages.player_id` is `NOT NULL` with an FK to `players`, which is why unknown senders are not archived. `scope` is checked against `all, team, squad, admin, broadcast, direct` (`handleChat` writes the first four, via `ChatAll`/`ChatTeam`/`ChatSquad`/`ChatAdmin`); `source` against `log, panel, rcon`. The primary key is `(id, sent_at)` with a database-generated `id`. `matched_rule_id` references `chat_flag_rules(id)` `ON DELETE SET NULL`.
- The frame's `data.id` is a UUIDv7 for the live frame only, not `chat_messages.id`.

## Configuration

No environment variables. Constructor tunables: `ChatFlagDetector` `ttlMs` 5 000; `PlayerIdCache` `ttlMs` 60 000, `maxEntries` 5 000, injectable `now`. Both consumers use the defaults. Caches live in worker memory and are emptied by a restart.

## Testing

Unit tests with hand-written stubs (`packages/chat-ingest/test/store.test.ts`, `flag-rules.test.ts`); no Postgres or Redis. Real insert and identity behavior is covered by `apps/workers/test/log-ingest/chat-store.test.ts`, `chat-log.test.ts` and `chat-flag-detector.test.ts` against a real Postgres (`chat-store.test.ts` throws without `DATABASE_URL`; use the isolated database from [local-test-setup.md](../../development/local-test-setup.md)).

```bash
pnpm --filter @squad/chat-ingest exec vitest run
```

See [testing.md](../../development/testing.md).

## Troubleshooting

- Line in the live feed but not in the archive: the sender resolved to no player (published with `player_id: null`, never stored, no retry), or the insert failed (worker logs `chat archive insert failed` in log-ingest, `rcon chat archive insert failed` in rcon).
- Message not flagged: the rule cache is up to 5 s stale per process; a detection failure archives unflagged and logs `chat flag detection failed` / `rcon chat flag detection failed`; the oldest matching rule names `matched_rule_id`; detection runs only after a player is resolved.
- Sender with ids not matched although a same-name player exists: by design (see player resolution). worker-log-ingest logs `chat sender has no platform id; not archived` for senders with no id.
- `handleChat` rejects: only a failed identity query does; consumers log `chat handling failed` (log-ingest) or `rcon chat ingest failed` (rcon). Check database connectivity.
- `Cannot convert ... to a BigInt`: a producer passed a non-numeric `steamId64`; fix its parser to emit decimal digit strings or `null`.
- Stale `PlayerIdCache` entry (60 s): only possible if a `players` row was merged or deleted within the TTL; restart the worker.
