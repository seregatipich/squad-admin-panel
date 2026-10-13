# worker-discord — API surface

No HTTP surface. Contracts are Redis keys/streams and outbound Discord REST calls.

## Slash commands

Discord POSTs `/status`, `/player` and `/online-admins` invocations to the API (`POST /api/v1/integrations/discord/interactions`), not to this worker. The worker only registers the definitions (`command-registration.ts`, `PUT /applications/{id}/commands`, gated on `DISCORD_APPLICATION_ID`). The API route verifies the Ed25519 signature over `X-Signature-Timestamp` + body and rejects a timestamp more than 5 minutes off with `401 stale_timestamp`.

## Heartbeat `worker:heartbeat:discord`

Every 5 s, TTL 30 s, whenever `REDIS_URL` is set. With the notify and role-sync loops running, the beat is gated on their progress (`createProgressGate`): skipped while either has not completed an iteration for `tickStaleAfterMs(1 s)` (10 min 3 s, long enough for the rate-limited hourly reconcile), so a stuck loop lets the key expire and `worker.heartbeat_lost` fire. An empty stream counts as progress. The status-channel loop is not part of the gate; the degraded idle mode keeps beating.

`status` is `"sent=N failed=N rateLimited=N"` (the notify loop's running delivery counters).

## Outbound Discord REST (`discord-rest.ts`, `command-registration.ts`)

All calls use `Bot <token>` against `https://discord.com/api/v10`.

| Call | Route | Requires |
|---|---|---|
| Fetch a member's roles | `GET /guilds/{guild}/members/{user}` | none |
| Grant / revoke a role | `PUT` / `DELETE /guilds/{guild}/members/{user}/roles/{role}` | **Manage Roles**, bot above the role in the hierarchy |
| Rename a channel | `PATCH /channels/{id}` | **Manage Channels**; 2 updates / 10 min per channel |
| Register slash commands | `PUT /applications/{id}/commands` | `DISCORD_APPLICATION_ID`; `applications.commands` scope; once per boot |
