# Troubleshooting

## Heartbeat says `disabled`

Set `STEAM_API_KEY` and restart the existing worker service; it begins refreshing on its first tick.

## Players remain stale

Check `steam_refresh.run_partial` and `steam_refresh.run_failed` diagnostics. Profile columns are written only when profile, ban and ownership responses are all available (a private library is a valid response, stored as unknown). Missing profile or ban data, or a row the database rejects, advances only `steam_checked_at` and waits for the seven-day cutoff; a failed ownership lookup is retried after about an hour; `run_failed` changes nothing and is retried next tick.

## Steam quota or latency is high

Requests are bounded to 100 accounts (profiles, bans) and four concurrent ownership calls. Raise `STEAM_REFRESH_INTERVAL_MS` if the key has stricter limits.
