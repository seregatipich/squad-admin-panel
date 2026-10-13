# worker-discord

Relays Squad server events to Discord via webhooks, syncs the panel's roles into a Discord guild, and keeps a status channel plus a few read-only slash commands live. Three loops run in one process ([flows.md](flows.md)):

- **notify**: consumes the shared per-server event streams and delivers enabled Discord webhook templates. `seed.call_sent` and `server.seeding_started` map to the editable `seed_needed` template, with a Steam join link when the event carries one.
- **role sync**: drives every linked player's guild roles from `players.role_id` through `discord_role_mappings`, reacting to `discord:role-sync` requests from the API and repairing drift hourly. The panel is the source of truth, but only over the Discord roles an enabled mapping names.
- **status channel**: every tick (default 10 min) renames each server's configured channel to a live `map_players x queue_admins` summary from worker-rcon's cached status/roster, within Discord's two-renames-per-ten-minutes budget. The same loop registers the read-only slash commands (`/status`, `/player`, `/online-admins`) once `DISCORD_APPLICATION_ID` is set; the API answers them (`apps/api/src/routes/discord-interactions.ts`), not this worker.

Without `DATABASE_URL`/`APP_ENCRYPTION_KEY` the worker stays in heartbeat-only idle mode and all loops are disabled rather than crash-looping. Role sync and the status channel also idle until an operator stores a guild id and bot token on the `discord_integration` row (the shared `loadDiscordBotContext` gate).

## Code location

`apps/workers/src/discord/`: `index.ts` (heartbeat and all loops), `consume.ts` (notify consumer group), `sender.ts` (embed rendering, webhook POST), `mapping.ts` (event type to Discord event type), `role-sync.ts` (derivation, reconcile, `loadDiscordBotContext`), `role-sync-consume.ts` (`discord:role-sync` group, status publishing), `status-channel.ts` (rename tick and budget), `status-channel-loop.ts` (tick driver, slash-command registration), `command-registration.ts`, `discord-rest.ts` (raw-`fetch` REST calls).

Related: [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md).
