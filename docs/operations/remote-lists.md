# Remote lists: the panel as the source of the admin and ban lists

A Squad server can pull its admin list and its ban lists from a URL instead of reading them from `Admins.cfg` / `Bans.cfg`. The panel serves both lists, so for a server that points at them **the panel writes neither file**. It works the same for container servers and for external servers, because nothing is written to the game host.

Facts about the game side were read from a production server's configs and `SquadGame.log` and then tested on a Training server (game v10.6.2, 2026-10-17, with a connected test player on 2026-10-20); how they were gathered and what is still open is in issue #196.

## What the game does with the URLs

- `RemoteAdminListHosts.cfg`: one URL per line. The game re-fetches the admin list about every **5 minutes** while running; no reload is needed. Each fetch logs `Loaded N Unique Admins from Remote List: <url>`.
- `RemoteBanListHosts.cfg`: one URL per line. The game re-fetches ban lists at **every match start** and at server start, and logs `Loaded N Unique Bans from Remote List: <url>`. Remote bans live in the game's memory and are never written to `Bans.cfg`, so removing an entry from the list is a complete unban of that entry; it takes effect at the next match start.
- Both fetches are a plain GET of the URL. The game cannot send a header, so the credential is the `?token=` of the URL.

## Creating the URLs

`config:edit` is required, and so is the permission that guards the list's host file: `mod:ban_perm` to create or revoke a **Баны** token, `user:manage_roles` for an **Админы** token (the rule for writing `RemoteBanListHosts.cfg` / `RemoteAdminListHosts.cfg`; `403` with `required_permission` otherwise). A URL decides who is banned or gets admin rights, so `config:edit` alone must not reach it. Open **Настройки -> Модерация -> Списки для серверов** (`/settings/remote-lists`):

