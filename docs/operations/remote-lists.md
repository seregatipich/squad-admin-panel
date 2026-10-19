# Remote lists: the panel as the source of the admin and ban lists

A Squad server can pull its admin list and its ban lists from a URL instead of reading them from `Admins.cfg` / `Bans.cfg`. The panel serves both lists, so for a server that points at them **the panel writes neither file**. It works the same for container servers and for external servers, because nothing is written to the game host.

Facts about the game side were read from a production server's configs and `SquadGame.log` and then tested on a Training server (game v10.6.2, 2026-10-17); how they were gathered and what is still unproven is in issue #196.

## What the game does with the URLs

- `RemoteAdminListHosts.cfg`: one URL per line. The game re-fetches the admin list about every **5 minutes** while running; no reload is needed. Each fetch logs `Loaded N Unique Admins from Remote List: <url>`.
- `RemoteBanListHosts.cfg`: one URL per line. The game re-fetches ban lists at **every match start** and at server start, and logs `Loaded N Unique Bans from Remote List: <url>`. Remote bans live in the game's memory and are never written to `Bans.cfg`, so removing an entry from the list is a complete unban of that entry; it takes effect at the next match start.
- Both fetches are a plain GET of the URL. The game cannot send a header, so the credential is the `?token=` of the URL.

## Creating the URLs

`config:edit` is required. Open **Настройки -> Модерация -> Списки для серверов** (`/settings/remote-lists`):

1. Pick the list (**Админы** for `RemoteAdminListHosts.cfg`, **Баны** for `RemoteBanListHosts.cfg`), type a label (the server's name) and press «Создать токен».
2. The page shows the ready URL (`.../api/v1/public/remote-lists/admins.cfg?token=...`) once, with a copy button and a warning. It is held in the browser's memory only until you dismiss it or leave the page; the panel stores only a hash, so a lost URL means a new token.
3. Put the URL on its own line in the server's config file named in the banner.

The table lists every token with its list, label, creation time, **last request** (empty means "never fetched": the server is not pulling it yet) and state. «Отозвать» asks for confirmation and then revokes the token; the next fetch with it gets `404`.

The same in the API:

```bash
curl -X POST -H "Authorization: Bearer $PANEL_API_TOKEN" -H 'Content-Type: application/json' \
     -d '{"kind":"admins","label":"Training server"}' \
     "$PANEL_PUBLIC_URL/api/v1/remote-lists/tokens"
```

The response carries the ready URL. It is shown **once**; only a hash is stored. A token opens exactly one kind, so one leaked URL does not expose the other list. Use one token per server so a single one can be revoked.

- `GET /api/v1/remote-lists/tokens` lists tokens with `last_fetched_at` (is the server really pulling it?) and `revoked_at`.
- `DELETE /api/v1/remote-lists/tokens/:id` revokes a token; the next fetch gets `404`.

## What is served

- `admins.cfg`: the `Group=` / `Admin=` lines the panel builds for the managed segment of `Admins.cfg` (same generator, `buildManagedSegmentBody`), so a role or assignment change reaches the server on the next 5-minute fetch.
- `bans.cfg`: every active panel ban as `<id>:<unix expiry> //reason` (`0` = permanent), one line per id, so a player known by both a SteamID64 and an EOS id gets two lines and an EOS-only ban is listed too. The game accepts the bare SteamID64 and EOS forms, the `Banned:<id>:<expiry>` form and absolute expiries, and ignores a line whose expiry has passed (tested on Training). Expired and reverted bans are not listed.

Both bodies use CRLF line endings, send `ETag` and answer `304` to `If-None-Match`. The endpoint is rate-limited to 120 fetches per minute per IP and answers `503` if Redis is down. Every rejection (unknown, revoked, wrong list kind) is the same `404`.

## Seeing what the game applies

The panel does not read `Bans.cfg`, and a remote ban never reaches it, so `worker-log-ingest` reads the game's own log instead ([flows](../components/workers/log-ingest/flows.md#ban-observations-196)):

- `LogSquad: ADMIN COMMAND: ... Banned player ...` becomes a `ban.observed` event for every `AdminBan`, whoever sent it. A ban the panel issued is tied to its `moderation_actions` row (`context.game_observed_event_id`, `context.game_observed_at`), which also confirms the game applied it; no second ban row is created. A ban the panel did not issue (an in-game admin, another tool) stays an observation and is never published in the remote list.
- `LogGameMode: Unable to PreLogin Player ... banned from server.` becomes a `ban.join_refused` event for a join the game refused because of a ban. It was captured for a ban held in `Bans.cfg`; the same line is expected for a remote-list ban but was not captured yet (experiment E8 of #196). The refused player never connects, so the join-time kick (`handleExternalBanConnect`) does not run for that attempt; it still runs for every player who does connect.

Both appear in the events journal (kinds «Бан зафиксирован в логе игры» and «Вход забаненного отклонён игрой»). A ban that no one tries to join with leaves no `PreLogin` line, and a remote-list ban itself is logged only as the fetch receipt `Loaded N Unique Bans`, with no `ADMIN COMMAND` line, so the lists the panel publishes stay the record of what it asked the game to enforce. The ban shape of an in-game admin was not captured yet.

## Limits to know

- A new ban reaches the game at the **next match start**: `AdminReloadServerConfig` re-fetches the admin list but not the ban lists (tested on Training). Kick the player right away (RCON `AdminKick`) and keep the kick-on-join enforcement of `worker-log-ingest`; do not expect the list alone to remove a connected player.
- **An unreachable list lifts its bans.** When the URL answered 404, an empty body or too slowly at a match start, the game logged `Loaded 0 Unique Bans from Remote List` (tested on Training). Plan for the panel being down at a match start: the join-time enforcement above is the safety net, and the list should be served from the most available endpoint you have. Whether bans already in memory survive the failed fetch was not observed (it needs a joining player, issue #196 experiment E8).
- The admin list is read about every 5 minutes; a group name with a space or a `#` and an EOS-id admin were counted as loaded (4 of 4), but whether their permissions resolve was not checked. The panel only emits group names without spaces or `#`.
- RNSquadJS reads only the local `Admins.cfg`. A server with the sidecar keeps the config-sync segment until the sidecar can read the remote list.
- The URL is a credential: it ends up in the game's logs and config files. Keep the config file's permissions tight, revoke and recreate the token if the file leaks.

See also: [config-sync](../components/workers/config-sync/README.md), [API](../components/api/api.md), [route reference](../components/api/route-reference.md).
