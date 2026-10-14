# Postgres tuning

`docker/compose.yml` and `docker/compose.stand.yml` start Postgres with explicit memory and planner flags instead of the stock defaults; both take them from the `postgres` service of `docker/compose.base.yml`. The host has 15.5 GiB RAM and NVMe storage (`lsblk -d -o NAME,ROTA` reports `ROTA 0`); the container is capped at `mem_limit: 4g`.

| Flag | Value | Why |
|---|---|---|
| `max_connections` | `200` | The per-process pools (`DATABASE_POOL_MAX`) sum to about 134 connections. |
| `shared_buffers` | `1GB` | Default 128 MB; holds the hot part of `audit_log`, `players` and the indexes. |
| `effective_cache_size` | `3GB` | Planner hint only (no allocation): buffers plus the OS cache available inside the 4 GiB limit. |
| `work_mem` | `8MB` | Per sort/hash node, per connection. Default 4 MB spills the audit/players aggregates to disk. |
| `maintenance_work_mem` | `128MB` | Index builds, `VACUUM`; each of the 3 autovacuum workers may use it. |
| `random_page_cost` | `1.1` | NVMe: random reads cost almost the same as sequential ones, so index scans are chosen more often. |
| `checkpoint_completion_target` | `0.9` | Spreads checkpoint writes over the interval. |

## Memory budget

Worst case, with every pooled connection running one `work_mem`-sized node at once:

Per-table autovacuum thresholds (migration 0153) lower `autovacuum_vacuum_scale_factor` and `autovacuum_analyze_scale_factor` to 0.05 on the tables the workers rewrite continuously: `players`, `player_name_history`, `player_daily_presence`, `player_coplay`, `player_stat_periods`. They are table reloptions, not server settings; `bonus_transactions` is partitioned and keeps the defaults.

`1024 MB (shared_buffers) + 134 x 8 MB (work_mem) + 3 x 128 MB (autovacuum) = 2480 MB`, about 60% of the 4 GiB limit. A query with several sort/hash nodes multiplies its own share, and the OS page cache also counts against the cgroup but is reclaimable. `scripts/infra.test.ts` fails when the flags change so that this sum exceeds 75% of `mem_limit`. Raise `mem_limit` before raising `work_mem` or `shared_buffers`.

## Measurements

On two throwaway containers (500k `audit_log`-shaped and 200k `players`-shaped rows, `pgbench -c 8`), the flags left the index-driven audit page neutral (about 190 tps) and improved aggregates by 15-30% (a 3-day `GROUP BY` went from 1271 ms to 961 ms), mainly because `work_mem=8MB` halves the temp-file spill of `GROUP BY actor_player_id`. Synthetic data on a cold old container: direction, not a forecast.

## Applying and rolling back

The flags are `postgres -c` options, so they take effect when the container is recreated (a deploy does that); `shared_buffers` needs the restart. Verify with `docker compose exec postgres psql -U admin -c 'SHOW shared_buffers'`. To roll back, redeploy the previous sha (`gh workflow run deploy.yml --ref dev -f sha=<sha>`); no data or schema is affected.