1. Pick the list (**Админы** for `RemoteAdminListHosts.cfg`, **Баны** for `RemoteBanListHosts.cfg`), type a label (the server's name) and press «Создать токен».
2. The page shows the ready URL (`.../api/v1/public/remote-lists/admins.cfg?token=...`) once, with a copy button and a warning. It is held in the browser's memory only until you dismiss it or leave the page; the panel stores only a hash, so a lost URL means a new token.
3. Put the URL on its own line in the server's config file named in the banner.

The create form has an optional **server** (default «Все серверы (общий список)»). A token **bound to a server** publishes only what that server needs (see [Binding a token to a server](#binding-a-token-to-a-server)); an unbound token is the original, panel-wide one.

The table lists every token with its list, server, label, creation time, **last request** (empty means "never fetched": the server is not pulling it yet) and state. «Отозвать» asks for confirmation and then revokes the token; the next fetch with it gets `404`.

The same in the API:

```bash
curl -X POST -H "Authorization: Bearer $PANEL_API_TOKEN" -H 'Content-Type: application/json' \
     -d '{"kind":"bans","label":"Training server","server_id":"<server uuid>"}' \
     "$PANEL_PUBLIC_URL/api/v1/remote-lists/tokens"
```

The response carries the ready URL. It is shown **once**; only a hash is stored. A token opens exactly one kind, so one leaked URL does not expose the other list. Use one token per server so a single one can be revoked.

- `GET /api/v1/remote-lists/tokens` lists tokens with `server_id`, `server_name`, `last_fetched_at` (is the server really pulling it?) and `revoked_at`.
- `DELETE /api/v1/remote-lists/tokens/:id` revokes a token; the next fetch gets `404`.

## What is served

- `admins.cfg`: the `Group=` / `Admin=` lines the panel builds for the managed segment of `Admins.cfg` (same generator, `buildManagedSegmentBody`), so a role or assignment change reaches the server on the next 5-minute fetch.
- `bans.cfg`: every active panel ban (of the bound server only, for a bound token; see [Binding a token to a server](#binding-a-token-to-a-server)) as `<id>:<unix expiry> //reason` (`0` = permanent), one line per id, so a player known by both a SteamID64 and an EOS id gets two lines and an EOS-only ban is listed too. The game accepts the bare SteamID64 and EOS forms, the `Banned:<id>:<expiry>` form and absolute expiries, and ignores a line whose expiry has passed (tested on Training). Expired and reverted bans are not listed.

Both bodies use CRLF line endings, send `ETag` and answer `304` to `If-None-Match`. The endpoint is rate-limited to 120 fetches per minute per IP and answers `503` if Redis is down. Every rejection (unknown, revoked, wrong list kind) is the same `404`.

## Binding a token to a server

`remote_list_tokens.server_id` (nullable, added by migration `0162_remote_list_server_binding`; `ON DELETE CASCADE`) binds a token to the one server that pulls it. What the binding changes depends on the list, because of how the panel's data is scoped:

- **Bans are per server in the ledger.** `moderation_actions.server_id` records where a ban was issued. A **bound `bans` token publishes only the bans issued on that server**; an unbound token publishes the bans of every server (the original behaviour, and what the public ban list does). Bans whose server was deleted (`server_id` null) appear only on unbound tokens. A ban issued on one server therefore does not reach another server's bound list; use an unbound token (or one per server plus a ban on each server) when a ban must apply everywhere.
- **Admins are panel-wide.** Roles and admins have no server in the schema, so a **bound `admins` token serves the same list as an unbound one**. The binding only records which server pulls it.
- **`last_fetched_at` of a bound token is the evidence that a server pulls the list, and only a fetch from the server's own address sets it.** An unbound token cannot say who fetched it, so only bound tokens count, and the list URL is a bearer credential (it sits in the game's config and logs; opening it in a browser works): without the address check anyone holding it could make the panel believe the server pulls, and a ban would then be sent as a kick only and never reach `Bans.cfg` (found by the review of #196). The rule (`apps/api/src/lib/remote-list-fetch-source.ts`), on the client address the API derives (`req.ip`; `X-Forwarded-For` is believed only from `TRUST_PROXY` peers, see [environment-variables.md](./environment-variables.md)):
  - **external server**: the client address must equal the host the panel reaches the server at (`server_credentials.rcon_host`: an IP, or a name resolved at fetch time, IPv4-mapped IPv6 spellings compared as IPv4). No configured host means no evidence;
  - **container server** (it runs on the panel's own host): the client address must be loopback or private (`127/8`, `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `::1`, `fc00::/7`, `fe80::/10`);
  - any other fetch is **served the list as before** but neither updates `last_fetched_at` nor counts as a pull; a fetch the panel answered with a 500 because the list failed to render does not count either (`last_fetched_at` is written after the list rendered, so a render failure cannot look like a healthy pull); the API logs it at `info` (`remote list fetched by a client that is not the bound server`) with the token and server ids and the client address, which is how a mismatch is diagnosed. An unbound token keeps recording every fetch (it never counted as evidence).
  - **Limits**: this is a network-address check, not a proof of identity. It does not stop someone who can send from the server's own address (another tenant on the same host address, a process on the game host) and it cannot recognise a game host that fetches from a different address than the one RCON is reached at (NAT, several addresses) or a container server that reaches the panel through the host's public address; for those the panel sees no pull and keeps writing `Bans.cfg` / `Admins.cfg` (the safe direction; fix by making the configured host the fetching address). The stronger, address-independent evidence is the game's own log line `Remote Ban List: <url> Received` / `Loaded N Unique Bans from Remote List: <url>` seen by `worker-log-ingest`; it is not used because it needs a log source (external servers have none, [#175](https://github.com/seregatipich/squad-admin-panel/issues/175)) and the URL carries the token, so it is the planned corroboration once a log source exists. A server counts as *pulling* the admin list when a bound, active token was fetched within 10 minutes (two of the game's 5-minute fetches), and as pulling the ban list within 3 hours (the game fetches bans at each match start, 30-55 minutes apart on production). `GET /api/v1/servers/:id/remote-lists` returns this per list as `pulling`, `last_fetched_at` and `token_count`.

## Letting the panel stop writing the game files (opt-in, off by default)

Serving the lists does not by itself change what the panel writes. Two per-server switches do, and **both default to off** (`servers.admins_via_remote_list`, `servers.bans_via_remote_list`; `GET|PUT /api/v1/servers/:id/remote-lists`, `config:edit`, plus `user:manage_roles` to set the admins switch and `mod:ban_perm` to set the bans switch, as for the tokens; audit action `server.remote_lists.update`; UI: the server's **Настройки** page, section «Списки админов и банов с панели»).

> **Risk to read before switching on the bans switch (S6, [#196](https://github.com/seregatipich/squad-admin-panel/issues/196)).** A match start whose list fetch fails makes the game load **0 bans**, which lifts every ban that lives only in the list for that match (verified on Training: `ConnectionError`, `Loaded 0 Unique Bans`, the banned player joined). A panel or URL outage at a match start therefore silently unbans everyone who is banned only through the list. The panel mitigates, but cannot remove, this: it kicks a reconnecting banned player (below), warns when the game stopped fetching the list ([stale-fetch warning](#stale-fetch-warning-s6-mitigation)), and the switch acts only while the server was seen pulling. Keep the endpoint as available as the game server and watch the token's `last_fetched_at` against the last match start (the panel does this for you: [stale-fetch warning](#stale-fetch-warning-s6-mitigation)). If you cannot accept that risk, leave the switch off: the panel then keeps writing `Bans.cfg` through `AdminBan`.
>
> The admin list has the same kind of gap on the other side of the switch: once the cleanup emptied `Admins.cfg`, a URL that breaks leaves the game without admins for up to about 15 minutes (10 minutes until the panel stops counting the server as pulling, plus up to one 5-minute drift sweep that refills the segment; see the «Admins» bullet below). The panel narrows that window, it does not remove it.

- **«Admins»: `admins_via_remote_list`.** While on and the server is pulling the admin list, `config-sync` no longer writes the managed segment of `Admins.cfg`. Squad merges the local file with the remote list, so a segment left from before the switch would keep granting rights the list has revoked (a demoted admin stays an admin): the **first sync after the switch takes effect, and any later sync that finds a non-empty segment, writes the segment empty once** (the markers stay, lines outside them are untouched; result `wrote`, audit `admins_cfg.synced` with `context.cleanup = 'remote_list'`). That is the only write while the switch is on; every later sync finds the segment empty, writes nothing and returns `skipped`. The status key reads `unknown` so no stale drift banner stays, and the `AdminReloadServerConfig` after a role change still runs, which makes the game re-fetch the list at once. **A forced sync (`POST /api/v1/admins-cfg/sync`, the drift banner's «Повторить синхронизацию» button) answers `409 admins_via_remote_list`** while the server is skipped, instead of silently doing nothing. When the server stops pulling (no fetch of a bound admins token from the server's address within 10 minutes) the segment is written again, so a broken URL falls back to the file: the passive drift sweep of `config-sync` (every `ADMINS_CFG_DRIFT_INTERVAL_MS`, 5 minutes by default) refills it, but only when the cleanup emptied it, i.e. the newest `admins_cfg.synced` / `admins_cfg.force_synced` audit row of the server carries `context.cleanup = 'remote_list'` and the file's segment is still empty while the DB-generated one is not (the refill's audit row has `context.restored = 'remote_list_lapsed'`). A segment someone emptied by hand, or any other difference, stays drift that waits for a forced sync, as before. **Residual window:** a broken URL is noticed only when the last fetch is 10 minutes old, and the refill then waits for the next sweep (up to 5 minutes by default), so for up to about 15 minutes the game can have neither the list (its fetch fails) nor the local entries (the segment is still empty); a game that fails to fetch also keeps whatever admin list it had loaded, which was not measured. Keep it off for a server whose RNSquadJS sidecar reads only the local `Admins.cfg`.
- **«Bans»: `bans_via_remote_list`.** While on and the server is pulling the ban list, a panel ban is **a ledger row plus `AdminKick` now plus the entry in the published list**, with no `AdminBan` and so no line in `Bans.cfg` that the panel would have to remove. Every ban row records `context.enforced_via` (`remote_list` or `bans_cfg`). Otherwise (switch off, or the server not seen pulling) the ban is sent as `AdminBan` as before.
  - **Reconnecting before the next match start.** The game applies the list at match start, so `worker-log-ingest` kicks a connecting player who has a panel ban in force on that server with `enforced_via = remote_list` (`handleLedgerBanConnect`, RCON `AdminKick`, a 5-second dedupe window per player and server, so a player who was kicked or refused and reconnects is kicked again). This is the safety net for the S6 gap too, but it needs a log source for the server (external servers: [#175](https://github.com/seregatipich/squad-admin-panel/issues/175)).
  - **Unban.** A ban held only by the list has no file line: the revert route reverts the ledger without reading or writing `Bans.cfg`, on a container and on an external server alike (no `409`), and answers `ledger_only_reason: 'remote_list'`, `unbanned_in_game: null`. The entry leaves the published list at once; the game drops the ban at its next match start (verified on Training, E2/RL-5). If the player also has a file-held ban (`bans_cfg`, or a row without `enforced_via`) in force, the usual file logic applies to it.
  - **A player who is not on the server can be banned this way.** `AdminKick` of an offline name or id answers `ERROR: Unable to find player with name or id (...)` (E7); on a switched server the panel treats that reply as success, because the list enforces the ban at the next match start and at join. The ledger row records `reply_verdict = 'rejected'` and `reply_code = 'player_not_found'` in its context. Only the `Unable to find player` wording counts (`isPlayerAbsentReply` in `@squad/shared-types`): `Player Id is incorrect` (a malformed id) shares the `player_not_found` code in the classifier but would enforce nothing, so it fails like any other rejection. Any other kick failure (timeout, worker error, another rejection) still fails the request with no ledger row, and an `AdminBan` (switch off, or the server not seen pulling) of an offline player still fails as before.

## Effective bans of a server

`GET /api/v1/servers/:id/bans/effective` (`player:view`; UI: the server's **Настройки** page) lists the bans a server enforces, read-only, without a table of its own. The request itself reads no game file. It combines:

- the **ledger**: unreverted `ban` rows of the server that are still in force (`isBanInForce`);
- the game's own log lines kept as events, `ban.observed` (an `AdminBan` by anyone) and `ban.join_refused`, for the last 90 days;
- the fetches of the ban-list tokens bound to the server;
- for a panel-hosted server, the `bans_cfg.changed` events `config-sync` stores when it reads the server's `Bans.cfg` ([below](#banscfg-observation-gone_at-and-expired_in_file)).

Per entry, `state` is the reconciliation of the ledger with what the panel can see of the game:

| `state` | Meaning |
|---|---|
| `enforced` | The game applied it: its `ADMIN COMMAND` line was linked to the row, or, for a list-held ban, a bound token was fetched after the ban was made. |
| `ledger_only` | The ledger says banned and nothing shows the game applied it yet, although the panel could have seen it (a log source exists, or the ban is list-held and the server has not fetched the list since). |
| `unknown` | The ledger says banned, the ban belongs in `Bans.cfg` and the server has no log source (an external server without one), so a missing log line proves nothing. Only the file itself can tell. |
| `mismatch` | The game logged the ban linked to this row with an expiry that differs from the ledger's by more than 5 seconds (or one is permanent and the other is not). Nothing is changed; the operator decides which side is right. |
| `unmanaged` | The game logged a ban no ledger row explains: an in-game admin, another tool. |
| `expired_in_file` | The ledger says the ban is in force and the server's `Bans.cfg` still holds the player's line, but every such line has expired, so the game no longer enforces it. Panel-hosted servers only. |

`provenance` is `panel` or `unmanaged`; `enforced_via` is `bans_cfg`, `remote_list` or `null`. An `unmanaged` entry carries `observation_event_id` (the `ban.observed` event) and `observed_admin_label` (the admin the log names). Each entry also carries `line_in_file`, `gone_at` and `expired_in_file`, and the response `file_observation` (`container` or `none`) and `file_observed_since` (see [below](#banscfg-observation-gone_at-and-expired_in_file)).

What it cannot know, stated in the response and the UI: `log_observation` is `container`, `ssh` or `none`; with `none` (an external server without a log source) bans issued in game are invisible. The log shows a ban being made, not a line removed from `Bans.cfg` by hand (the file observation covers that for ledger bans of panel-hosted servers only), so an unmanaged ban stays listed until its expiry or until its event leaves the 90-day window (a permanent in-game ban older than that drops out of the view, which does not mean the game lifted it).

### Bans.cfg observation: `gone_at` and `expired_in_file`

The log shows a ban being made, not a line removed from `Bans.cfg` afterwards. For a **panel-hosted** (`container`) server `worker-config-sync` therefore reads `Bans.cfg` through the bridge (`file_read`, read-only) every minute (`BANS_CFG_OBSERVE_INTERVAL_MS`, default 60 s) and stores **what changed** as a `bans_cfg.changed` event (`server_id` set, actor `system` / `config-sync`, stored in `events` only, never published). The first read of a server is a `baseline` that lists every line; later events carry the lines `added` and `removed` (a line is its id and unix expiry, so a changed expiry is one removed and one added line; blank lines, comments and duplicates do not count). No table and no migration: folding a server's events in time order (`loadBansCfgObservation` in `@squad/db`, used by the worker to know the previous read and by the API) yields the lines the file holds now and when each was first seen and first missed. `events` keeps 24 months by default.

For each ledger ban delivered through `Bans.cfg` (`enforced_via = bans_cfg`) on a panel-hosted server, matched on the player's SteamID64, EOS id or recorded `context.target`:

| Field | Meaning |
|---|---|
| `line_in_file` | A line of the player is in the file as of the last read. |
| `gone_at` | The time of the **first read that missed a line the panel had seen before**, counting only lines that vanished after the ban was issued; `null` while a line is in the file. It is when the panel noticed, up to one interval after the edit, not the moment of the edit. The state becomes `ledger_only` (the game may keep the ban in memory until the next match start, but nothing in the file backs it). A line that comes back clears it. |
| `expired_in_file` | A line is in the file but every such line has a past, non-zero expiry while the ledger still has the ban in force; the state is `expired_in_file`. |

All three are `null` (shown as «неизвестно» in the UI) for an **external** server (`file_observation: 'none'`: the panel does not read files it has no bridge to; reading them over SFTP is a separate security decision, phase 5), for a **panel-hosted server not yet observed** (`file_observed_since: null`), for a ban held by the remote list (it has no line by design) and for an `unmanaged` entry. Not built: an `unmanaged` entry for a line nobody explains (it still comes from the log only), and the same observation for `Admins.cfg` outside the managed segment.

A missing `Bans.cfg` (a server that is not installed yet) and a bridge failure record nothing, so a briefly unavailable file never reads as «every ban lifted». A restart of the worker loses nothing (the previous read is derived from the stored events); two worker instances racing on one change store the same fact twice, which the fold tolerates. The panel's own writes (an unban removing a line, a restore) are recorded like any other change; the ledger ban is reverted then and no longer listed.

### Stale-fetch warning (S6 mitigation)

A match start whose list fetch fails makes the game load 0 bans ([S6](#panel-driven-checks-on-training-2026-10-21)), so the panel warns when a server's game missed the list fetch of its latest match start. It detects and warns; **it changes nothing about enforcement** (ban delivery, `AdminKick`, the published list and the per-ban `state` are untouched).

The check applies to a server that is not deleted and is `running`, with an active ban token bound to it that the game has fetched at least once (`last_fetched_at` is written only for a fetch from the server's own address). A server that never fetched is outside it: its bans still go to `Bans.cfg`.

**The rule.** The fetch is compared with the server's newest match start (`matches.started_at`), not with a cadence. It is *overdue* when both hold:

- `last_fetched_at < latest start - 5 min` (the fetch slack): no fetch belongs to that start, and
- `now - latest start > 5 min` (the grace): the fetch had time to arrive.

It is *stale* (the verdict the UI and the alert use) when it is overdue **and** at least one in-force panel ban lives only in the published list (`moderation_actions.context.enforced_via = 'remote_list'`, not reverted, permanent or not yet expired, the same `isBanInForce` rule as the published list). A server whose bans are all in `Bans.cfg` loses nothing to a failed fetch and is neither shown a banner nor alerted.

Why these numbers: the game fetches the list as the match starts: on Training the S6 failed fetch (`ConnectionError`, `Loaded 0 Unique Bans`) was logged in the same second as the `AdminRestartMatch` that started the match (14:27:32), and the successful fetches of S3 and E8 (`Remote Ban List: <url> Received`, `Loaded N Unique Bans`) came with the restart as well, so a healthy fetch reaches the panel within seconds and a 5 minute grace is generous. The slack exists because `matches.started_at` is the later `Bringing World ... up for play` log line: the game reads its config files, the list among them, while the next map loads (about 30 seconds on Training), so a healthy fetch can precede the recorded start. Both values are constants in `packages/db/src/remote-lists.ts` (`BAN_LIST_FETCH_GRACE_MS`, `BAN_LIST_FETCH_SLACK_MS`); they were set from the Training measurements above, not from production match data (production is never probed for evidence).

What it guarantees: one failed fetch is flagged about 5 minutes into the match it affects, whatever the match length (the earlier cadence window of twice the median match gap missed this: with 45 minute matches and one failed fetch the last fetch looked fresh for 100 minutes, and the next successful fetch hid it for good), and a persistent outage is flagged no later than one match after the last good fetch.

When no fetch is due the check stays quiet (`overdue: false`):

- **No match started recently.** A newest start older than 3 hours (`BAN_LIST_PULL_WINDOW_MS`, also the point where a server stops counting as *pulling*, see `resolveBanEnforcement`) means the server was stopped or is updating. An external server is always `running` in the panel, so a stopped one would otherwise be flagged forever.
- **No match data at all** (no log source, as for most external servers). The panel cannot know when a fetch is due, so it gives no verdict. This is the documented fallback and its cost: such a server is not covered by this warning. The 3 hour pulling window still returns new bans to `Bans.cfg` once the list stops being fetched.

- **API.** `GET /api/v1/servers/:id/bans/effective` carries `stale_fetch`: `null` when the check does not apply, otherwise `{ stale, overdue, last_fetched_at, age_seconds, latest_match_started_at, list_only_bans }` (`latest_match_started_at` is `null` without match data, `list_only_bans` counts the in-force bans held only by the list). `stale: false` means it applies and there is nothing to warn about: the latest start was fetched, no fetch is due, or no ban depends on the list (`overdue: true` with `list_only_bans: 0`).
- **UI.** On the server's **Настройки** page the «Действующие баны» section shows a warning when `stale` is true and the table holds at least one list-held ban: the game did not fetch the list at the latest match start, and bans held only by the panel's list may not be enforced in this match (with the number of list-held bans). Without a list-held ban nothing is shown.
- **Alert.** `worker-scheduler` checks every five minutes and writes one `alert_events` row per enabled `custom` alert rule with `eventKind = remotelist.stale_fetch` (create it in **Настройки → Оповещения**; the severity is the rule's, default `warning`), the same rule-driven pattern as `bansync.failed`: no rule, no alert, and no new table. Payload: `server_id`, `server_name`, `last_fetched_at`, `age_seconds`, `latest_match_started_at`, `list_only_bans`. Only a stale server (see the rule) alerts. One alert per stale episode: the episode is identified by `last_fetched_at`, so the five-minute ticks do not repeat it, and a new fetch that goes stale again alerts again. Like `bansync.failed` it is not published on the live bus and not delivered through email or web push.

What to do on the warning: check that the list URL answers from the game server (the tunnel or reverse proxy, the panel being up) and wait for the next match start; the join-time kick (above) is the safety net for a banned player who reconnects. Not done by this mitigation: serving the list from an endpoint independent of the panel app, and a hybrid that also writes hard bans to `Bans.cfg` (the options listed in #196).

### Adopting an unmanaged ban

`POST /api/v1/servers/:id/bans/adopt` with `{ observation_event_id, reason }` (permission `mod:ban_perm` and Squad `ban`; audit action `moderation.adopt_ban`, target = the player; UI: «Принять в журнал» on an `unmanaged` row) writes one `ban` row into the ledger from the log line. It sends no RCON command and touches no game file: the game already enforces the ban. The row records `enforced_via = 'bans_cfg'` (the game wrote the line), the expiry the game logged (`context.expires_at`, `ban_length` = the logged interval), `context.source = 'adopted'`, `context.adopted_from` (`admin_label`, `source`, `interval`) and `context.game_observed_event_id`, which also takes the entry out of the `unmanaged` list. From then on it is an ordinary panel ban: it shows on the player card, can be reverted (the revert removes the `Banned:` line from `Bans.cfg` of a panel-hosted server, `409 external_server_unban_unsupported` on an external one) and **is published in the ban list** the servers pull (every server for an unbound token, only this server for a token bound to it). Adoption is therefore the one place where an in-game ban starts to be enforced elsewhere, which is why it needs the permanent-ban permission and an explicit confirmation in the UI.

Refusals: `404 unmanaged_ban_not_found` (unknown, lapsed, undone by an unban, or another server's event), `409 already_adopted`, `409 player_unknown` (the panel has no player row for the logged ids; adoption never creates players, like log-ingest), `409 ledger_ban_exists` (the player already has a ban in force on this server in the ledger; the log-ingest link, same server and within two minutes of the log line, handles the panel's own bans). A double submit creates one row (advisory lock plus recheck). «Принять и снять» in the UI is adoption followed by the ordinary revert (`mod:unban` too); if the revert is refused, the ban stays adopted and the UI says so.

Never done by this phase: a ledger row is not deleted or reverted because a log line or a file line is missing, and no observation is linked by guessing: the only automatic link is log-ingest's (same server, either id of the player, within two minutes of the log line).

## Effective admins of a server

`GET /api/v1/servers/:id/admins/effective` (`admin_group:view`; UI: the server's **Настройки** page, section «Действующие админы») shows the admins the server is meant to enforce, read-only, from the panel's own data and with no table of its own: the same roles, assignments and clan-priority members that `config-sync` writes and the `admins.cfg` list serves (`snapshotRolesAndAdmins`, `buildManagedSegmentBody`), plus the fetch times of the admin-list tokens bound to the server. It reads no game file and sends no RCON command.

- `delivery`: `remote_list` (the server's `admins_via_remote_list` switch is on **and** it was seen pulling the list within 10 minutes: config-sync leaves `Admins.cfg` alone), `file` (a container server where config-sync writes the managed block, the default, whether or not it also pulls the list) or `none` (an external server that does not pull: nothing delivers these entries). `admins_via_remote_list` and `pull { token_count, last_fetched_at, pulling }` are returned beside it, so the UI can warn when the switch is on and the server is not pulling (the panel then keeps writing the file).
- `groups_count` and `admins_count` are the number of `Group=` and `Admin=` lines of the list the panel serves; they are what the game's `Loaded N Unique Admins from Remote List` line is compared with (the Phase 1 Training check; the game may count fewer when one id stands in two groups).
- Every role is a `groups[]` entry and every assignment an `admins[]` entry with the player's identity, the group's permissions, the comment and `in_list`. An entry the list leaves out says why in `skip_reason`: `no_permissions` (the role has no Squad permission), `unsafe_role_name` (the name contains `:`, `,`, `/` or a control character), `role_not_listed` (the player's role is one of those) and `no_eos_id` (the player holds a role but has no EOS id, and the list is EOS-keyed). Clan-priority members appear under the `ClanPriority` group with `source = clan_priority`.

What it cannot know: `Admin=` lines a hand edit or another tool put into `Admins.cfg` outside the panel's block, and the admins of a remote list the panel does not serve. The switch stays opt-in and **off by default**; the UI says that what the game does with its admins when the list fetch fails was not measured (for bans it was: [S6](#panel-driven-checks-on-training-2026-10-21)), so keep it off for a server whose RNSquadJS sidecar reads only the local `Admins.cfg`.

## One rule for "ban in force"

A ledger ban never gets a `reverted_at` when it runs out, so every reader applies the same function, `isBanInForce(context, createdAt, now)` of `@squad/shared-config` (`ban-length.ts`): the ban is permanent, or `context.expires_at` (when the row has that key) or else `context.ban_length` + `created_at` lies in the future; a damaged `expires_at` counts as permanent. It is used by the published lists (`buildBanlistEntries`, and its SQL prefilter in `loadPublishableBanRows` mirrors it), the unban, the bans drift report, the player-card active-ban list and summary (`loadModerationBanStates`), the history flag `in_force`, the alt-ban warnings and the alt-evasion signal in `worker-log-ingest`, the external-ban duplicate check, the join-time kick and the effective-bans view. ban-sync reads external feeds, not the ledger, and the web reads `in_force` from the API, so neither has a rule of its own.

## Seeing what the game applies

A remote ban never reaches `Bans.cfg`, and `config-sync` reads that file only on panel-hosted servers ([above](#banscfg-observation-gone_at-and-expired_in_file)), so `worker-log-ingest` reads the game's own log for the rest ([flows](../components/workers/log-ingest/flows.md#ban-observations-196)):

- `LogSquad: ADMIN COMMAND: ... Banned player ...` becomes a `ban.observed` event for every `AdminBan`, whoever sent it. A ban the panel issued is tied to its `moderation_actions` row (`context.game_observed_event_id`, `context.game_observed_at`), which also confirms the game applied it; no second ban row is created. A ban the panel did not issue (an in-game admin, another tool) stays an observation and is never published in the remote list unless an operator [adopts it](#adopting-an-unmanaged-ban).
- `LogGameMode: Unable to PreLogin Player ... banned from server.` becomes a `ban.join_refused` event for a join the game refused because of a ban. It was captured for a ban held in `Bans.cfg` (an `AdminBan` of an EOS-keyed player, [verified](#what-the-game-does-with-a-connected-player-training-experiments-2026-10-20)) and for a ban that came only from the panel's remote list ([S4](#panel-driven-checks-on-training-2026-10-21)). The refused player never connects, so the join-time kick (`handleExternalBanConnect`) does not run for that attempt; it still runs for every player who does connect.

Both appear in the events journal (kinds «Бан зафиксирован в логе игры» and «Вход забаненного отклонён игрой»). A ban that no one tries to join with leaves no `PreLogin` line, and a remote-list ban itself is logged only as the fetch receipt `Loaded N Unique Bans`, with no `ADMIN COMMAND` line, so the lists the panel publishes stay the record of what it asked the game to enforce. The ban shape of an in-game admin was not captured yet.

## Limits to know

- A new ban reaches the game at the **next match start**: `AdminReloadServerConfig` re-fetches the admin list but not the ban lists (tested on Training). At that match start the game itself kicks a connected player whose id is in a remote list (`Kicking player: <name> ; Reason = `, empty reason, about 30 s after the list load; tested on Training with one player). Until then the list does nothing, so kick the player right away (RCON `AdminKick`) if the ban must act at once, and keep the kick-on-join enforcement of `worker-log-ingest` for players who connect between a ban and the next list load.
- **An unreachable list lifts its bans.** When the URL answered 404, an empty body or too slowly at a match start, the game logged `Loaded 0 Unique Bans from Remote List` (tested on Training). Plan for the panel being down at a match start: the join-time enforcement above is the intended safety net (not exercised in S6: Training has no log source), and the list should be served from the most available endpoint you have. Removing the URL (or the entry) is a complete unban at the next match start (tested: after the URL was removed and a match restarted the list loaded 0 bans and the player joined). A *failed* fetch does the same to bans already in memory: with the panel's list loaded and its ban in force, a match start whose fetch failed (`ConnectionError`) loaded 0 bans and the banned player joined ([S6](#panel-driven-checks-on-training-2026-10-21)). Every ban that lives only in the panel's list is lifted for that match, so keep the list endpoint as available as the game server itself and watch `last_fetched_at` of each token against the last match start.
- The admin list is read about every 5 minutes; a group name with a space or a `#` and an EOS-id admin were counted as loaded (4 of 4), but whether their permissions resolve was not checked. The panel only emits group names without spaces or `#`.
- RNSquadJS reads only the local `Admins.cfg`. A server with the sidecar keeps the config-sync segment (leave `admins_via_remote_list` off) until the sidecar can read the remote list.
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

**Still open after the connected-player run and the panel-driven checks** (see the next sections for what they settled)

- E1: the line the game writes for an `AdminBan` of an in-game admin (the Steam-target form and the form the panel's RCON ban produces are verified); E3: whether the next ban rewrites the whole file from memory (resurrecting a line removed by hand) or appends, which also decides whether a rename-replace of the file loses a later append.
- E4 on the join side: whether an expired line still refuses a join. The `Bans.cfg` drift controls of #200 on a panel-hosted server (an external server's configs are read-only in the panel, so Training cannot exercise them).

**Consequences for the panel**

- `AdminReloadServerConfig` after a `Bans.cfg` write does not apply the change. The effect comes at the next match start, where the game drops the in-memory ban of a removed line (verified on Training with a connected player, no server restart). The `unbanned_in_game: true` answer of the revert route and the `reload.applied` flag of a `Bans.cfg` write are weaker than their names suggest.
- A ban made by the game from `AdminBan` is enforced by EOS id and is lifted by removing every `Bans.cfg` line of that id and waiting for the next match start; do not tell the operator the player is free earlier.
- Do not use `AdminEndMatch` to trigger a match start on an empty server: Training stayed in `Match ended` with no map change for minutes. `AdminRestartMatch` starts a match at once.
- Tooling that must observe a ban has the `ADMIN COMMAND` line of `AdminBan` and the `PreLogin` line of a refused join; nothing in the log shows a hand edit.

Rollback of these experiments: `Bans.cfg` and `RemoteBanListHosts.cfg` were restored from `cp -a` backups (identical `sha256`, inode and mtime), the service was restarted once to drop any in-memory state, and the helper scripts were removed from the host.

## What the game does with a connected player (Training experiments, 2026-10-20)

Run on the Training server only (game v10.6.2) with one connected test player. Times are UTC, taken from the Training `SquadGame.log`; ids are masked as `<EOS>` and `<STEAM64>`. Issue references: #172, #196-#200.

**Verified**

| Question | Observation |
|---|---|
| E-EOS: is a `Bans.cfg` ban enforced by EOS id? | **Yes.** After RCON `AdminBan <STEAM64> 10m <reason>` the player was kicked at once (`Kicking player ... Reason = Banned from the server for 0 Day(s). Admin Reason: <reason>`) and `Bans.cfg` got `N/A Banned:<EOS>:<unix> //<reason>` (an EOS-keyed line for a Steam target). The next joins were refused with `LogGameMode: Unable to PreLogin Player <EOS> due to Unable to join, banned from server., ...` and `LogNet: PreLogin failure: Unable to join, banned from server.`; the client showed `Забанен на сервере за 0 Day(s). Причина администратора: <reason>`. The "0 Day(s)" wording is the game's, for a 10-minute ban. |
| E1 (Steam target): which line does `AdminBan` write? | An EOS line, `N/A Banned:<EOS>:<unix> //<reason>`, same shape as the lines the game wrote on its own (Teamkill kicks). |
| E1 (reload): does removing the line and `AdminReloadServerConfig` lift an active ban? | **No.** With a 1h ban active the line was removed and `AdminReloadServerConfig` run at 20:30:11; the join at 20:31:20 was still refused (`Unable to PreLogin ...`). |
| E2: does the match-start read drop the in-memory ban? | **Yes.** After `AdminRestartMatch` at 20:31:27 (`ProcessServerTravel ?Restart`) the next login at 20:36:19 got `Join succeeded: <name>` at 20:36:26, with no server restart. A removed `Bans.cfg` line is lifted at the next match start. Only that one match start lay between the refused and the accepted join, but the login came about five minutes after it, so the exact moment of the drop within that window was not isolated. |
| E8 / RL-5: what happens to a connected player whose id is in a remote list? | A test list URL (bare `<EOS>:0 //reason`) was appended to Training's `RemoteBanListHosts.cfg` and `AdminRestartMatch` run with the player connected: `Loaded 1 Unique Bans from Remote List: <url>` at 20:37:03, then `LogOnlineGame: Display: Kicking player: <name> ; Reason = ` (empty reason) at 20:37:32, about 30 s later, when the match had finished loading. The game kicks the connected player itself; the panel's own kick is not needed for that case. |
| E8: unban latency of a remote list | With the URL removed and another `AdminRestartMatch`, the list loaded 0 bans and the player joined again: an unban by removing the entry is complete at the next match start. |
| #172: what do the three squad actions answer? | By RCON, on an otherwise empty server (what the panel sends; the panel was not connected to Training, so the panel path itself is not verified): `AdminRemovePlayerFromSquadById 0` replies `Player <name> was removed from squad` and `ListPlayers` shows `Squad ID: N/A`; `AdminForceTeamChangeById 0` replies `Forced team change for player 0. [...]` and `ListPlayers` shows Team 1 -> Team 2, no squad and a new role; `AdminDisbandSquad 1 1` replies `Remote admin disbanded squad 1 on team 1, named "Squad 1"` and the member shows `Squad ID: N/A`; `AdminDisbandSquad 2 1` on a team without that squad replies `Error: Indexed Squad not found`. The team argument of `AdminDisbandSquad` must be the squad's actual team (the player had moved back to team 1 by then). |

**Not measured in this run** (the first and last items were settled on 2026-10-21, see [the panel-driven checks](#panel-driven-checks-on-training-2026-10-21))

- Whether a remote-list ban produces the `Unable to PreLogin` refusal on a fresh join: the player was kicked at match start and re-joined only after the list was emptied.
- E1 for an in-game admin; E3 (append or rewrite); E4 on the join side; whether a repeated `AdminForceTeamChangeById` flips the player back; the panel-to-game path of the squad actions.

**Consequences for the panel**

- The `Bans.cfg` unban of the panel is real but late: removing the line is the whole unban, and the game applies it at the next match start without a restart. The wording of the player-card notice («Бан снят в панели, игра применит это при старте матча») is accurate.
- A remote-list ban on a connected player needs no separate kick from the panel after the next match start; before it, only an RCON kick removes the player.
- The `PreLogin` line is the observable proof of a ban refusing a join, for an EOS-keyed `Bans.cfg` line and for a remote-list ban (S4 below); `ban.join_refused` is therefore real for both.

Rollback of these experiments: Training's `Bans.cfg` and `RemoteBanListHosts.cfg` were restored to their original `sha256` (prefixes `3614620e` and `91d650cb`), the test list server was stopped, and the helper scripts and backup copies were deleted.

## Panel-driven checks on Training (2026-10-21)

The earlier sections drove the game by RCON and by hand-edited files. These checks drove it through the panel itself: a throwaway local panel instance (API and `worker-rcon` only) with Training registered as an **external** server, the owner's session cookie, and one consenting test player. Times are UTC from the Training `SquadGame.log`; ids are masked as `<EOS>` and `<STEAM64>`; the list URL is not reproduced. Issue references: #172, #196-#200.

**Verified**

| Check | Observation |
|---|---|
| S5 squad actions through the API | `POST /api/v1/servers/:id/players/:eos/team-change` `{from_team_id}` answered 200 `{ok:true, response:'Forced team change for player 0. [Online IDs= ...] <name>'}`; the roster showed the player flip team 1 -> 2 with `squad_id` null. `POST .../players/:eos/remove-from-squad` `{from_team_id, from_squad_id}` answered 200 with `Player <name> was removed from squad` and the roster `squad_id` null. `POST .../squads/:team/:squad/disband` `{expected_name, expected_creator_eos_id}` answered 200 with `Remote admin disbanded squad 1 on team 2, named "Squad 1"`; the `response` text contains that line **twice**. `ListSquads` and the roster then showed no squad. Negatives from the same harness: a bearer API token gets 403 `forbidden` (the squad actions need a session), an unknown EOS id 404 `player_not_in_roster`, an unknown squad 404 `squad_not_found`, a stale `from_team_id` 409 `team_changed`. |
| S1 panel ban | `POST /api/v1/players/:id/moderation-actions` (`action_type` `ban`, `ban_length` 2h, external server, RCON path) answered 200. Game log, 14:22:39: `Kicking player: <name> ; Reason = Banned from the server for 0 Day(s). Admin Reason: local-panel S1.` and `ADMIN COMMAND: N/A Banned player 0. [Online IDs= EOS: <EOS> steam: <STEAM64>] <name> for interval 2h from RCON`. `Bans.cfg` gained `N/A Banned:<EOS>:<unix> //local-panel S1` (EOS only, no SteamID64). The ledger listed the ban active with `expires_at` and `context.rcon_reply`. |
| S2a panel unban of that ban | 409 `external_server_unban_unsupported`. The ledger row stayed active, the `Bans.cfg` line was still there and the game still refused the player: the external-server guard of #199 (option A) does what it says. |
| S3 the panel's own list | With the line removed from `Bans.cfg` and `AdminRestartMatch` (14:23:02) the player re-joined at 14:24:16 (`Join succeeded`; the local-file ban was dropped at match start, E2 again) while the ledger ban stayed active. A token was then created with `POST /api/v1/remote-lists/tokens`, its URL appended to Training's `RemoteBanListHosts.cfg`, and `AdminRestartMatch` run: 14:25:38 `Remote Ban List: <url> Received` and `Loaded 2 Unique Bans from Remote List: <url>` (the player's SteamID64 line and EOS line), token `last_fetched_at` 2026-10-21T14:25:38Z. At 14:26:08 `LogOnlineGame: Display: Kicking player: <name> ; Reason = ` (empty reason) and the connection closed: the game kicked the connected player 30 s after the list load. The list the panel publishes (`formatRemoteBanList`, EOS line included) is accepted and enforced by the real game. |
| S4 fresh join with the list loaded | 14:27:15 `Unable to PreLogin Player <EOS> due to Unable to join, banned from server.` and `PreLogin failure`: a remote-list ban is refused at join exactly like a `Bans.cfg` ban. |
| S6 failed fetch | With the tunnel closed (a request from the host got no answer) `AdminRestartMatch` at 14:27:32 logged `LogHttp: Warning: GET <url> completed with reason 'ConnectionError'` and `Loaded 0 Unique Bans from Remote List: <url>`. The player joined at 14:33:23. A fetch that fails at a match start lifts every ban that came from the panel's list for that match. |
| S7 ledger-only unban | `acknowledge_ledger_only: true` answered 200 with `ledger_only_reason: 'acknowledged'` and `unbanned_in_game: null`; the player's active bans were empty afterwards. |

**Not verified**

- Ban observations in `worker-log-ingest` (`ban.observed`, `ban.join_refused`): Training has no SSH log source, because adding one needs a public key in a host account's `authorized_keys`, a change on the production host that has not been approved. The lines above are the input those parsers read; the parsers themselves were not run against the live feed.
- `AdminRestartMatch` or a map change through the panel: the worker allowlist has no such command, and the layers table did not contain the current layer.
- The shape of a ban typed by an in-game admin.
- A real unban through the panel on a server that is **not** external (the `Bans.cfg` line removal and its write), and the `Bans.cfg` drift controls, which an external server refuses.
- A second `AdminForceTeamChangeById` (flip-back) and the maximum squad index.

**Consequences for the panel**

- A panel downtime or an unreachable URL at a match start silently unbans everyone who is banned only through the list, until the next match start with a successful fetch. This is the one operational hazard of publishing bans by URL. Mitigations to evaluate in #196 (not decided): alert when a token's `last_fetched_at` is older than the last match start; serve the public endpoint from something independent of the panel application; and a hybrid in which hard bans are also kept in `Bans.cfg`, which the owner currently does not want the panel to write.
- The panel's RCON ban on an external server leaves a `Bans.cfg` line the panel cannot remove; the unban guard (409) and the audited ledger-only path (S7) are the whole story there, and the game keeps refusing the player until the line is removed on the host and a match starts (S2a, then E2).
- The three squad-action routes work end to end against the real game, and their replies are the game's own wording; the [API docs](../components/api/api.md#squad-actions) quote them.

Rollback of these checks: Training's `Bans.cfg` and `RemoteBanListHosts.cfg` were restored with matching `sha256`, the list tokens were revoked, the reverse tunnel was closed, and the throwaway panel instance and its database were deleted. No production or third-party server was touched.

See also: [config-sync](../components/workers/config-sync/README.md), [API](../components/api/api.md), [route reference](../components/api/route-reference.md).
