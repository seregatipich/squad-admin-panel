# Remote lists: the panel as the source of the admin and ban lists

A Squad server can pull its admin list and its ban lists from a URL instead of reading them from `Admins.cfg` / `Bans.cfg`. The panel serves both lists, so for a server that points at them **the panel writes neither file**. It works the same for container servers and for external servers, because nothing is written to the game host.

Facts about the game side were read from a production server's configs and `SquadGame.log` (game v10.6.2, 2026-10-17); how they were gathered and what is still unproven is in issue #196.

## What the game does with the URLs

- `RemoteAdminListHosts.cfg`: one URL per line. The game re-fetches the admin list about every **5 minutes** while running; no reload is needed. Each fetch logs `Loaded N Unique Admins from Remote List: <url>`.
- `RemoteBanListHosts.cfg`: one URL per line. The game re-fetches ban lists at **every match start** and at server start, and logs `Loaded N Unique Bans from Remote List: <url>`. Remote bans live in the game's memory and are never written to `Bans.cfg`, so removing an entry from the list is a complete unban of that entry; it takes effect at the next match start.
- Both fetches are a plain GET of the URL. The game cannot send a header, so the credential is the `?token=` of the URL.

## Creating the URLs

`config:edit` is required. In the API (a settings page is not built yet):

```bash
curl -X POST -H "Authorization: Bearer $PANEL_API_TOKEN" -H 'Content-Type: application/json' \
     -d '{"kind":"admins","label":"Training server"}' \
     "$PANEL_PUBLIC_URL/api/v1/remote-lists/tokens"
```

The response carries the ready URL (`.../api/v1/public/remote-lists/admins.cfg?token=...`). It is shown **once**; only a hash is stored. Put it on its own line in the server's `RemoteAdminListHosts.cfg` (use `kind: "bans"` and `RemoteBanListHosts.cfg` for the ban list). A token opens exactly one kind, so one leaked URL does not expose the other list. Use one token per server so a single one can be revoked.

- `GET /api/v1/remote-lists/tokens` lists tokens with `last_fetched_at` (is the server really pulling it?) and `revoked_at`.
- `DELETE /api/v1/remote-lists/tokens/:id` revokes a token; the next fetch gets `404`.

## What is served

- `admins.cfg`: the `Group=` / `Admin=` lines the panel builds for the managed segment of `Admins.cfg` (same generator, `buildManagedSegmentBody`), so a role or assignment change reaches the server on the next 5-minute fetch.
- `bans.cfg`: every active panel ban that has a SteamID64, as `<steamid64>:<unix expiry> //reason` (`0` = permanent), the bare form Offworld's own global list uses. Expired and reverted bans are not listed. Bans of players known only by EOS id cannot be written in this form and are counted in a trailing `//` comment line. Whether the game accepts an EOS id in a remote list is not proven yet (issue #196, experiment E5).

Both bodies use CRLF line endings, send `ETag` and answer `304` to `If-None-Match`. The endpoint is rate-limited to 120 fetches per minute per IP and answers `503` if Redis is down. Every rejection (unknown, revoked, wrong list kind) is the same `404`.

## Limits to know

- A new ban reaches the game at the **next match start**. Kick the player right away (RCON `AdminKick`) or rely on the kick-on-join enforcement of `worker-log-ingest`; do not expect the list alone to remove a connected player.
- What the game does when the URL is unreachable at match start (keeps the last list or drops it) is not proven (issue #196, experiment E3). Do not remove local `Bans.cfg` entries on that assumption.
- RNSquadJS reads only the local `Admins.cfg`. A server with the sidecar keeps the config-sync segment until the sidecar can read the remote list.
- The URL is a credential: it ends up in the game's logs and config files. Keep the config file's permissions tight, revoke and recreate the token if the file leaks.

See also: [config-sync](../components/workers/config-sync/README.md), [API](../components/api/api.md), [route reference](../components/api/route-reference.md).
