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

## What the game does with the local `Bans.cfg` (Training experiments, 2026-10-19)

Run on the Training server only (game v10.6.2), empty of players throughout (`ListPlayers` before every step), with no production server touched. File reads were observed at the syscall level (`bpftrace` on `openat` of the game process), not inferred from the log. Ids below are synthetic or masked. Issue references: #197, #198, #199, #200 and the parent #196 (experiments E1-E4, E7, E-EOS).

**Verified**

| Question | Observation |
|---|---|
| Does `AdminReloadServerConfig` read `Bans.cfg`? | **No.** It re-opens `Admins.cfg`, `RemoteAdminListHosts.cfg`, the rotation, vote, mods and custom-option files and logs `Reloading server config...` plus the admin-list fetch, but never opens `Bans.cfg` or `RemoteBanListHosts.cfg`. The reply `Reloading server config...` therefore says nothing about bans: editing `Bans.cfg` and reloading cannot lift a ban held in the game's memory, for a SteamID64 line or an EOS line alike (the file is not read at all). |
| When is `Bans.cfg` read? | At **server start** and at **every match start** (`AdminRestartMatch` was used to trigger one; the same read happens together with the `Remote Ban List ... Received` / `Loaded N Unique Bans` lines). A match start opens `Admins.cfg`, `Bans.cfg`, `RemoteAdminListHosts.cfg`, `RemoteBanListHosts.cfg`, `ServerMessages.cfg`. |
| Does the game watch the files or keep them open? | No. The game process had no inotify instance and no open descriptor on any `.cfg`; it opens a file by absolute path, reads it and closes it. A file replaced by rename is picked up like any other at the next read. |
| What does the game log for the local list? | **Nothing.** There is no `Loaded N bans` line for `Bans.cfg` (only for the remote and global lists), no line when a line was added or removed by hand, and no warning for a malformed line (tested with a local-form EOS line with a future expiry, a bare SteamID64 line and a line of plain text; the next match start logged nothing about any of them). The panel cannot confirm a `Bans.cfg` edit from the game log. |
| Does the game rewrite the file on read? | No. Across a reload, six match starts and a service restart the game left the `sha256`, inode and mtime of the Training `Bans.cfg` as they were (the only change was a temporary hand edit, which the next match start did not alter). Its mtime (2026-09-30) is also older than the restarts of 10-13, 10-15, 10-16 and 10-19. |
| Does the game prune expired lines? | No. All 17 lines of the Training `Bans.cfg` expired between 2026-09-25 and 2026-09-30 and are still present after those restarts. Whether an expired line is ignored when a player joins needs a player (the remote list drops them, see above). |
| Shape of lines the game wrote itself | 17 lines, all `N/A Banned:<32-hex EOS id>:<unix expiry> //Automatic Teamkill Kick`: EOS ids only, no SteamID64, `N/A` as the admin name. The game **appends without de-duplicating**: 17 lines carry 15 distinct ids (one id three times), so an unban has to remove every line of the id. |
| Can RCON ban an id that is not connected? | No. `AdminBan "<EOS id>"`, `AdminBan "<SteamID64>"`, `AdminBan "<unknown name>"` and `AdminKick "<EOS id>"` answer `ERROR: Unable to find player with name or id (<arg>)`; `AdminBanById 99` answers `ERROR: Unable to find player with id (99)`. No log line and no `Bans.cfg` change. The panel's offline-player ban therefore depends on the game finding the player. |
| Is there an RCON unban? | No. `ListCommands` has no unban command and `ShowCommandInfo AdminUnban` / `AdminUnbanById` answer `ERROR: ... is not a valid admin command`. Removing the line is the only way to unban a `Bans.cfg` entry. |
| When is a changed `RemoteBanListHosts.cfg` applied? | At the next **match start**, with no restart: a URL appended to the file was fetched at the following `AdminRestartMatch` (`Remote Ban List: <url> Received`, `Loaded 0 Unique Bans` for a refused connection, logged as a `LogHttp` warning `ConnectionError`). `AdminReloadServerConfig` does not read the file, although the panel's `HOT_RELOAD_FILES` lists it. |

**Not verifiable without a connected player** (a ban in memory needs an `AdminBan` of a real player, and the join check needs a real client)

- E1: the line the game writes for `AdminBan` with an EOS target, a Steam target and for an in-game admin; E3: whether the next ban rewrites the whole file from memory (resurrecting a line removed by hand) or appends; the append mode also decides whether a rename-replace of the file loses a later append.
- E2 on the match-start side: whether the read at match start **replaces** the in-memory local ban list (a removed line is lifted at the next match start) or only adds to it (a lift then needs a restart). A restart certainly drops it, since the new process builds its list from the file.
- E4 on the join side: whether an expired line still refuses a join; E-EOS: whether a join with an EOS-keyed line is refused (the `Unable to PreLogin Player ... banned from server` line); E8 for the remote list; the end-to-end revert checks of #199 and #200.

**Consequences for the panel**

- `AdminReloadServerConfig` after a `Bans.cfg` write does not apply the change. The earliest effect is the next match start, and only if the game replaces its list there (unproven). The `unbanned_in_game: true` answer of the revert route and the `reload.applied` flag of a `Bans.cfg` write are weaker than their names suggest.
- Do not use `AdminEndMatch` to trigger a match start on an empty server: Training stayed in `Match ended` with no map change for minutes. `AdminRestartMatch` starts a match at once.
- Tooling that must observe a ban has the `ADMIN COMMAND` line of `AdminBan` and the `PreLogin` line of a refused join; nothing in the log shows a hand edit.

Rollback of these experiments: `Bans.cfg` and `RemoteBanListHosts.cfg` were restored from `cp -a` backups (identical `sha256`, inode and mtime), the service was restarted once to drop any in-memory state, and the helper scripts were removed from the host.

See also: [config-sync](../components/workers/config-sync/README.md), [API](../components/api/api.md), [route reference](../components/api/route-reference.md).
