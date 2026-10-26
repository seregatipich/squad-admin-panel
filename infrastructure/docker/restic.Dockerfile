# Restic backup image (INFRA-8).
# Extends djmaze/resticker (mazzolino/restic) with the CLI tools its
# PRE_COMMANDS need: pg_dump/pg_restore (postgresql18-client) produce and
# restore the logical Postgres dump, and redis-cli (redis) fetches the Redis
# RDB. The base image (release 1.8.2, pinned by digest — it sees the database
# password and every dump) is Alpine 3.22, whose main repo stops at
# postgresql17-client; pg_dump must be at least the server's major version, so
# postgresql18-client comes from the Alpine 3.23 main repo (it installs without
# touching musl or openssl). redis resolves from the base repo.
# infrastructure/docker/backup-check.sh is installed as `backup-check`. See the
# `backup` service of infrastructure/docker/compose.yml and
# infrastructure/docker/compose.stand.yml, and infrastructure/operations/restore.sh.
FROM mazzolino/restic:1.8.2@sha256:685293a0bc77eb054b74b207561e7d2eda6cfc910984c5a93db8f253055118e2
# panel.preserve=true keeps docker_prune (`docker system prune -a --filter
# label!=panel.preserve=true`) from deleting this image while it is unused.
LABEL panel.preserve=true panel.kind=restic
RUN apk add --no-cache redis \
 && apk add --no-cache --repository=https://dl-cdn.alpinelinux.org/alpine/v3.23/main postgresql18-client
# Weekly integrity check, run after a successful backup (POST_COMMANDS_SUCCESS).
COPY infrastructure/docker/backup-check.sh /usr/local/bin/backup-check
RUN chmod 0755 /usr/local/bin/backup-check
