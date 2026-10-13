# Data Model

The worker owns no tables; it reads and writes only `players` ([schema](../../../../packages/db/src/schema/players.ts)).

## Candidate selection

```sql
SELECT id, steam_id64 FROM players
WHERE steam_id64 IS NOT NULL
  AND (steam_checked_at IS NULL OR steam_checked_at <= <now - 7 days>)
ORDER BY steam_checked_at ASC NULLS FIRST
LIMIT 100
```

Served by the partial index `players_steam_checked_at_idx` on `(steam_checked_at NULLS FIRST) WHERE steam_id64 IS NOT NULL`.

## Writes

A complete snapshot is one `UPDATE players ... WHERE id = <player id>` setting `avatar_url`, `persona_name`, `profile_visibility` (1 private, 3 public), `steam_account_created_at` (from `timecreated`; NULL on private profiles), `vac_banned`, `vac_ban_count`, `game_ban_count`, `days_since_last_ban` (NULL unless a ban count is above 0), `owns_squad` (NULL when the library is private or hidden), `steam_playtime_minutes` and `steam_checked_at`. NULL means Steam did not say, never "false" or zero.

For an incomplete player only `steam_checked_at` is set; other columns keep their values.

Redis holds only the caches and heartbeat listed in [api.md](api.md); no durable state.
