# Deployment

Single-host deployment model. The entire panel stack runs via `docker compose up -d` on one Linux machine. The Go host bridge runs outside Docker as a systemd service.

## Prerequisites

- Ubuntu 22.04 / 24.04 LTS or Debian 12.
- Docker Engine 24+ with Compose v2 (`docker compose version`); the dev stand deployed by `scripts/deploy-stand.sh` needs Engine 25+ (healthcheck `start_interval`).
- The Go version in `apps/bridge/go.mod` if building the bridge locally (binary can also be pre-built in CI).
- ~50 GB free disk for the `squad-depot` volume.
- `sudo` access on the host.

The `scripts/install-host-bridge.sh` script handles all one-time host setup. Run it before starting the stack. If `.env` already exists, the installer synchronizes `DATA_DIR` and `PANEL_GID` so compose bind mounts and bridge peer checks match the host.

## dev stand

The development stand (its origin is `vars.STAND_URL` of the `stand` environment) is not production:
every push to `dev` runs there within minutes, **without tests** — `ci` verifies
the code only once `dev` is fast-forwarded to `master` (see [`deploy.md`](../development/deploy.md)). A broken
stand is fixed forward on `dev` or rolled back (below).

[`docker/compose.stand.yml`](../../docker/compose.stand.yml) is a standalone compose file for
the host — it does not extend `docker/compose.yml`. It mirrors the same service
topology (api/web/caddy + all workers + bridge socket mount on `api`/workers that
need it), adapted to the stand host's Caddy DNS-01 Caddyfile and named-volume storage
instead of `${DATA_DIR}`-bind-mounted volumes for postgres/redis/caddy. `scripts/infra-contracts/compose-stand-parity.test.ts` compares the two files service by service
(same services, hardening, user, volumes and environment variable names, and the same worker behind
each shared image) and fails on any difference that is not listed in it as intended, so a change
to a worker in `docker/compose.yml` has to be made in `docker/compose.stand.yml` too. The host's secrets live in `.env.stand` (from
`.env.example`, `chmod 600`), which additionally needs `PANEL_GID` and `DATA_DIR`
set to match the host's `panel` group and the data tree created by
`install-host-bridge.sh`.

A push builds nothing on the stand host. The panel services run the images the deploy
workflow pushed to GHCR, pinned by digest; `scripts/deploy-stand.sh`
records them in `.release.env` next to the compose file (the release before it in
`.release.prev.env`). Every compose command on the host therefore reads both env
files, which needs Compose 2.17+ (the stand host runs 2.40; the deploy refuses an older
one before changing anything):

```bash
cd ~/apps/squad-admin-panel
docker compose --env-file .env.stand --env-file .release.env -f docker/compose.stand.yml ps
```

### How a push reaches the stand host

1. **Build.** [`deploy.yml`](../../.github/workflows/deploy.yml) builds
   the `api`, `web`, `workers` and `caddy` targets of
   [`docker/docker-bake.hcl`](../../docker/docker-bake.hcl) in parallel on GitHub-hosted runners
   and pushes them as `ghcr.io/seregatipich/squad-panel-<image>:<sha>`, with a
   registry layer cache in `…:buildcache`. Pushes that only touch Markdown or
   `docs/` do not deploy.
2. **Hand-over.** The `deploy` job (environment `stand`) resolves the four
   digests and runs one SSH command with a key that can do nothing else:

   ```bash
   ssh "$STAND_SSH_TARGET" \
     "deploy <40-hex sha> api=sha256:<digest> web=sha256:<digest> workers=sha256:<digest> caddy=sha256:<digest>"
   ```

3. **Entry.** sshd runs the key's forced command, `~/bin/panel-deploy` — the
   installed copy of [`scripts/deploy-entry.sh`](../../scripts/deploy-entry.sh).
   It refuses anything but exactly that request (exit 2, before git, rsync or
   Docker run), fetches the commit from the private repository over ssh with a read-only deploy key (`~/.ssh/panel_repo_deploy`) into
   `~/apps/squad-admin-panel-src` (`--depth=1`, detached), rsyncs it into
   `~/apps/squad-admin-panel` — leaving `.env*`, `.release*`, `data`, `.git`,
   `node_modules`, `.next` and `dist` alone on the host — and runs that commit's
   `scripts/deploy-stand.sh` with the images
   `ghcr.io/seregatipich/squad-panel-<image>@sha256:<digest>`.
