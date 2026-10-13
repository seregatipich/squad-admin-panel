# `chat-ingest` — API reference

```ts
import {
  ChatFlagDetector, PlayerIdCache, buildChatFrame, handleChat, recordChatMessage, resolvePlayerId,
  LIVE_BUS_CHANNEL,
  type ChatChannel, type ChatInput, type ChatMessageData, type ChatMessageFrame, type ChatPublisher, type ChatRecord,
} from '@squad/chat-ingest';
```

## Types

- `ChatChannel`: `'ChatAll' | 'ChatTeam' | 'ChatSquad' | 'ChatAdmin'`, mapped to `chat_messages.scope` as `all`, `team`, `squad`, `admin`.
- `ChatInput`: `ts` (ISO-8601, parsed with `new Date`), `channel`, `eosId`, `steamId64` (nullable; converted with `BigInt()`, so it must be a decimal integer string), `playerName`, `message`.
- `ChatPublisher`: `{ publish(channel: string, message: string): Promise<unknown> }`, the ioredis subset used for fan-out.
- `ChatMessageFrame`: `{ type: 'chat.message', ts, data: ChatMessageData }`; `ChatMessageData` is `id` (UUIDv7 per frame), `server_id`, `ts`, `channel`, `player_id | null`, `player_name`, `steam_id64 | null`, `eos_id | null`, `message`, `source` (`'log' | 'panel' | 'rcon'`).
- `ChatRecord` (input of `recordChatMessage`): required `playerId`, `serverId`, `sentAt: Date`, `scope`, `message`; optional `source` (default `'log'`), `teamId`, `squadId` (default `null`), `isFlagged` (`false`), `matchedRuleId` (`null`).
- `LIVE_BUS_CHANNEL` is `'live-bus'`.

## `handleChat(db, redis, options, detector?)`

`redis: ChatPublisher | null`; `options`: `serverId`, `chat: ChatInput`, `source?` (default `'log'`), `onArchiveError?`, `onFlagError?`, `onPublishError?`, `onUnidentifiedSender?`, `playerIds?: PlayerIdCache`; `detector?: ChatFlagDetector | null`. Returns the built `ChatMessageFrame` whatever the publish and archive outcomes. It does not set `teamId`/`squadId`. A callback that is not supplied silently drops its error.

| Failure | Behaviour |
|---|---|
| `publish` rejects | `onPublishError`; archive still happens |
| `detector.detect()` rejects | `onFlagError`; archived with `isFlagged: false`, `matchedRuleId: null` |
| Archive insert rejects | `onArchiveError`; frame still returned |
| `resolvePlayerId` rejects | Propagates; nothing published or archived; callers must catch |
| Sender unknown | Frame published with `player_id: null`; nothing archived |
| Sender has neither EOS nor Steam id | `onUnidentifiedSender`; published with `player_id: null`; nothing archived |

## `resolvePlayerId(db, chat, cache?)`

Returns `players.id` or `null`. A fresh cache hit costs no query. With an `eosId` and/or `steamId64` it runs one `SELECT ... WHERE eos_id = ? OR steam_id64 = ? LIMIT 1`; a hit is cached under every carried id, no hit returns `null` without a name fallback. A sender with no ids returns `null` with no query.

## `PlayerIdCache`

`new PlayerIdCache({ ttlMs = 60_000, maxEntries = 5_000, now = Date.now }?)` with `lookup(chat)` and `remember(chat, playerId)`. Worker-local, not shared between processes. Keys are `eos:<id>` and `steam:<id>` (counted separately toward `maxEntries`); an expired entry is deleted on `lookup`; past `maxEntries` the oldest-inserted entries are evicted (re-remembering moves an id to newest).

## `ChatFlagDetector`

`new ChatFlagDetector(db, ttlMs = 5_000, onInvalidRule?)`; `detect(message): Promise<string | null>` returns the id of the first matching enabled rule. Rules are loaded lazily and compiled with `compileChatFlagRules`; reload semantics are in the [README](README.md#flow). `detect` rejects when the rule set cannot be reloaded.

## `buildChatFrame(playerId, serverId, chat, source = 'log')` and `recordChatMessage(db, record)`

`buildChatFrame` is pure and returns a frame with a fresh UUIDv7 `data.id`. `recordChatMessage` inserts one `chat_messages` row and rejects on database error.
