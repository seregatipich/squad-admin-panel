-- worker-rcon write-path audit: `player_name_history_last_seen_at_idx` on
-- `last_seen_at` alone serves no query. Every reader filters by `player_id`
-- (the account and player-detail name history, vote and report name matching,
-- alt candidates) or by `name_normalized`, and orders the few rows it finds;
-- nothing sorts or ranges the whole table by `last_seen_at`. The index only
-- made every refresh of a name's `last_seen_at` a non-HOT update.
--
-- Safe for the previous release: no query depends on an index by name, so the
-- release before this one keeps running against the schema without it.
DROP INDEX IF EXISTS "player_name_history_last_seen_at_idx";