4. **Deploy.** [`scripts/deploy-stand.sh`](../../scripts/deploy-stand.sh) compares
   the release with `.release.env` and touches only what differs:

   | Differs from the running release | What the deploy does |
   |---|---|
   | nothing — same image digests, migrations, Caddyfile, compose file and `.env.stand` | records the commit and exits before any Docker call |
   | an image digest | pulls that image, unless the host already has it |
   | `packages/db/drizzle` | `pg_dump -Fc` into `~/backups/panel-<UTC time>-<12-hex sha>.dump` (mode `0600`; the newest 5 are kept), then `compose run --rm -e MIGRATE_LOCK_TIMEOUT_MS=10000 migrator` (the migrator's `lock_timeout`, overridable through `MIGRATE_LOCK_TIMEOUT_MS` in the deploy environment); a failed dump or migration, including one that waited longer than the lock timeout behind a running transaction, stops the deploy before any app container is replaced |
   | `docker/Caddyfile.stand` | recreates `caddy` (compose sees the file's hash as `CADDYFILE_SHA`; the panel is unreachable for the few seconds it takes to restart) |
   | `docker/compose.stand.yml`, `.env.stand` | compose recreates the services whose configuration changed |

   It then runs `compose up -d --remove-orphans`, polls every recreated service
   each second until it is running and, where it has a healthcheck (`api`, `web`,
   `postgres`, `redis`), healthy — `HEALTH_TIMEOUT`, default 180 s; the
   `media-permissions` one-shot is skipped, since `up` already failed unless it
   exited successfully — probes
   `$STAND_URL/health` through Caddy on `127.0.0.1` until it
   answers with the expected version (the probe verifies Caddy's publicly issued
   certificate for the host name; it does not use `curl -k`), prints which services it recreated, moves
   `.release.env` to `.release.prev.env` and writes the new one, and removes panel
   images other than those of the running and the previous release. A deploy that
   fails at any step keeps `.release.env` untouched, so the next one redoes
   whatever is missing.

`/health` reports `APP_VERSION`: the commit that introduced the **running api
image**. A push that leaves the api image alone does not recreate the api just to
report a new SHA, so `/health` keeps the older commit; the workflow's external
check therefore only requires `status: "ok"`. The deploy log's last line names
both the deployed commit and the reported version.

The forced command is the only thing the deploy key can run, and it only accepts
a commit of this repository and image digests from the
`ghcr.io/seregatipich/squad-panel-*` repositories. The deploy script it starts
comes from that commit, so the key is still a secret of the `stand`
environment, whose deployment branch policy admits `dev` alone.

### Rollback

Redeploy an earlier commit from GitHub — the usual way back:

```bash
gh workflow run deploy.yml --ref dev -f sha=<40-hex sha on dev>
```

The workflow refuses a commit that is not on `dev`, reuses its images from GHCR
(every deployed SHA stays there), and the host deploys that commit's tree and
images like any push. The deploy script comes from that commit too, so only
commits from this deploy model onward can be deployed this way: an older one
stops before touching a container, leaving its tree in the app directory until
the next deploy syncs a newer one. Migrations are never undone: when the older commit has
fewer migrations, its `packages/db/drizzle` differs from the recorded one, so the
deploy takes a backup and runs the migrator, which applies nothing because the
database is already ahead. That is why every migration must stay compatible with
the release before it (see [`deploy.md`](../development/deploy.md)).

On the host, without GitHub — the release before the running one:

```bash
cd ~/apps/squad-admin-panel && bash scripts/rollback-stand.sh
```

[`scripts/rollback-stand.sh`](../../scripts/rollback-stand.sh) hands the images
recorded in `.release.prev.env` to `deploy-stand.sh`, which pulls any the host
already pruned, recreates only what differs, and swaps the two release files —
running it twice returns to where you started. The panel's «очистить docker» (Prune Docker)
action (`POST /api/v1/host/docker-prune`) does not remove them: every release
image carries `LABEL panel.preserve=true`, which the prune filters out. The compose file, the Caddyfile
and the schema stay those of the synced tree, and the next push to `dev`
replaces the rollback.

Residual risk: a host-side `system prune -a` (the bridge `SystemPrune` RPC) also
removes the previous release's `api`/`web`/`workers` images, because only the
locally built `--pull never` images carry `panel.preserve=true`. Rollback
still works, since those images stay in GHCR and `deploy-stand.sh` re-pulls
them, but it needs registry access from the host.

Only when a migration itself destroyed data, restore the dump taken before it
(this overwrites the whole database; stop the api and workers first):

```bash
docker compose --env-file .env.stand --env-file .release.env -f docker/compose.stand.yml \
  exec -T postgres pg_restore -U admin -d admin --clean --if-exists \
  < ~/backups/panel-<UTC time>-<12-hex sha>.dump
```

### One-time setup

**On the stand host** (Docker with Compose 2.17+, `git`, `rsync`, `curl`, and
`~/apps/squad-admin-panel/.env.stand` in place — besides the secrets it names the
stand itself: `APP_DOMAIN=<host name>` and `PANEL_PUBLIC_URL=https://<host name>`,
which compose, Caddy and the deploy's health probe all read):

1. The repository is private, so the host needs its own read-only credential to
   fetch it. Create a key on the host and register its public half as a **read-only
   deploy key** of the repository (never one with write access; it only ever
   fetches):

   ```bash
   ssh-keygen -t ed25519 -N '' -C tk104-panel-deploy-readonly -f ~/.ssh/panel_repo_deploy
   gh repo deploy-key add ~/.ssh/panel_repo_deploy.pub --repo seregatipich/squad-admin-panel \
     --title tk104-panel-deploy-readonly
   ```

   `panel-deploy` uses `~/.ssh/panel_repo_deploy` (override with `PANEL_REPO_KEY`)
   with `IdentitiesOnly`, so no other identity on the host is ever offered to GitHub.
   `github.com` must already be in `~/.ssh/known_hosts` (the fetch runs with
   `StrictHostKeyChecking=yes`).

2. Install the forced command from the tip of `dev`. The same checkout is the
   one every deploy fetches into:

   ```bash
   git init -q ~/apps/squad-admin-panel-src
   GIT_SSH_COMMAND='ssh -i ~/.ssh/panel_repo_deploy -o IdentitiesOnly=yes' \
     git -C ~/apps/squad-admin-panel-src fetch -q --depth=1 \
     git@github.com:seregatipich/squad-admin-panel.git dev
   git -C ~/apps/squad-admin-panel-src checkout -q --detach FETCH_HEAD
   install -D -m 0755 ~/apps/squad-admin-panel-src/scripts/deploy-entry.sh ~/bin/panel-deploy
   ```

   A deploy never updates the installed copy: the gate changes only when someone
   reinstalls it. When a deploy warns that `~/bin/panel-deploy` differs from
   `scripts/deploy-entry.sh`, review the change and reinstall it with the
   `install` line above (the checkout then holds the deployed commit).

3. Generate the deploy key on a workstation, not on the stand host:

   ```bash
   ssh-keygen -t ed25519 -N '' -C deploy -f ./stand_deploy
   ```

   and bind its public half to the forced command with one line in the stand host's
   `~/.ssh/authorized_keys`:

   ```text
   restrict,command="$HOME/bin/panel-deploy" ssh-ed25519 AAAA… deploy
   ```

   `restrict` turns off terminal allocation, `~/.ssh/rc` and port, agent and X11
   forwarding; `command=`
   makes sshd run `panel-deploy` whatever the client asked for and pass the
   request in `SSH_ORIGINAL_COMMAND`. Remove the line of any older, unrestricted
   deploy key. A shell request must now be refused:

   ```bash
   ssh -i ./stand_deploy "$STAND_SSH_TARGET" uptime   # refused: expected 'deploy <40-hex sha> …', exit 2
   ```

**On GitHub:**

1. Create the environment `stand` (Settings → Environments) with the
   deployment branch policy *Selected branches* → `dev`, its variables:
   - `STAND_SSH_TARGET` — `user@host` the deploy logs in as;
   - `STAND_URL` — the stand's public origin, `https://<host name>`;

   and its secrets:
   - `STAND_SSH_KEY` — the private half, `./stand_deploy`; delete the local file
     afterwards.
   - `STAND_SSH_KNOWN_HOSTS` — the `known_hosts` line(s) for the stand's host (the part of `STAND_SSH_TARGET` after `@`).
     Compare the fingerprint with one read over an independent trusted channel
     (for example `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the host
     console) before saving it. The workflow never scans host keys at run time and
     connects with `StrictHostKeyChecking=yes`; when the host key is rotated,
     verify the new fingerprint the same way, then replace the secret.
2. Make the four GHCR packages public once the first `build` run has pushed them:
   for each of `squad-panel-api`, `squad-panel-web`, `squad-panel-workers` and
   `squad-panel-caddy`, open the package → *Package settings* → *Change
   visibility* → *Public*. the stand host pulls anonymously and holds no registry
   credential, so the very first deploy fails at its pull until then; re-run it
   afterwards, and check with `docker logout ghcr.io` and a `docker pull` there.

**Moving a host from the image-artifact deploy:** the first new deploy finds no
`.release.env`, so it pulls all four images, backs up the database, runs the
migrator (a no-op on an up-to-date schema) and recreates every panel service.
After it is green, delete `.release`, `.release.prev` and the `PANEL_IMAGE_TAG=` /
`APP_VERSION=` lines the old deploy appended to `.env.stand` (nothing reads them;
`.release.env` wins for `APP_VERSION`), and remove the images it loaded — but
keep `squad-panel/depot-init` and `squad-panel/rnsquadjs`, which the bridge runs:

```bash
for image in api web workers caddy; do
  docker image ls -q "squad-panel/${image}" | xargs -r docker image rm
done
```

The self-hosted `stand-deploy` runner and the `production` environment are no
longer used; unregister the runner and delete the environment with its secrets.

Contracts: `scripts/deploy-stand.test.ts`, `scripts/deploy-entry.test.ts`, `scripts/rebuild.test.ts`,
`scripts/restore.test.ts` and `scripts/uninstall.test.ts` (part of `pnpm test:scripts`) and
`scripts/infra-contracts/compose-stand-*.test.ts`.

### Redis crash loop on `XADD` (stream listpack assertion, #149)

After the Redis 7 → 8 move the stand's `redis` entered a crash loop (exit 139): every `XADD events:server:<id> MAXLEN ~ 10000 …` hit `listpack.c:1788 'lpValidateNext(lp, &p, lpbytes)' is not true` and aborted the server, while `XLEN` and `XINFO STREAM` on the same key still worked. The stream's data was already damaged when the new version loaded it; the stand deploy failed with `Container …-redis-1 Error dependency redis failed to start`.

Find the key in `docker logs <redis>` (`argv[1]` of the crashing `xadd`), then repair a copy, never the live volume:

```bash
docker stop <redis> && docker update --restart=no <redis>
sudo cp -a /var/lib/docker/volumes/squad-admin-panel_redisdata/_data /tmp/redis-copy && sudo chown -R 999:999 /tmp/redis-copy
docker run -d --name redis-fix -v /tmp/redis-copy:/data redis:8-alpine redis-server --appendonly yes --save ''
docker exec redis-fix redis-cli XINFO GROUPS <key>   # note pending/lag: only the undelivered backlog is lost with the key
docker exec redis-fix redis-cli DEL <key>
# probe every other stream the same way a writer would (XADD, then XDEL the probe entry); any crash names the next bad key
docker exec redis-fix redis-cli BGREWRITEAOF && docker exec redis-fix redis-cli shutdown
sudo mv /var/lib/docker/volumes/squad-admin-panel_redisdata/_data ~/redis-data-backup && sudo mv /tmp/redis-copy /var/lib/docker/volumes/squad-admin-panel_redisdata/_data
docker update --restart=unless-stopped <redis> && docker start <redis>
```

Consumer groups on the deleted key are recreated by their consumers; the streams are trimmed event buffers (consumers are idempotent and the source of truth is Postgres), so deleting one costs at most its undelivered backlog. After any Redis major upgrade, run the probe loop on a copy of the data before switching the stand to the new image.

## Sign-in with Steam

The panel verifies the Steam identity itself through Steam OpenID:
`/api/v1/auth/steam/login` sends the user to steamcommunity.com, and
`/api/v1/auth/steam/callback` validates the response, creates a session and grants permissions according to the
panel's RBAC. The realm and the return URL are built from `PANEL_PUBLIC_URL`, so in
production it must be an HTTPS origin (`https://<APP_DOMAIN>`); otherwise the API
does not start. The first player to sign in becomes Owner and goes through `/setup`.

### bss.games integration removed

Until 2026-09-16, sign-in went through bss.games SSO, and the site's store granted VIP through a
signed webhook `/api/v1/integrations/vip/*` with a strict revision mode.
Migration `0115_remove_bss_integration` removes the triggers and functions of this mode,
the `vip_lifecycle_events` table, the columns `players.role_lifecycle_event_id` and
`panel_meta.vip_lifecycle_strict`, revokes the site's API token and deactivates the
`BSS VIP` tier. The roles and expiry dates of VIPs already purchased stay with the players; from then on they are removed by
`worker-role-expirer`. After the first release, delete these keys from `.env.stand`:
`BSS_*` and `VIP_LIFECYCLE_*`, and from Actions secrets, `BSS_SSO_SHARED_SECRET` and
`PANEL_READ_API_TOKEN`: nothing reads them any more.

**Rollback through 0115 is impossible (#50).** The migration dropped the columns and the table in the
same release (commit `10134844`) that removed them from the Drizzle schema, not in a release
later. Any release before `10134844` selects `players.role_lifecycle_event_id` and
`panel_meta.vip_lifecycle_strict` in every `SELECT` on these tables, so
after `rollback-stand.sh` or `deploy.yml -f sha=<old sha>` to such a release
almost every API request fails with `column … does not exist`. Do not roll back
below `10134844`. If you still need to, first restore the dump taken by the
deploy before 0115 (see "Only when a migration itself destroyed data" above):
it is also the only source of the `vip_lifecycle_events` history, which 0115
dropped without an archive.

Two more migrations need a step when you roll back past them or apply them late: 0141 makes server delete fail on a release older than #137 until its constraint is dropped, and 0117 locks the default partitions of `chat_messages`, `bonus_transactions` and `combat_events` on a database that lacks months. See "Rollback and lock notes for specific migrations" in [`migrations.md`](./migrations.md).

## CI/CD runners

Everything runs on GitHub-hosted VMs; there is no self-hosted runner:

```yaml
# .github/workflows/ci.yml — every job
runs-on: ubuntu-24.04
# .github/workflows/deploy.yml — every job; the deploy job binds `environment: stand`
runs-on: ubuntu-24.04
```

- **`ci` verifies `master`.** It runs for pushes to `master` — the fast-forward
  promotion from `dev` — and explicit dispatches (`gh workflow run ci.yml --ref dev`
  checks a `dev` commit before promoting it), never for `pull_request`. Superseded
  runs are cancelled. The jobs and their gates are described in
  [`ci.yml`](../../.github/workflows/ci.yml) itself.
- **`deploy` deploys `dev`.** It runs for pushes to `dev` and dispatches
  (rollback), builds on hosted runners and reaches the stand host only through the forced
  command above. The deploy key lives only in the `stand` environment, whose
  branch policy admits `dev` alone, and a deploy already in flight is never
  cancelled. Every job is skipped outside `seregatipich/squad-admin-panel`, so a
  fork never tries to deploy, and every referenced action is SHA-pinned — this
  workflow writes the deploy key to disk (#248). Workflows from outside
  collaborators require approval (repository setting), because a fork's pull
  request can carry its own workflow file.

The repository is private on a personal account: hosted minutes count against the
plan's quota and runner groups do not exist. `scripts/test-ci-runner-strategy.sh` fails CI if a job
leaves the hosted image, the deploy leaves the `stand` environment, or any
workflow selects a runner group or a self-hosted runner.

## Container topology

| Service | Image | Notes |
|---|---|---|
| `caddy` | `caddy:2-alpine@sha256:…` | TLS termination + reverse proxy. Ports 80 + 443. `/metrics` and `/ready` answer 404 here. |
| `api` | `docker/api.Dockerfile` | Fastify 5, port 3000 (internal only). |
| `web` | `docker/web.Dockerfile` | Next.js 16 SSR, internal only, proxied by Caddy. |
| `migrator` | `docker/api.Dockerfile` | One-shot: runs Drizzle migrations then exits. |
| `media-permissions` | `docker/api.Dockerfile` | One-shot on every `up`, before `worker-media-publisher`: puts the `media_data` tree in the `panel` group and makes its directories group-writable, then exits (see [Container hardening](#container-hardening)). |
| `postgres` | `postgres:18-alpine@sha256:…` | Port 5432, bound to `127.0.0.1` only. |
| `redis` | `redis:8-alpine@sha256:…` | Port 6379, bound to `127.0.0.1` only. Append-only persistence (the stand too). Password required (`REDIS_PASSWORD`); the sidecars use the restricted ACL user `rnsquadjs` (`REDIS_SIDECAR_PASSWORD`). |
| `worker-log-ingest` | `docker/worker.Dockerfile` | Tails squad container logs via bridge, writes events to Redis Streams. |
| `worker-rcon` | `docker/worker.Dockerfile` | `--network host`. RCON poller (ListPlayers every 30 s). |
| `worker-config-sync` | `docker/worker.Dockerfile` | Consumes Admins.cfg sync events and writes managed role/group segments. |
| `worker-audit-archiver` | `docker/worker.Dockerfile` | Stub: publishes a heartbeat only; archiving `audit_log` rows older than 90 days is planned, not implemented. |
| `worker-event-partition` | `docker/worker.Dockerfile` | Monthly Postgres partition rotation. |
| `worker-role-expirer` | `docker/worker.Dockerfile` | Clears expired player roles and enqueues Admins.cfg sync. |
| `worker-seed-reward` | `docker/worker.Dockerfile` | Grants or revokes the configured seed reward role from rolling 30-day presence. |
| `worker-metrics-sampler` | `docker/worker.Dockerfile` | Samples `host_metrics` via bridge every 15 s, writes to `host:metrics` stream. |
| `worker-media-publisher` | `docker/worker.Dockerfile` | Publishes queued media to YouTube/Telegram. Shares the `media_data` volume with `api`; inert until `YOUTUBE_*`/`TELEGRAM_*` are set. |
| `backup` (optional) | `docker/restic.Dockerfile` (`mazzolino/restic:1.8.2@sha256:…`) | Profile `backup`. Daily restic snapshot of logical postgres + redis dumps. Defined in both compose files. |

Every third-party image — in the compose files and in every Dockerfile `FROM` — is pinned by digest, and the stand's Caddy DuckDNS module by version (#47). Dependabot's `docker` and `docker-compose` ecosystems propose the bumps; `scripts/infra-contracts/compose-hardening.test.ts` fails on an unpinned image.

### Container hardening

Every panel container (`caddy`, `migrator`, `api`, `web`, all workers) runs with `cap_drop: [ALL]` and `no-new-privileges` (the `x-hardening` fragment of both compose files); `postgres`, `redis` and `backup` also drop every capability and get `no-new-privileges`, but their entrypoints start as root, so each adds back a short list (below). Capabilities come back only where a service needs one: `caddy` gets `NET_BIND_SERVICE`, `postgres` gets `CHOWN`, `FOWNER`, `SETUID`, `SETGID` (the entrypoint fixes the ownership of the data directory and drops to uid 70) and `DAC_READ_SEARCH` (`find` must read a data directory it does not own, otherwise a restart on an existing volume dies with `Permission denied`), `redis` gets `CHOWN`, `SETUID`, `SETGID` and `DAC_OVERRIDE` (the root one-off containers of `scripts/restore.sh` move the dataset aside in `/data`, which the redis user owns), `backup` gets `DAC_READ_SEARCH` only (restic reads the media files, owned by the api's uid with mode `0640`/`0600`; the dumps and the repository are root's own), `api` gets `CHOWN` (it sets the RNSquadJS sidecar config's group to 1001, so a bridge older than the [non-root preparation](#running-the-api-without-root) still hands the sidecar a readable file), and the `media-permissions` one-shot gets `CHOWN`, `FOWNER` and `DAC_READ_SEARCH`. The `web`, `api` and `worker` images declare `USER node`, so `web`, the migrator and every worker without a reason otherwise run unprivileged. The bridge-consuming workers run as `1000:${PANEL_GID}` — the bridge checks only the primary GID.

Uid 0 is left to two services (#157):

- `api` (`0:${PANEL_GID}`, only `CHOWN`): it writes the `/run/squad-panel/rnsquadjs` tree. The bridge now owns that tree's permissions (`root:panel 0770`, `config.json` `root:1001 0640`), which is the preparation for running the api as uid 1000; the user switch itself is the second release, see [Running the api without root](#running-the-api-without-root).
- `media-permissions` (`0:0`, network `none`): on every `up`, before `worker-media-publisher` starts, it runs `chgrp ${PANEL_GID}` on every directory and file of `media_data` that is in another group and `chmod g+rwx` on every directory that lacks it. It never changes an owner, so whatever a uid-0 api or publisher wrote stays theirs.

`worker-media-publisher` runs as `1000:${PANEL_GID}`: it reads the uploads (`0644`) and deletes a published file through group write on its directory. The api creates the `<yyyy>/<mm>` directories `0775` itself; `media-permissions` covers older ones, a restore and `rebuild.sh`. `worker-diag-flush` runs as `1000:1000` with `group_add: [${JOURNAL_GID}]`, the host's `systemd-journal` group, which may read the journal files (`0640 root:systemd-journal`). It does not use the bridge, so `group_add` is fine there. With a wrong `JOURNAL_GID`, `journalctl` does not fail, it silently returns nothing, so check the forwarder after changing it: `docker compose exec worker-diag-flush journalctl -u panel-host-bridge -n 1` must print an entry.

Every panel container also runs with `read_only: true` and an in-memory `tmpfs` at `/tmp` (the same `x-hardening` fragment); `web` adds a tmpfs at `/app/apps/web/.next/cache` owned by uid 1000 for the Next.js cache. The services only write to their volumes and bind mounts (checked with `docker diff` on the stand), so nothing else needs to be writable. `postgres` and `redis` are read-only too (`postgres` adds a tmpfs at `/var/run/postgresql` owned by uid 70 for its socket; both write only their data volume), so only `backup` keeps a writable root filesystem (`scripts/infra-contracts/compose-hardening.test.ts` pins this list).

Docker SIGKILLs a container 10 s after SIGTERM unless `stop_grace_period` says otherwise, so every long-running service sets one: workers `30s` (`worker-scheduler` `130s`, it waits for a running tick), `api`, `web` and `redis` `30s`, and `postgres` `60s` (it stops on SIGINT and, with `shared_buffers=1GB`, needs time to checkpoint; a kill forces crash recovery on the next start). `scripts/infra-contracts/compose-stop-grace.test.ts` pins them. The stand's `caddy` has the same healthcheck as `docker/compose.yml`: it probes Caddy's HTTP-to-HTTPS redirect on port 80 inside the container, so a dead Caddy shows as unhealthy and the deploy waits for it.

Resource limits are sized from the usage measured on the stand after two days of uptime (api 88 MiB, web 120 MiB, caddy 45 MiB, redis 126 MiB, postgres 1.0 GiB, workers 20-50 MiB and `worker-diag-flush` 116 MiB, CPU 0-6 %), with generous headroom: workers `mem_limit: 512m` / `cpus: 1.0` (the `x-worker-limits` fragment), `api` and `web` `1g` / `2.0`, `caddy` `256m`, `postgres` `4g` (no CPU limit), `redis` `1g`, `backup` `512m` / `1.0`. Redis also starts with `--maxmemory 768mb --maxmemory-policy noeviction`: a full Redis rejects writes instead of silently evicting stream entries, and requirepass, the `rnsquadjs` ACL user and the AOF are unchanged. To change a limit, edit the value in both `docker/compose.yml` and `docker/compose.stand.yml` (the contract test asserts them), then redeploy; a service that is killed with exit code 137 and `OOMKilled: true` in `docker inspect` needs a higher `mem_limit`.

### Game server resource limits

The limits above are for the panel's own services. A Squad server container is created by the bridge (`container_run`) and runs **without limits by default**, so a runaway game process can exhaust host memory or PIDs. Per server, an operator can set three optional limits in the server's settings page (section «Ресурсы», permission `server:edit_settings`) or through `PUT /api/v1/servers/:id/settings`:

| Setting (API field) | `docker run` flag | Meaning |
|---|---|---|
| Лимит памяти (`memory_max_mb`) | `--memory <n>m` and `--memory-swap <n>m` | Hard limit in MiB, 256 to 1 048 576. Swap is capped at the same value so the limit is a real ceiling. |
| Мягкий лимит памяти (`memory_high_mb`) | `--memory-reservation <n>m` | Soft limit in MiB (same range, at most the hard limit). The kernel reclaims memory above it when the host is short of memory; it kills nothing. |
| Лимит процессов (`pids_limit`) | `--pids-limit <n>` | Processes and threads in the container, 64 to 32 768. |

`null` (an empty field in the UI) means no limit, which is what every existing server has. The single source of truth is the `server_settings` row: the API reads it every time it creates the container (`POST /start`, `POST /restart`, the install and the depot-update restart all go through `container_run`), so a changed limit takes effect on the **next start or restart**, like the ports and `max_players`; a running container keeps the limits it was created with. Nothing applies the limits through systemd or cgroup files, and `memory_high_mb` is a Docker reservation (cgroup v2 `memory.low`), not a throttling `MemoryHigh`.

When the game process exceeds the hard memory limit, the kernel OOM-kills it, `docker inspect` reports `OOMKilled: true` (shown as `oom_killed` in the server's crash history) and the container's `unless-stopped` restart policy starts it again, so a server that is too tight for its map load restarts in a loop; raise the limit or lower `max_players`. A process or thread that cannot be created because `pids_limit` is reached fails with `EAGAIN` inside the game server (it usually logs a thread-creation failure and crashes); raise the limit if that appears. The `squad-server` image needs several GiB to run a full server, so size the hard limit from the memory the container actually uses (`docker stats squad-<uuid>`) with headroom.

### Database roles

The schema belongs to `admin`, the superuser the postgres image creates, and only the `migrator` and `worker-event-partition` (which creates and drops partitions) connect as it. With `PANEL_DB_USER` and `PANEL_DB_PASSWORD` set, the migrator provisions that login on every run ([`packages/db/src/app-role.ts`](../../packages/db/src/app-role.ts)): no SUPERUSER/CREATEDB/CREATEROLE, owns no table, DML on the application tables, only `SELECT`/`INSERT` on `audit_log` and `config_versions`, and default privileges for tables later migrations create. The `api` and the other workers then connect as it, so neither SQL injection nor code execution in them can switch the append-only triggers off, change the schema or run `COPY … TO PROGRAM`. `scripts/bootstrap.sh` sets both for new installs. On an existing install or the stand, add both to `.env` / `.env.stand` and run the migrator once **before** the services restart (`docker compose run --rm migrator`; on the stand the deploy runs it only when `packages/db/drizzle` changed). Leaving them blank keeps every service on `admin`.

### Bridge daemon (host, not Docker)

`panel-host-bridge` runs as a systemd service outside compose. It listens on `/run/panel-host-bridge/bridge.sock` (Unix socket, 0660 `root:panel`). Containers that need bridge access bind-mount the socket and run with primary GID = `panel` GID.

### Running the api without root

The `api` still runs as `0:${PANEL_GID}` with `CAP_CHOWN` because it writes the RNSquadJS sidecar config under `/run/squad-panel/rnsquadjs`. Moving it to `1000:${PANEL_GID}` takes two releases, so that every mix of old and new bridge, api image and compose file keeps working (`scripts/rollback-stand.sh` restarts the previous images with the **current** compose file).

**Release 1 — the bridge owns the sidecar config tree (current).** The bridge asserts `root:panel 0770` on `/run/squad-panel/rnsquadjs` and on each server's directory, and `root:1001 0640` on `config.json`, on every sidecar launch ([details](../components/bridge/api.md#rnsquadjs-sidecar-config-tree)). The boot-time tmpfiles.d line creates the root as `root:panel 0770`, so a reboot no longer resets it to `root:root 0755`. The api no longer chowns `config.json` to the sidecar uid: it writes it `0640` into a `0770` directory and only sets the group to 1001 where it may (as root), which an unprivileged api cannot and does not need to do. The compose files are unchanged: the api is still uid 0.

| Combination | Works because |
| --- | --- |
| new bridge, new api (uid 0) | the api writes as the owner; the bridge re-owns the file at launch |
| new bridge, previous api image (uid 0) | the old api's `1001:1001 0600` file is re-owned to `root:1001 0640` at launch; the old api writes into the `root:panel 0770` directory as the owner |
| old bridge, new api (uid 0) | the api sets the group to 1001 itself, so the old bridge (which leaves `config.json` alone and sets the server directory to `0750`) mounts a file the sidecar can read |
| new bridge, new api image as uid 1000 (release 2, or a rollback from it) | the panel group writes the `0770` directories; the bridge needs no read access to the directories that api creates and hands the file to the sidecar group |

Order on the host for release 1 — **these steps need a human with sudo on the host**, the stand deploy does not do them:

1. Update the bridge: rebuild and reinstall the host binary and its tmpfiles.d snippet by re-running `sudo ./scripts/install-host-bridge.sh` from the new checkout (it replaces `/usr/local/bin/panel-host-bridge`, installs `/etc/tmpfiles.d/panel-host-bridge.conf`, applies it with `systemd-tmpfiles --create` — which switches the existing `/run/squad-panel/rnsquadjs` to `root:panel 0770` — and restarts the service when the binary changed).
2. Deploy the panel as usual. Running sidecars keep their mounts; each server's tree is re-owned the next time its sidecar is (re)launched.

Deploying the api before the bridge is safe too (third row above), only release 2 depends on step 1.

**Release 2 — the api runs as uid 1000 (not done).** Change the `api` service to `user: "1000:${PANEL_GID}"` (never `group_add`, the bridge checks the primary gid) and drop `cap_add: ['CHOWN']` in both compose files, and drop the then-pointless group change from `writeSidecarConfig` (as uid 1000 it only logs a warning). Ship it only after every host runs the release-1 bridge: an older bridge cannot open a server directory a uid-1000 api created and fails the sidecar launch. Release 2 must also re-check every other root-only write of the api listed under [Container hardening](#container-hardening).

## Volumes

All named volumes are bind-mounted from `${DATA_DIR}` (set in `.env`). `install-host-bridge.sh` creates this directory tree automatically.

| Volume | Bind source | Contents |
|---|---|---|
| `postgres18_data` | `${DATA_DIR}/postgres18` | Postgres WAL + data files; mounted at `/var/lib/postgresql`, the cluster lives in `18/docker` below it ([upgrade procedure](postgres-major-upgrade.md)). |
| `redis_data` | `${DATA_DIR}/redis` | Redis AOF. |
| `caddy_data` | `${DATA_DIR}/caddy-data` | TLS certificates. |
| `caddy_config` | `${DATA_DIR}/caddy-config` | Caddy auto-config. |
| `backup_repo` | `${DATA_DIR}/backup-repo` | Restic repository (optional). `rebuild.sh` and `uninstall.sh` keep it, and `backup-dump/`, unless the operator gives a second explicit confirmation. |
| `backup_dump` | `${DATA_DIR}/backup-dump` | Logical dumps the backup service snapshots; `restore.sh` stages restored dumps under `restore/`. Mode `0700` (dumps are `0600`): they hold password hashes, sessions and encrypted secrets. |
| `media_data` | `${DATA_DIR}/media` | Uploaded media shared by `api` and `worker-media-publisher`. `install-host-bridge.sh` makes the bind source `0770 root:panel`, and `media-permissions` keeps the tree in the `panel` group with group-writable directories. |
| `squad-depot` | `${DATA_DIR}/depot` | Steam-fetched Squad game files (~45 GB). Populated once by `depot_update`. Created by `install-host-bridge.sh` and re-created with the same bind by `rebuild.sh`, never implicitly by Docker. |

Per-server configs and saved state live at `/var/lib/squad-panel/` (a symlink to `${DATA_DIR}/servers/`) on the host, bind-mounted into each Squad container.

## TLS

Caddy handles TLS automatically. Set `TLS_ISSUER` in `.env`:

| Value | Behavior |
|---|---|
| `internal` (default) | Self-signed local CA. Good for dev and LAN deployments. |
| `acme` | Let's Encrypt (or other ACME CA). Requires a public DNS name in `APP_DOMAIN` and a valid `ACME_EMAIL`. |

### SquadCalc on the stand host

[`docker/Caddyfile.stand`](../../docker/Caddyfile.stand) has a second site, `calc.${APP_DOMAIN}`,
that terminates TLS for a **separate** service running on the stand host outside this stack:
[SquadCalc](https://github.com/sh4rkman/SquadCalc) (a static site) together with the relay
that links it to the AGS-17 timer overlay (`/relay/<code>` WebSocket). Caddy only proxies
to `SQUADCALC_UPSTREAM` (default `host.docker.internal:9910`, reachable through the `caddy`
service's `host-gateway` alias). DuckDNS resolves every subdomain of `APP_DOMAIN` to the host
and the same `DUCKDNS_TOKEN` answers the DNS-01 challenge, so no extra DNS record or secret
is needed. If nothing listens on the upstream, the subdomain answers `502` and the panel at
`APP_DOMAIN` is unaffected.

## First deploy

Preferred path:

```bash
git clone git@github.com:seregatipich/squad-admin-panel.git
cd squad-admin-panel

sudo ./scripts/bootstrap.sh
```

Manual path:

```bash
git clone git@github.com:seregatipich/squad-admin-panel.git
cd squad-admin-panel

cp .env.example .env
# Fill APP_DOMAIN, PANEL_PUBLIC_URL, POSTGRES_PASSWORD,
# APP_ENCRYPTION_KEY and SESSION_SECRET
# Generate secrets: openssl rand -base64 32 (POSTGRES_PASSWORD must be URL-safe: openssl rand -base64 24 | tr -d '/+=' | head -c 32)
# Save APP_ENCRYPTION_KEY offline — losing it makes RCON passwords unrecoverable.

sudo ./scripts/install-host-bridge.sh
# idempotent — creates panel group, systemd unit + socket, data tree, squad-depot volume,
# and updates DATA_DIR, PANEL_GID and JOURNAL_GID in .env when the file exists.

sudo usermod -aG panel "$USER" && newgrp panel

docker compose config --quiet
docker compose up -d --build
```

`migrator` runs before `api` starts. When `api` becomes healthy, Caddy begins routing. Open `https://${APP_DOMAIN}/login` and sign in via Steam — the first login becomes Owner. The first Owner session is then redirected through `/setup` to save the organization name.

## Staging deployment gate

Use the same single-host model for dev/staging as production. A staging host is ready only after these checks pass:

```bash
docker compose config --quiet
sg panel -c 'bash scripts/verify-bridge.sh'
docker compose ps
curl -sk https://${APP_DOMAIN}/health
docker compose exec api wget -qO- http://localhost:3000/ready
curl -skI https://${APP_DOMAIN}/api/docs
```

Expected results:

- `verify-bridge.sh` exits `0`: the read-only probes succeed and the path and image allowlist probes are refused with `forbidden` (it is a smoke test, not per-method coverage — that lives in the `apps/bridge` Go tests).
- `/health` returns `{"status":"ok", ...}`.
- `/ready` (operator-only: Caddy answers it with 404, so query it on the compose network) returns HTTP 200 with `status:"ok"` (`degraded` means the bridge is down) and `checks.postgres`, `checks.redis`, `checks.bridge` equal to `ok`.
- `/api/docs` returns an HTTP 200/30x response from the API docs UI.
- A fresh panel can complete the Steam first-Owner login and organization-name setup.
- The dashboard loads and the bridge/worker health widgets do not report a persistent outage.

Dokploy can be used to build or restart the compose stack after the host has been prepared, but it is not a complete deployment boundary for this project. The host bridge, `panel` group, systemd socket/service, data tree, and `squad-depot` bind volume must be installed and verified outside Dokploy first.

## Image rebuild flow

After changing TypeScript source:

```bash
# Rebuild only affected services — faster than a full build
docker compose build api
docker compose build web
docker compose build worker-rcon worker-log-ingest worker-metrics-sampler

# Apply and restart
docker compose up -d api web worker-rcon worker-log-ingest worker-metrics-sampler
```

After changing the Go bridge:

```bash
cd apps/bridge && make build
sudo install -m 0755 bin/panel-host-bridge /usr/local/bin/panel-host-bridge
sudo systemctl restart panel-host-bridge.service
# Note: `cp` fails with "Text file busy" on a running binary — always use `install`.
```

## Panel update procedure

The stack is defined in `docker/compose.yml`; `COMPOSE_FILE=docker/compose.yml` in
`.env` lets the plain `docker compose` commands below find it from the repository
root. An install whose `.env` predates that line needs it added once before the first
update after the move (the scripts under `scripts/` set it themselves). The compose
file pins the project name `squad-admin-panel`; an install that lives in a directory
with another name ran under that directory's name, so set
`COMPOSE_PROJECT_NAME=<that directory name>` in `.env` as well, or `up` would start a
second copy of the stack next to the running one.

```bash
git pull
pnpm install
docker compose build api web worker-rcon worker-log-ingest worker-config-sync worker-audit-archiver worker-event-partition worker-role-expirer worker-seed-reward worker-metrics-sampler
docker compose up -d
```

Migrations run automatically when the `migrator` service starts as part of `docker compose up -d`. No manual migration step is needed for panel updates.

If the bridge binary changed:

```bash
cd apps/bridge && make build
sudo install -m 0755 bin/panel-host-bridge /usr/local/bin/panel-host-bridge
sudo systemctl restart panel-host-bridge.service
```

### Upgrade note: publisher and diag-flush without uid 0 (#157)

The first update that runs `worker-media-publisher` and `worker-diag-flush` unprivileged needs:

- **`JOURNAL_GID` in `.env`.** Re-run `sudo ./scripts/install-host-bridge.sh` (it writes the host's `systemd-journal` GID next to `PANEL_GID`), or add `JOURNAL_GID=$(getent group systemd-journal | cut -d: -f3)` by hand. Compose falls back to `999` without it, which is wrong on many hosts and leaves the journald forwarder silently empty. On the stand, `scripts/deploy-stand.sh` writes it to `.env.stand` once.
- **Nothing else by hand.** The `media-permissions` one-shot moves the existing media tree to the `panel` group on the first `up` and repeats the check on every later one. It runs over every file, so the first run on a large tree takes a while; later runs touch only what is off. If it fails, `up` fails and `worker-media-publisher` does not start: `docker compose logs media-permissions` names the path.

Rolling back to a release that runs both services as uid 0 needs nothing either: the api still runs as uid 0, owners never change, and directories and files only gain the `panel` group and group write, so the older api and publisher keep owning every directory they write to and delete from. Rolling back on the stand with `rollback-stand.sh` keeps the newer compose file, so only the images change: the publisher stays unprivileged while the older api image creates new month directories `0755`, and until the next `up` runs `media-permissions` again, published files in such a directory stay on disk. Nothing fails meanwhile; the publisher already ignores a failed delete.

With `${DATA_DIR}/media` on NFS, a `root_squash` export maps the one-shot's uid 0 to `nobody`, so it cannot change groups and fails. Prepare the tree on the NFS server instead (`chgrp -R <PANEL_GID>` and `find … -type d -exec chmod g+rwx {} +`) and export it without root squashing for this host, or keep the volume on local disk; the api (uid 0) needs the same export to write uploads at all.

## Rollback

1. `git checkout <previous-tag>`
2. `pnpm install`
3. Rebuild and restart affected services.
4. Database migrations are forward-only. If the new schema has destructive changes, refer to [`migrations.md`](./migrations.md) for the manual rollback procedure.

To roll back the unified sign-in, restore the previous panel image and the previous UI, without
changing the site's shared secret. Sessions already revoked by the one-off command are
not restored; this is the only irreversible part of the transition.

## Verifying a deployment

```bash
sg panel -c 'bash scripts/verify-bridge.sh'   # bridge RPC smoke test
curl -sk https://${APP_DOMAIN}/health          # {"status":"ok"}
docker compose exec api wget -qO- http://localhost:3000/ready   # {"status":"ok","checks":{"postgres":"ok","redis":"ok","bridge":"ok"}}
curl -skI https://${APP_DOMAIN}/api/docs        # API docs UI responds
```

The `/ready` endpoint returns 503 if Postgres or Redis is unhealthy (a failing bridge alone is `degraded` with HTTP 200). It reports only `ok`/`fail` per check; the reason is in the api log (`readiness check failed`). It is not reachable through Caddy (#47): every request costs a Postgres query, a Redis PING and a bridge RPC.

Caddy's access log (`docker compose logs caddy`) masks the bearer credentials that public flows carry in the URL: the upload token (`?token=` and `/upload/<token>`) and the appeal tracking token (`/appeal/<token>`, `/api/v1/public/appeals/<token>`) are written as `[REDACTED]` in `request.uri` and in the `Referer` header (`format filter` in `docker/Caddyfile` and `docker/Caddyfile.stand`; the API masks the same values in its logs and `http.5xx` diagnostic events). A new public route that puts a credential in its URL needs its pattern added to both Caddyfiles; `scripts/infra-contracts/caddy-log-redaction.test.ts` pins the current set.

## Backup (optional)

Enable the `backup` profile:

```bash
docker compose --profile backup up -d backup
```

Requires `RESTIC_REPOSITORY` and `RESTIC_PASSWORD` in `.env`. Snapshots are taken daily at 03:00 UTC. Retention: 7 daily, 4 weekly, 6 monthly.

`docker/compose.yml` has no fallback for `RESTIC_PASSWORD` any more: while it is empty, every `docker compose` command against the file fails (#47) — the repository holds full database dumps. Generate one with `openssl rand -hex 32` (`scripts/bootstrap.sh` does). A repository initialised while the old `changeme` fallback was in effect still opens only with `changeme`; rotate it: set `RESTIC_PASSWORD=changeme` in `.env`, run `docker compose --profile backup run --rm --entrypoint restic backup key passwd` (it prompts for the new password), then put the new password in `.env`. The stand's `backup` service in `docker/compose.stand.yml` is the same service with the same staging tree under `${DATA_DIR}`; there an empty `RESTIC_PASSWORD` does not block `docker compose` (the backup profile is opt-in) and restic refuses to run with it. `scripts/deploy-stand.sh` therefore checks `.env.stand` itself: a `RESTIC_REPOSITORY` without a `RESTIC_PASSWORD` aborts the deploy before anything is touched, and an empty `RESTIC_PASSWORD` alone prints a `warning: ... this stand has no backups` line. The backup container's healthcheck is unhealthy while the password is empty.

### What is backed up

`RESTIC_BACKUP_SOURCES` is `/data /media`: the logical dump staging tree (`backup_dump`: `pg_dump -Fc`, the Redis RDB, archived server logs) and the uploaded-media volume `media_data`, mounted read-only at `/media`. `scripts/restore.sh` restores only `/data` (databases); put media back by hand with `restic restore <snapshot> --target <dir> --include /media` and copy it into the volume. Left out on purpose:

| Volume / path | Why it is not backed up |
|---|---|
| `postgres18_data`/`pgdata18`, `redis_data`/`redisdata` | Covered by the logical dumps; a copy of live WAL/AOF files is not restorable reliably. |
| `caddy_data` | TLS certificates and the ACME account; re-issued through DNS-01 on the next start (mind the Let's Encrypt rate limits after a total loss). |
| `caddy_config` | Caddy auto-config cache. |
| `geoip_data`, `GEOIP_DB_DIR` | Downloaded GeoIP databases, re-fetched by the worker. |
| Squad server files under the bridge-managed directories (`squad-depot`, server installs) | Game files are re-downloaded; every config write is recorded in `config_versions`, which is in the database dump. |

### Integrity check

A snapshot that was written is not proof it can be read back. After every successful backup the service runs `docker/backup-check.sh` (`POST_COMMANDS_SUCCESS`), which on one weekday a week runs `restic check --read-data-subset=5%` (the repository structure plus 5% of the pack data, so the whole repository is read about every 20 weeks). Settings, all optional: `BACKUP_CHECK_WEEKDAY` (ISO weekday 1-7, default `7`; `every` checks after every backup, `off` disables it) and `BACKUP_CHECK_READ_DATA_SUBSET` (default `5%`; `1/10` or `100%` are valid restic values). A failing check logs `BACKUP_CHECK_FAILED: ...` on stderr (`docker compose --profile backup logs backup | grep BACKUP_CHECK_FAILED`), makes that backup run exit non-zero (a manual run from the panel reports it as failed), and leaves the container `unhealthy` in `docker compose ps` until a later check passes. An invalid `BACKUP_CHECK_WEEKDAY` fails the same way, so a typo never silently disables the check. Nothing forwards a scheduled run's failure to the panel's monitoring pages yet: the container log and health state are the signals. To repair a failed repository follow the commands restic prints (`restic repair packs`, `restic repair snapshots --forget`) and take a fresh backup.
| `redis` | `redis:8-alpine@sha256:…` | Port 6379, bound to `127.0.0.1` only. Append-only persistence (the stand too). Password required (`REDIS_PASSWORD`); the sidecars use the restricted ACL user `rnsquadjs` (`REDIS_SIDECAR_PASSWORD`). |

### Disaster-recovery restore (manual)

Restore is a deliberate host operation, run with [`scripts/restore.sh`](../../scripts/restore.sh) — it is **not** automated (CI only exercises the mechanism, see below). Run a dry run first; it lists the snapshots and mutates nothing:

```bash
scripts/restore.sh                        # dry run — prints the plan and `restic snapshots`
scripts/restore.sh --apply                # destructive — overwrites live Postgres + Redis (latest)
scripts/restore.sh --apply --snapshot ID  # destructive — restore a specific restic snapshot id
```

`--apply` restores the selected snapshot (default `latest`; `--snapshot` takes a restic short/long id or `latest` and is regex-validated so it cannot smuggle arguments): it waits for `postgres` to be healthy, stages the snapshot's `admin.dump` and `dump.rdb` under `${DATA_DIR}/backup-dump/restore` and stops if either is missing — before anything live changes — then stops the running `worker-*` services, saves a safety `pg_dump` of the live database to `${DATA_DIR}/backup-dump/pre-restore/admin-<UTC time>.dump` (owner-only; the newest 3 are kept, and the path is printed; the restore stops here if the dump fails, before anything is dropped), runs `pg_restore --single-transaction --exit-on-error --clean --if-exists` (a failure rolls the whole restore back instead of leaving a half-dropped schema), and reloads the Redis dataset. The workers start again when the script exits, whether it succeeded or not. The api stays up: the bridge runs the restore for the api's request and cancels it if that connection drops. The reload runs inside a one-off container of the `redis` service, so it works for the bind-mounted `${DATA_DIR}/redis` and for the stand's named volume `redisdata` alike. The live Redis files are moved aside to `/data/pre-restore` inside that volume rather than deleted, put back if loading the new dataset fails, and removed once it succeeds; the one-off load and the AOF rewrite give up after `REDIS_READY_ATTEMPTS` (600) and `REDIS_REWRITE_ATTEMPTS` (2000) polls 0.3 s apart, or as soon as that `redis-server` exits. A `pre-restore` directory left in the Redis volume by an interrupted restore blocks the next one until an operator inspects and removes it. The one-off container runs as root, so `--apply` needs no host permissions on the Redis data. Redis is loaded via a one-off `redis-server` that reads the restored `dump.rdb` and rewrites it into an AOF, because the `redis` service runs with `--appendonly yes` and would otherwise ignore a bare `dump.rdb`.

### Backup/restore from the panel UI (INFRA-8-P1)

Operators with the `host:manage` permission get a **Настройки → Бэкапы** (Settings → Backups) page (`/settings/backup`) that lists the restic snapshots, triggers a manual backup, and restores a chosen snapshot behind a strong typed confirmation (the operator must type the snapshot's short id). The API container has no docker socket, so these operations go through the Go host bridge — new RPCs `backup_snapshots` (`restic snapshots --json`), `backup_run` (`docker compose --profile backup run --rm --entrypoint /usr/local/bin/backup backup`, the image's backup script: dumps, snapshot, retention and the integrity check, the same flow as the nightly cron) and `backup_restore` (wraps `scripts/restore.sh --apply --snapshot <id>`) — behind the routes `GET/POST /api/v1/host/backups` and `POST /api/v1/host/backups/:id/restore` (audited `backup.run` / `backup.restore`).

Because the bridge shells out to `docker compose` and `scripts/restore.sh` from the panel's deploy directory, its systemd unit must name that directory, the compose file and the env files, so the RPCs inherit `RESTIC_PASSWORD` and `POSTGRES_PASSWORD` from the deploy's own env files. `scripts/install-host-bridge.sh` writes all three into its drop-in (`panel-host-bridge.service.d/install.conf`); the compose file and env files default to the base install and are overridable for the stand:

```bash
# base install (defaults)
sudo ./scripts/install-host-bridge.sh
# the stand
sudo PANEL_COMPOSE_FILE=docker/compose.stand.yml PANEL_COMPOSE_ENV_FILES=.env.stand,.release.env \
  ./scripts/install-host-bridge.sh
```

```ini
# generated drop-in — [Service]
Environment=PANEL_COMPOSE_DIR=/opt/squad-admin-panel      # the checkout that ran the installer
Environment=PANEL_COMPOSE_FILE=docker/compose.yml         # relative to PANEL_COMPOSE_DIR
Environment=PANEL_COMPOSE_ENV_FILES=.env                  # comma-separated, relative
# ProtectSystem=strict also requires the deploy dir on ReadWritePaths for the restore path.
```

Unset or non-absolute `PANEL_COMPOSE_DIR`, or a compose/env file that is absolute or escapes it, makes the backup RPCs fail closed (`forbidden`), so the UI degrades to a clear error rather than running from an unexpected directory. `backup_restore` hands the same target to `scripts/restore.sh` through `COMPOSE_FILE`, `COMPOSE_ENV_FILES` and `ENV_FILE`.

A bridge installed with the defaults looks for `docker/compose.yml` and `.env`, which a stand checkout does not have (it deploys `docker/compose.stand.yml` with `.env.stand` and `.release.env`), so `backup_run` fails there with a missing env file. Point the running unit at the stand files without reinstalling:

```bash
sudo mkdir -p /etc/systemd/system/panel-host-bridge.service.d
printf '[Service]\nEnvironment=PANEL_COMPOSE_FILE=docker/compose.stand.yml\nEnvironment=PANEL_COMPOSE_ENV_FILES=.env.stand,.release.env\n' \
  | sudo tee /etc/systemd/system/panel-host-bridge.service.d/stand.conf
sudo systemctl daemon-reload && sudo systemctl restart panel-host-bridge
```

The stand also needs `RESTIC_PASSWORD` in `.env.stand` (`openssl rand -hex 32`) and one `docker compose --profile backup up -d backup` so the restic repository is initialised; `backup_run` and the `0 3 * * *` cron then write snapshots to it.

**Acceptance procedure (full `down -v` recovery).** This is the manual proof that a total-loss restore works. It destroys the live stack — run it only against a scratch host or a copy of production:

```bash
docker compose --profile backup up -d backup      # start the backup service
docker compose --profile backup run --rm --entrypoint /usr/local/bin/backup backup   # force one snapshot now
docker compose --profile backup down -v            # stop everything, drop the volumes
rm -rf data/postgres/* data/redis/*                # bind mounts survive `down -v`; wipe them too
docker compose up -d postgres redis                # fresh, empty databases
scripts/restore.sh --apply                          # restore from the restic repository
```

Because the panel's volumes are host bind mounts (`type=none, o=bind`), `down -v` removes the volume definitions but leaves `${DATA_DIR}/{postgres,redis}` on disk; the `rm -rf` step is required to genuinely simulate data loss. The automated equivalent — build the image, dump, snapshot, `down -v`, restore, assert the seeded row and key survive — runs on every CI push via [`scripts/test-backup-restore.sh`](../../scripts/test-backup-restore.sh) in the `docker` job.

The full-stack version of this procedure is scripted in [`scripts/test-fullstack-down-v.sh`](../../scripts/test-fullstack-down-v.sh): it brings the **whole** compose stack up, seeds a canary, snapshots, runs the literal `down -v`, restores with `scripts/restore.sh --apply`, then asserts the api `/health` endpoint returns 200 (panel operational) and the seeded Postgres row + Redis key survived. It is **run-deferred** — the destructive whole-stack cycle exceeds the standard hosted runner's 2 vCPU / 8 GB / 14 GB envelope (see #219) — so it is **not** wired into CI and refuses to run unless explicitly opted in on a scratch host with Docker and ample RAM:

```bash
RUN_FULLSTACK_DOWN_V=1 bash scripts/test-fullstack-down-v.sh
```

## See also

- [`setup.md`](./setup.md) — initial host setup including first-owner claim.
- [`environment-variables.md`](./environment-variables.md) — full `.env` reference.
- [`migrations.md`](./migrations.md) — database migration workflow.
- [`monitoring.md`](./monitoring.md) — observability and diagnostics.
- [`docs/components/bridge/README.md`](../components/bridge/README.md) — bridge daemon details.
