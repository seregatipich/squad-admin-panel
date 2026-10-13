# Postgres tuning

`docker/compose.yml` and `docker/compose.stand.yml` start Postgres with explicit memory and planner flags instead of the stock defaults; both take them from the `postgres` service of `docker/compose.base.yml`. The host has 15.5 GiB RAM and NVMe storage (`lsblk -d -o NAME,ROTA` reports `ROTA 0`); the container is capped at `mem_limit: 4g`.

| Flag | Value | Why |
|---|---|---|
| `max_connections` | `200` | The per-process pools (`DATABASE_POOL_MAX`) sum to about 134 connections (#1097). |
| `shared_buffers` | `1GB` | Default 128 MB; holds the hot part of `audit_log`, `players` and the indexes. |
| `effective_cache_size` | `3GB` | Planner hint only (no allocation): buffers plus the OS cache available inside the 4 GiB limit. |
| `work_mem` | `8MB` | Per sort/hash node, per connection. Default 4 MB spills the audit/players aggregates to disk. |
| `maintenance_work_mem` | `128MB` | Index builds, `VACUUM`; each of the 3 autovacuum workers may use it. |
| `random_page_cost` | `1.1` | NVMe: random reads cost almost the same as sequential ones, so index scans are chosen more often. |
| `checkpoint_completion_target` | `0.9` | Spreads checkpoint writes over the interval. |

## Memory budget

Worst case, with every pooled connection running one `work_mem`-sized node at once:

Per-table autovacuum thresholds (migration 0153) lower `autovacuum_vacuum_scale_factor` and `autovacuum_analyze_scale_factor` to 0.05 on the tables the workers rewrite continuously: `players`, `player_name_history`, `player_daily_presence`, `player_coplay`, `player_stat_periods`. They are table reloptions, not server settings; `bonus_transactions` is partitioned and keeps the defaults.

`1024 MB (shared_buffers) + 134 x 8 MB (work_mem) + 3 x 128 MB (autovacuum) = 2480 MB`, about 60% of the 4 GiB limit. A query with several sort/hash nodes multiplies its own share, and the OS page cache also counts against the cgroup but is reclaimable. `scripts/infra-contracts/compose-hardening.test.ts` fails when the flags change so that this sum exceeds 75% of `mem_limit`. Raise `mem_limit` before raising `work_mem` or `shared_buffers`.

## Measurements

Two throwaway `postgres:16-alpine` containers (4 GiB limit), one with the old command (`max_connections=200` only) and one with the flags above, seeded identically: 500k `audit_log`-shaped rows (274 MB with indexes) and 200k `players`-shaped rows. `pgbench -n -c 8 -j 4 -T 20`, one query script each:

| Workload | Old tps / latency | New tps / latency |
|---|---|---|
| Audit page (`id < N ORDER BY id DESC LIMIT 51`) plus capped count (`routes/audit.ts` shape) | 188.2 / 42.5 ms | 195.5 / 40.9 ms |
| `GROUP BY action_type, actor` over a 3-day window | 6.30 / 1271 ms | 8.32 / 961 ms |
| Players `ILIKE` list + count, `GROUP BY actor_player_id` over all audit rows | 2.19 / 3654 ms | 2.57 / 3110 ms |

`EXPLAIN (ANALYZE, BUFFERS)` of `SELECT actor_player_id, count(*) ... GROUP BY 1`: 9 batches and 23 MB of temp files with `work_mem=4MB` (default), 5 batches and 16 MB with 8 MB. The production audit list query is already index-driven (primary key scan plus a capped count), so it is neutral; the gain shows on aggregates, filters and cold data. The seeded data is synthetic and the old container started cold, so treat the numbers as direction, not a forecast.

## Applying and rolling back

The flags are `postgres -c` options, so they take effect when the container is recreated (a deploy does that); `shared_buffers` needs the restart. Verify with `docker compose exec postgres psql -U admin -c 'SHOW shared_buffers'`. To roll back, redeploy the previous sha (`gh workflow run deploy.yml --ref dev -f sha=<sha>`); no data or schema is affected.
