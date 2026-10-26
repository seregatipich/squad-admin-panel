# Postgres major-version upgrade (16 → 18)

How the stack moved from `postgres:16-alpine` to `postgres:18-alpine`, and the procedure to repeat for the next major. The data is carried over with a logical dump and restore; no in-place `pg_upgrade`. The panel is stopped for the duration (a few minutes for a database of the stand's size: 38 MB dump, about 8 s to dump and 23 s to restore).

## What changes in the stack

- **Data directory.** Official images from 18 on keep the cluster in `/var/lib/postgresql/<major>/docker` (`PGDATA`) and declare the volume at `/var/lib/postgresql`. The compose files therefore mount the data volume at `/var/lib/postgresql` (`postgres_data` in `infrastructure/docker/compose.yml`, `pgdata` in `infrastructure/docker/compose.stand.yml`). Mounting it at `/var/lib/postgresql/data` as before would put the cluster outside the volume. The image also **refuses to start when the mount already holds data of an older major** (`PG_VERSION` in its root), so the new major gets a **new volume** (`pgdata18` in `infrastructure/docker/compose.stand.yml`, `postgres18_data` bound to `${DATA_DIR}/postgres18` in `infrastructure/docker/compose.yml`) and the old one (`pgdata`, `${DATA_DIR}/postgres`) stays untouched until the first full nightly backup of the new cluster succeeds.
- **Backup image.** `pg_dump` must be at least the server's major version. `infrastructure/docker/restic.Dockerfile` installs `postgresql18-client` from the Alpine 3.23 main repository because the 3.22 base image stops at `postgresql17-client`.
- **CI and tests.** The `postgres` service of the `ci` jobs, `scripts/test-backup-restore.sh` and the tmpfs mount (`/var/lib/postgresql`) follow the same image.
- **Roles.** The cluster superuser `admin` and its password come from `POSTGRES_USER` / `POSTGRES_PASSWORD` on first start of an empty data directory. A dump of one database does not carry role passwords, which is why the new container initialises its own cluster and the dump is restored into it.

## Procedure

Run on the host, from the checkout the stack is deployed from.

1. **Stop everything that writes.** `docker stop` every container of the compose project except `postgres` and `redis`. Record row counts per table of the old cluster (`select count(*)` per table in `public`) to compare later.
2. **Dump.** `docker exec <postgres container> pg_dump -U admin -d admin -Fc > ~/backups/pre-upgrade-<UTC time>.dump`. Keep the file until the new cluster has passed a nightly backup.
3. **Prepare the new cluster in the new volume**, before the deploy. Create the volume with the compose labels (`docker volume create --label com.docker.compose.project=<project> --label com.docker.compose.volume=<volume> <project>_<volume>`), start a throwaway `postgres:<new major>` container on it (any `POSTGRES_PASSWORD`; the roles are replaced next), then:
   ```bash
   docker exec <old postgres> pg_dumpall -U admin --roles-only > roles.sql        # keeps the SCRAM verifiers: the password does not change
   docker exec -i <prep> psql -U admin -d postgres -q < roles.sql                 # "role admin already exists" is expected
   docker exec <prep> psql -U admin -d postgres -c 'DROP DATABASE admin WITH (FORCE)' -c 'CREATE DATABASE admin OWNER admin'
   docker exec -i <prep> pg_restore -U admin -d admin --exit-on-error < ~/backups/pre-upgrade-<UTC time>.dump
   ```
   Verify before going on: row counts per table equal the ones recorded in step 1, `audit_log` has the same row count and last id. Then `docker stop -t 60 <prep>` so the cluster is shut down cleanly.
4. **Deploy the change** that moves the image and the volume (merge to `dev`). The deploy recreates `postgres` on the new image and the new volume, which already holds the data, and starts the other services.
5. **Verify** worker heartbeats, `/api/v1/health` and the logs for connection errors; row counts again.
6. **Clean up** the old volume after one full nightly backup of the new cluster.

A problem found after step 6 is fixed forward on the new major; the dump from step 2 holds the data as of the cut.

## Local development volumes

A Postgres volume created by an earlier major does not start under the new image. Recreate it: `docker compose down -v && docker compose up -d postgres`, then `pnpm db:migrate`. To keep local data, `pg_dump -Fc` from the old container before switching and `pg_restore` into the new one.

See also [Migrations](migrations.md), [Deployment](deployment.md) and [Postgres tuning](postgres-tuning.md).
