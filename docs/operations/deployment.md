# Deployment

Single-host deployment model. The entire panel stack runs via `docker compose up -d` on one Linux machine. The Go host bridge runs outside Docker as a systemd service.

## Prerequisites

- Ubuntu 22.04 / 24.04 LTS or Debian 12.
- Docker Engine 24+ with Compose v2 (`docker compose version`); the dev stand deployed by `infrastructure/operations/deploy-stand.sh` needs Engine 25+ (healthcheck `start_interval`).
- The Go version in `apps/bridge/go.mod` if building the bridge locally (binary can also be pre-built in CI).
- ~50 GB free disk for the `squad-depot` volume.
- `sudo` access on the host.

The `infrastructure/operations/install-host-bridge.sh` script handles all one-time host setup. Run it before starting the stack. If `.env` already exists, the installer synchronizes `DATA_DIR` and `PANEL_GID` so compose bind mounts and bridge peer checks match the host.

## dev stand

The development stand (its origin is `vars.STAND_URL` of the `stand` environment) is not production: every push to `dev` runs there within minutes, **without tests** — `ci` verifies the code only once `dev` is fast-forwarded to `master` ([ci.md](../development/ci.md)). A broken stand is fixed forward on `dev` or rolled back (below).

[`infrastructure/docker/compose.stand.yml`](../../infrastructure/docker/compose.stand.yml) runs the same services as an install: both take every service from [`infrastructure/docker/compose.base.yml`](../../infrastructure/docker/compose.base.yml) and add only what differs (see [Compose files](#compose-files)) — on the stand the release images, the migrator outside `up`, fixed ports, named volumes for postgres/redis/caddy and the `stand` profile of the Caddyfile (DNS-01 through DuckDNS). `scripts/infra.test.ts` renders both with `docker compose config` and fails on any difference between the two deployments that it does not list as intended. The host's secrets live in `.env.stand` (from `.env.example`, `chmod 600`), which also needs `PANEL_GID` and `DATA_DIR` matching the `panel` group and data tree of `install-host-bridge.sh`; the deploy turns the secrets into [Docker secret files](environment-variables.md#docker-secrets) for the containers. The running release is recorded in `.release.env` (the one before it in `.release.prev.env`), so every compose command on the host reads both env files (Compose 2.17+):

```bash
cd ~/apps/squad-admin-panel
docker compose --env-file .env.stand --env-file .release.env -f infrastructure/docker/compose.stand.yml ps
```

### How a push reaches the stand

[`deploy.yml`](../../.github/workflows/deploy.yml) runs one `deploy` job on the self-hosted `squad-deploy` runner on the stand host, in the `stand` environment, one at a time and never cancelled mid-flight (GitHub keeps only the newest pending run, so a merge wave deploys its last commit once). Pushes that only touch Markdown or `docs/` do not deploy. No registry and no SSH are involved:

1. **Resolve the commit.** A push deploys its SHA; a dispatch's `sha` must be a full 40-hex SHA contained in `dev`.
2. **Build.** `TAG=<sha> docker buildx bake --file infrastructure/docker/docker-bake.hcl --load release` builds `api`, `web`, `workers` and `caddy` on the bounded `stand-build` BuildKit builder (the step before it runs [`ensure-builder.sh`](../../infrastructure/operations/ensure-builder.sh), which creates it on first use with 4 cores, 5 GB and 3 parallel steps, so a deploy cannot starve the host), so its layer cache stays warm between deploys (the first deploy on this model, api and web cold: 3 min 08 s end to end; the first one on a new `stand-build` builder is cold again).
3. **Release.** [`infrastructure/operations/deploy-release.sh`](../../infrastructure/operations/deploy-release.sh) re-tags each image by content as `squad-panel/<image>:img-<first 20 hex of the image id>` — an unchanged image keeps its reference, so its containers are not recreated — rsyncs the checkout into `~/apps/squad-admin-panel` (keeping `.env*`, `.release*`, `data`, `node_modules`, `.next` and `dist`; it refuses an app directory that holds a `.git`, since that directory is a deploy target, not a checkout) and execs that commit's `infrastructure/operations/deploy-stand.sh`. Everything else in the app directory, the Caddyfile included, is a deploy output: each deploy replaces it with the tracked file (`rsync --delete`), so a hand edit on the host would be lost at the next push to `dev`. `deploy-release.sh` therefore compares the app directory's Caddyfile with the `CADDYFILE_SHA` the last release recorded in `.release.env` and, when they differ, prints the diff and exits 1 before touching an image or the directory. Change it in git, never in place.
4. **Deploy.** [`infrastructure/operations/deploy-stand.sh`](../../infrastructure/operations/deploy-stand.sh) compares the release with `.release.env` and touches only what differs:

   | Differs from the running release | What the deploy does |
   |---|---|
   | nothing — same images, migrations, Caddyfile, compose files and `.env.stand` | records the commit and exits before any Docker call |
   | an image | uses it; it must already be on the host (nothing is pulled), else the deploy fails before changing anything |
   | `packages/db/drizzle`, or the `PANEL_DB_USER` / `PANEL_DB_PASSWORD` login | `pg_dump -Fc` into `~/backups/panel-<UTC time>-<12-hex sha>.dump` (mode `0600`, newest 5 kept), then the migrator with `MIGRATE_LOCK_TIMEOUT_MS` (default 10000), which also provisions the login before the services that connect as it are recreated; a failed dump or migration stops the deploy before any app container is replaced |
   | a changed secret in `.env.stand` | rewrites the affected file under `PANEL_SECRETS_DIR` and recreates the services that mount it (`SECRETS_SHA`) |
   | the bridge's tmpfiles.d snippet | the api runs as uid 1000 once `/etc/tmpfiles.d/panel-host-bridge.conf` keeps `/run/squad-panel/rnsquadjs` at `root:panel 0770`, as uid 0 until then (`API_UID`, [below](#running-the-api-without-root)) |
   | `infrastructure/caddy/Caddyfile` | recreates `caddy` (`CADDYFILE_SHA`; a few seconds unreachable) |
   | `infrastructure/docker/compose.stand.yml`, `infrastructure/docker/compose.base.yml`, `.env.stand` | compose recreates the services whose configuration changed |

   Before it touches anything it generates a missing `REDIS_PASSWORD`, `REDIS_SIDECAR_PASSWORD`, `PANEL_DB_PASSWORD` or `PANEL_DB_USER` (`panel_app`) in `.env.stand`, writes the [secret files](environment-variables.md#docker-secrets) (`infrastructure/operations/write-secrets.sh`, the writer an install uses too), and runs the one-shots `media-permissions` and `rnsquadjs-permissions` (`compose run --rm --no-deps`): a failure of either, or an unreadable `.env.stand` value, fails the deploy before any container is recreated. It then runs `compose up -d --remove-orphans` (with `--profile backup` when `.env.stand` has a `RESTIC_PASSWORD`, so the backup service is reconciled too, see [Backup](#backup-optional)), waits up to `HEALTH_TIMEOUT` (180 s) for every recreated service to run and pass its healthcheck (a recreated api must also answer `/ready`; a recreated `backup` only has to run, and an unhealthy one is reported as a warning), probes `$STAND_URL/health` through Caddy on `127.0.0.1` with the public certificate, writes the release files, and removes panel images other than those of the running and the previous release. A failed deploy leaves `.release.env` untouched, so the next one redoes whatever is missing. It refuses Docker Engine older than 25 (healthcheck `start_interval`).
5. **Public health check.** The job polls `$STAND_URL/health` for about 60 s until it reports `"status":"ok"` with the `version` that `deploy-stand.sh` recorded as `APP_VERSION` in the app directory's `.release.env` (a release that keeps the api image keeps its version, so this is not always the release SHA); an old release still answering fails the step.

`/health` reports `APP_VERSION`, the commit that introduced the **running api image**; a push that leaves the api image alone keeps the older SHA there, which is why the check only requires `status: "ok"`. The deploy log's last line names both.

Release images: `infrastructure/docker/docker-bake.hcl` disables the BuildKit provenance and SBOM attestations, which embed the build time and would make every rebuild a new image. The `web` image ships Next's `output: 'standalone'` trace instead of a production `node_modules`; the `runtime` stages of the api, web and worker images start from the pinned Node image without corepack, pnpm, npm or setuid bits; the api, web and worker Dockerfiles share their `deps` and `builder` stages instruction for instruction, so the bake installs the workspace and runs one turbo build for all three once and each runtime copies its part of `/out` (`scripts/images.test.ts` keeps the stages equal and the api's copied packages equal to its dependencies); that builder keeps turbo's (and Next's) cache in BuildKit cache mounts. Measured on the stand host with a one-line change in `packages/shared-types`: 82 s and 232 CPU-seconds of the builder with one build per image, 68 s and 168 CPU-seconds shared (2026-10-28). Every release image carries `LABEL panel.preserve=true`, so the panel's «очистить docker» (Prune Docker) action spares them — it does clear the BuildKit cache, so the next deploy builds cold.

Contracts (`pnpm test:scripts`): `scripts/deploy-workflow.test.ts`, `deploy-release.test.ts`, `deploy-stand.test.ts`, `rebuild.test.ts`, `restore.test.ts`, `uninstall.test.ts`, and `scripts/infra.test.ts`.

### Deploy failures

The failed step of the `deploy` run names the cause:

- **Resolve the release commit** — the dispatched SHA is not 40-hex or not on `dev`.
- **Build the release images** — a Dockerfile or bake problem; `ci` builds the same targets after promotion.
- **Deploy the release** — `deploy-release.sh` or `deploy-stand.sh` refused or failed; the reason is the `fatal:` line of the step log.
- **Public health check** — the release started but the public `/health` did not answer `ok`; roll back (below).
- **Queued forever** — the `stand-deploy` runner is offline: `systemctl status actions-runner-stand-deploy` on the host.

### Rollback and redeploy

From GitHub, any commit on `dev`:

```bash
gh workflow run deploy.yml --ref dev -f sha=<40-hex sha on dev>
```

The workflow rebuilds that commit from the layer cache and deploys it like a push. On the host, without GitHub, the release before the running one:

```bash
cd ~/apps/squad-admin-panel && bash infrastructure/operations/rollback-stand.sh
```

[`infrastructure/operations/rollback-stand.sh`](../../infrastructure/operations/rollback-stand.sh) hands the images recorded in `.release.prev.env` (kept on the host by every deploy) to `deploy-stand.sh` and swaps the two release files — running it twice returns to where you started. The compose file, Caddyfile and schema stay those of the synced tree, and the next push to `dev` replaces the rollback.

Neither way undoes migrations: an older commit runs against the newer schema, which is why **every migration must stay compatible with the release before it** (add first, drop in a later release). Only when a migration itself destroyed data, restore the dump taken before it (this overwrites the whole database; stop the api and workers first):

```bash
docker compose --env-file .env.stand --env-file .release.env -f infrastructure/docker/compose.stand.yml \
  exec -T postgres pg_restore -U admin -d admin --clean --if-exists \
  < ~/backups/panel-<UTC time>-<12-hex sha>.dump
```

### Runners

[`infrastructure/operations/install-ci-runner.sh`](../../infrastructure/operations/install-ci-runner.sh) installs or reinstalls one runner: it downloads the pinned official actions runner (version and sha256 in the script), registers it with `--replace` using a one-hour token minted by `gh`, and writes the systemd unit `actions-runner-<name>.service` in `actions-runners.slice` (CPUQuota 500 %, MemoryLow 1G, MemoryHigh 5G, MemoryMax 7G — override with `RUNNER_CPU_QUOTA`/`RUNNER_MEMORY_LOW`/`RUNNER_MEMORY_HIGH`/`RUNNER_MEMORY_MAX` — Nice 10, OOMScoreAdjust 500, so the kernel sacrifices a CI process before a stand container). It bounds the invoking stand owner's T3 agent slice with the user-manager drop-ins `50-cpu.conf` and `60-memory.conf` in `~/.config/systemd/user/app-t3code-agents.slice.d/` (CPUQuota 400 %, MemoryHigh 7G, MemoryMax 8G, MemorySwapMax 2G — override with `OWNER_CPU_QUOTA`/`OWNER_MEMORY_HIGH`/`OWNER_MEMORY_MAX`/`OWNER_SWAP_MAX`) and removes the `user-<uid>.slice` drop-in of earlier releases, which throttled the T3 server too, so agent sessions cannot push the host into swap thrash ([ci.md](../development/ci.md#runners-and-trust-model)). It also installs `runner-maintenance.timer` (every 10 minutes, [`infrastructure/operations/runner-maintenance.sh`](../../infrastructure/operations/runner-maintenance.sh)): it restarts a runner whose service is down or has a duplicate listener, or that GitHub shows online and idle while a job for its labels has been queued for `RUNNER_STALL_MINUTES` (default 5; accepted range is a whole number from 1 to 999999, and any other value, including 0, a negative number or one with more than six digits, falls back to 5 with a warning; the listener stall [actions/runner#4444](https://github.com/actions/runner/issues/4444); the warning in the journal names the run, which you then cancel and dispatch again, see [ci.md](../development/ci.md#runners-and-trust-model)), removes the containers of a CI job left behind for more than 2 hours, caps hand-started test Postgres/Redis containers without a memory limit at 4 GB and stops them after 2 hours without a connection ([ci.md](../development/ci.md#leftover-containers)), trims BuildKit's cache to 30 GB, clears old runner temp files and Turbo entries, and logs a warning (`journalctl -t runner-maintenance`) above 85 % disk use. The queue check acts on a runner at most once per pass, for the first matching job (newest run first), so a job that only produced the warning hides a newer stalled job until you cancel it. If any GitHub API call fails, it logs one warning and skips the whole pass, and it ignores a job without a numeric run id, a creation time or labels, so an API error never restarts a healthy runner. One race remains: the `busy: false` answer of the API is a snapshot that can be a few seconds stale, so a runner that has just picked up a job can be restarted; the window is about a second and needs a job that was already queued for `RUNNER_STALL_MINUTES`. That queue check is off until `/etc/runner-maintenance.env` (root, mode 0600) holds `GH_TOKEN=<fine-grained token for this repository with read-only Actions and Administration permissions>`; the unit reads it as an optional `EnvironmentFile` and sets `RUNNER_REPO` to the repository the installer registered the runners for. Remove the file to switch the check off. Run it on the stand host as the stand owner (not root; it uses sudo), with `gh` authenticated as a repository admin and Docker installed:

```bash
bash infrastructure/operations/install-ci-runner.sh deploy     # stand-deploy, label squad-deploy, runs as the stand owner
bash infrastructure/operations/install-ci-runner.sh ci 1       # stand-ci-1, label squad-ci, runs as system user gha-ci
bash infrastructure/operations/install-ci-runner.sh ci 2       # stand-ci-2
```

The `ci` role creates the `gha-ci` system user (home `/var/lib/gha-ci`) and adds it to the `docker` group; the trust model behind that is in [ci.md](../development/ci.md#runners-and-trust-model). Re-running the same command upgrades or repairs a runner in place; check one with `systemctl status actions-runner-<name>` and `journalctl -u actions-runner-<name>`. To remove a runner, stop and disable its unit, run `./config.sh remove --token <token>` in `/opt/actions-runner/<name>` as its user (token: `gh api -X POST repos/seregatipich/squad-admin-panel/actions/runners/remove-token --jq .token`), and delete the directory.

### One-time setup

**On the stand host:** Docker Engine 25+ with Compose 2.17+, `git`, `rsync`, `curl`, `jq`, `gh`; the host bridge (`install-host-bridge.sh`); and `~/apps/squad-admin-panel/.env.stand`, which besides the secrets names the stand itself — `APP_DOMAIN=<host name>` and `PANEL_PUBLIC_URL=https://<host name>` (compose, Caddy and the deploy's health probe read them). Then install the three runners (above).

**On GitHub:** create the environment `stand` (Settings → Environments) with the deployment branch policy *Selected branches* → `dev` and the variable `STAND_URL` (the stand's public origin, `https://<host name>`). It needs no secrets.

**Migrating from the SSH deploy.** A host that was deployed through the old forced-command SSH key and GHCR keeps leftovers nothing uses any more; remove them once the first runner deploy is green:

- the `restrict,command="$HOME/bin/panel-deploy" …` line in the stand owner's `~/.ssh/authorized_keys`;
- `~/bin/panel-deploy` and the fetch checkout `~/apps/squad-admin-panel-src`;
- a `.git` in `~/apps/squad-admin-panel` left by a first deploy with `git clone`: `mkdir -p ~/backups && mv ~/apps/squad-admin-panel/.git ~/backups/` (the deploy refuses the directory while it is there);
- the read-only repository deploy key (`~/.ssh/panel_repo_deploy*` on the host and its entry under the repository's Settings → Deploy keys);
- the `STAND_SSH_TARGET` variable and the `STAND_SSH_KEY` / `STAND_SSH_KNOWN_HOSTS` secrets of the `stand` environment;
- optionally the `squad-panel-*` packages in GHCR and the `ghcr.io/seregatipich/squad-panel-*` images on the host (`docker image ls 'ghcr.io/seregatipich/*'`).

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

Three more migrations need a step when you roll back past them or apply them late: 0160 widens a seeded `Intern` holder to the full derived key set on a release older than #205 unless the role is emptied or loses `panel_access` first, 0141 makes server delete fail on a release older than #137 until its constraint is dropped, and 0117 locks the default partitions of `chat_messages`, `bonus_transactions` and `combat_events` on a database that lacks months. See "Rollback and lock notes for specific migrations" in [`migrations.md`](./migrations.md).

## Container topology

| Service | Image | Notes |
|---|---|---|
| `caddy` | `caddy:2-alpine@sha256:…` | TLS termination + reverse proxy. Ports 80 + 443. `/metrics` and `/ready` answer 404 here. |
| `api` | `infrastructure/docker/api.Dockerfile` | Fastify 5, port 3000 (internal only). |
| `web` | `infrastructure/docker/web.Dockerfile` | Next.js 16 SSR, internal only, proxied by Caddy. |
| `migrator` | `infrastructure/docker/api.Dockerfile` | One-shot: runs Drizzle migrations then exits. |
| `media-permissions` | `infrastructure/docker/api.Dockerfile` | One-shot on every `up`, before `api`: puts the `media_data` tree in the `panel` group and makes its directories group-writable, then exits (see [Container hardening](#container-hardening)). |
| `rnsquadjs-permissions` | `infrastructure/docker/api.Dockerfile` | One-shot on every `up`, before `api`: brings the RNSquadJS sidecar config tree `/run/squad-panel/rnsquadjs` to `root:panel 0770` (the root and each server's directory) and removes a stale `config.json.tmp`, then exits ([Running the api without root](#running-the-api-without-root)). |
| `postgres` | `postgres:18-alpine@sha256:…` | Port 5432, published on `127.0.0.1` only (for the host-network `worker-rcon`); containers reach it on the internal `data` network ([Networks](#networks)). |
| `redis` | `redis:8-alpine@sha256:…` | Port 6379, published on `127.0.0.1` only (for `worker-rcon` and the host-network rnsquadjs sidecars); containers reach it on the internal `data` network. Append-only persistence (the stand too). Password required (`REDIS_PASSWORD`); the sidecars use the restricted ACL user `rnsquadjs` (`REDIS_SIDECAR_PASSWORD`). |
| `worker-log-ingest` | `infrastructure/docker/worker.Dockerfile` | Tails squad container logs via bridge, writes events to Redis Streams. |
| `worker-rcon` | `infrastructure/docker/worker.Dockerfile` | `--network host`: Squad's RCON listens on the host loopback, so it reaches postgres and redis on their published `127.0.0.1` ports. RCON poller. |
| `worker-config-sync` | `infrastructure/docker/worker.Dockerfile` | Consumes Admins.cfg sync events and writes managed role/group segments. |
| `worker-audit-archiver` | `infrastructure/docker/worker.Dockerfile` | Stub: publishes a heartbeat only; archiving `audit_log` rows older than 90 days is planned, not implemented. |
| `worker-event-partition` | `infrastructure/docker/worker.Dockerfile` | Monthly Postgres partition rotation. |
| `worker-role-expirer` | `infrastructure/docker/worker.Dockerfile` | Clears expired player roles and enqueues Admins.cfg sync. |
| `worker-metrics-sampler` | `infrastructure/docker/worker.Dockerfile` | Samples `host_metrics` via bridge every 15 s, writes to `host:metrics` stream. |
| `backup` (optional) | `infrastructure/docker/restic.Dockerfile` (`mazzolino/restic:1.8.2@sha256:…`) | Profile `backup`. Daily restic snapshot of logical postgres + redis dumps. Defined in both compose files. |

Every third-party image — in the compose files and in every Dockerfile `FROM` — is pinned by digest, and the stand's Caddy DuckDNS module by version (#47). Dependabot's `docker` and `docker-compose` ecosystems propose the bumps; `scripts/infra.test.ts` (compose) and `scripts/images.test.ts` (Dockerfiles) fail on an unpinned image.

### Container hardening

Every panel container (`caddy`, `migrator`, `api`, `web`, all workers, the two permission one-shots) runs with `cap_drop: [ALL]` and `no-new-privileges` (the `x-hardening` fragment of both compose files); `postgres`, `redis` and `backup` also drop every capability and get `no-new-privileges`, but their entrypoints start as root, so each adds back a short list (below). Capabilities come back only where a service needs one: `caddy` gets `NET_BIND_SERVICE`, `postgres` gets `CHOWN`, `FOWNER`, `SETUID`, `SETGID` (the entrypoint fixes the ownership of the data directory and drops to uid 70) and `DAC_READ_SEARCH` (`find` must read a data directory it does not own, otherwise a restart on an existing volume dies with `Permission denied`), `redis` gets `CHOWN`, `SETUID`, `SETGID` and `DAC_OVERRIDE` (the root one-off containers of `infrastructure/operations/restore.sh` move the dataset aside in `/data`, which the redis user owns), `backup` gets `DAC_READ_SEARCH` only (restic reads the media files, owned by the api's uid with mode `0640`/`0600`; the dumps and the repository are root's own), `api` gets `CHOWN` (inert at uid 1000, where it has no effective capability; it matters only while `API_UID` is 0, see [Running the api without root](#running-the-api-without-root)), and the `media-permissions` and `rnsquadjs-permissions` one-shots get `CHOWN`, `FOWNER` and `DAC_READ_SEARCH`. The `web`, `api` and `worker` images declare `USER node`, so `web`, the migrator and every worker without a reason otherwise run unprivileged. The api, the migrator and every worker run as `1000:${PANEL_GID}` (the image's `node` user; the api's uid is `API_UID`, default 1000): the bridge checks only the primary GID, and the stand's [secret files](environment-variables.md#docker-secrets) are group-readable by the panel group. The panel group grants nothing else to a worker, because the bridge socket directory is mounted only into the bridge clients.

Uid 0 is left to the services whose image or job needs it, and `scripts/infra.test.ts` pins the list:

- `media-permissions` and `rnsquadjs-permissions` (`0:0`, network `none`, `CHOWN`/`FOWNER`/`DAC_READ_SEARCH`): the one-shots below. They only `chgrp` and `chmod`, never `chown`, so whatever a uid-0 api wrote stays its own.
- `caddy`, `postgres`, `redis` and `backup` start as root because their images do, each with the short capability list above: Caddy binds ports 80/443 in the container, the postgres and redis entrypoints fix the ownership of their data directory and then drop to uid 70 and 999, and restic runs as root in its image against a repository and dumps that root owns. `web` has no `user:` and runs as the image's `node` user.

The one-shots run on every `up`, before the services that need what they do:

- `media-permissions` (before `api`): `chgrp ${PANEL_GID}` on every directory and file of `media_data` that is in another group and `chmod g+rwx` on every directory that lacks it. The api (uid 1000, group panel) can then create month directories and files in the volume a uid-0 api filled, and delete files there; both depend on group write on the directory, not on owning the files.
- `rnsquadjs-permissions` (before `api`): `chgrp ${PANEL_GID}` and `chmod 0770` on `/run/squad-panel/rnsquadjs` and on each server's directory below it (not on `sock`, which belongs to the sidecar's uid 1001, and not on `config.json`, which the bridge re-owns at launch), and removes a `config.json.tmp` a crashed uid-0 api left behind.

On the stand `infrastructure/operations/deploy-stand.sh` runs both once more before it recreates anything, so a failure ends the deploy while the old containers still run. The api creates the `<yyyy>/<mm>` media directories `0775` itself; `media-permissions` covers older ones, a restore and `rebuild.sh`. `worker-diag-flush` keeps `group_add: [${JOURNAL_GID}]`, the host's `systemd-journal` group, which may read the journal files (`0640 root:systemd-journal`). It does not use the bridge, so `group_add` is fine there. With a wrong `JOURNAL_GID`, `journalctl` does not fail, it silently returns nothing, so check the forwarder after changing it: `docker compose exec worker-diag-flush journalctl -u panel-host-bridge -n 1` must print an entry.

Every panel container also runs with `read_only: true` and an in-memory `tmpfs` at `/tmp` (the same `x-hardening` fragment); `web` adds a tmpfs at `/app/apps/web/.next/cache` owned by uid 1000 for the Next.js cache. The services only write to their volumes and bind mounts (checked with `docker diff` on the stand), so nothing else needs to be writable. `postgres` and `redis` are read-only too (`postgres` adds a tmpfs at `/var/run/postgresql` owned by uid 70 for its socket; both write only their data volume), so only `backup` keeps a writable root filesystem (`scripts/infra.test.ts` pins this list).

Docker SIGKILLs a container 10 s after SIGTERM unless `stop_grace_period` says otherwise, so every long-running service sets one: workers `30s` (`worker-scheduler` `130s`, it waits for a running tick), `api`, `web` and `redis` `30s`, and `postgres` `60s` (it stops on SIGINT and, with `shared_buffers=1GB`, needs time to checkpoint; a kill forces crash recovery on the next start). `scripts/infra.test.ts` pins them. The stand's `caddy` has the same healthcheck as `infrastructure/docker/compose.yml`: it probes Caddy's HTTP-to-HTTPS redirect on port 80 inside the container, so a dead Caddy shows as unhealthy and the deploy waits for it.

Resource limits are sized from the usage measured on the stand after two days of uptime (api 88 MiB, web 120 MiB, caddy 45 MiB, redis 126 MiB, postgres 1.0 GiB, workers 20-50 MiB and `worker-diag-flush` 116 MiB, CPU 0-6 %), with generous headroom: workers `mem_limit: 512m` / `cpus: 1.0` (the `x-worker-limits` fragment), `api` and `web` `1g` / `2.0`, `caddy` `256m`, `postgres` `4g` (no CPU limit), `redis` `1g`, `backup` `512m` / `1.0`. Redis also starts with `--maxmemory 768mb --maxmemory-policy noeviction`: a full Redis rejects writes instead of silently evicting stream entries, and requirepass, the `rnsquadjs` ACL user and the AOF are unchanged. To change a limit, edit the value in both `infrastructure/docker/compose.yml` and `infrastructure/docker/compose.stand.yml` (the contract test asserts them), then redeploy; a service that is killed with exit code 137 and `OOMKilled: true` in `docker inspect` needs a higher `mem_limit`.

### Networks

Both deployments declare five networks (the project name prefixes them, `squad-admin-panel_data` and so on); `scripts/infra.test.ts` asserts which service is on which one, from the rendered configuration.

| Network | Internal | Members | Purpose |
|---|---|---|---|
| `edge` | no | `caddy` | The public side: ports 80/443 (stand: 443) are published here, Caddy gets its certificates and reaches SquadCalc through it. |
| `app` | yes | `caddy`, `web`, `api` | The reverse-proxy path only: Caddy to `web` and `api`, `web` to `api`. |
| `data` | yes | `postgres`, `redis`, `migrator`, `api`, every worker except `worker-rcon`, `backup` | Everything that talks to a database, with no route out. |
| `egress` | no | `api`, `worker-ban-sync`, `worker-discord`, `worker-log-ingest`, `worker-steam-refresh`, `backup` | Outbound only: Steam and Discord APIs, ban-list sources, SSH log sources and the GeoIP download, a remote restic repository. No database is attached to it. |
| `loopback` | no | `postgres`, `redis` | Nothing but the two databases. Docker publishes a port only for a container on a non-internal network, and `worker-rcon` (host network: Squad's RCON listens on the host loopback) and the rnsquadjs sidecars (`--network host`) reach postgres and redis on `127.0.0.1:5432` and `127.0.0.1:6379`. |

So `caddy` and `web`, the services that take untrusted input, have no route to postgres or redis; a worker that never calls the internet cannot call out; no worker publishes a port; and the databases publish only on the host loopback, which is why the stand's ports `127.0.0.1:5432` and `127.0.0.1:6379` stay. The api and Caddy still reach the host through `host.docker.internal` (RCON, SquadCalc) over their routable network; the host firewall decides which ports answer there, as before. The image-builder services of the `images` profile have no network. On a running stack, `docker inspect -f '{{json .NetworkSettings.Networks}}' <container>` shows a container's networks, and `docker compose config --format json | jq '.services | map_values(.networks)'` the configured layout. A worker that starts calling the internet needs `egress` in `infrastructure/docker/compose.base.yml` and in the list of `scripts/infra.test.ts`. The first deploy after the networks were introduced recreates every container once (postgres and redis included); the old `squad-admin-panel_default` network stays unused and can be removed with `docker network rm squad-admin-panel_default`.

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

The schema belongs to `admin`, the superuser the postgres image creates, and only the `migrator` and `worker-event-partition` (which creates and drops partitions) connect as it. With `PANEL_DB_USER` and `PANEL_DB_PASSWORD` set, the migrator provisions that login on every run ([`packages/db/src/app-role.ts`](../../packages/db/src/app-role.ts)): no SUPERUSER/CREATEDB/CREATEROLE, owns no table, DML on the application tables, only `SELECT`/`INSERT` on `audit_log` and `config_versions`, and default privileges for tables later migrations create. The `api` and the other workers then connect as it, so neither SQL injection nor code execution in them can switch the append-only triggers off, change the schema or run `COPY … TO PROGRAM`. Both variables are required: the compose files refuse to render without them. `infrastructure/operations/bootstrap.sh` sets both for new installs and adds them to an existing `.env`; `infrastructure/operations/deploy-stand.sh` adds `panel_app` and a generated password to `.env.stand` when they are missing, and runs the migrator (after a database dump) before it recreates the services whenever the login or `packages/db/drizzle` changed, so an existing stand needs no manual step. On an install updated by hand, run `docker compose run --rm migrator` once **before** the services restart.

### Bridge daemon (host, not Docker)

`panel-host-bridge` runs as a systemd service outside compose. It listens on `/run/panel-host-bridge/bridge.sock` (Unix socket, 0660 `root:panel`). Containers that need bridge access bind-mount the socket and run with primary GID = `panel` GID.

### Running the api without root

The `api` runs as `${API_UID:-1000}:${PANEL_GID}` and keeps `CAP_CHOWN` only for the fallback below. It writes two things: the RNSquadJS sidecar config under `/run/squad-panel/rnsquadjs` (a host path, not a volume) and the media volume. Both are prepared by the [one-shots](#container-hardening) before it starts, and the bridge owns the permissions of the sidecar tree afterwards (`root:panel 0770` on the root and each server's directory, `root:1001 0640` on `config.json`, asserted on every sidecar launch; [details](../components/bridge/api.md#rnsquadjs-sidecar-config-tree)).

The bridge that does this is installed on the host by `sudo ./infrastructure/operations/install-host-bridge.sh`, which a deploy does not run: its only root step is `sudo -n infrastructure/operations/sync-bridge-inputs.sh`, so every stand deploy needs passwordless `sudo -n` for that script ([Backup/restore from the panel UI](#backuprestore-from-the-panel-ui-infra-8-p1)). It is also what makes the 0770 root survive a reboot: its tmpfiles.d snippet `d /run/squad-panel/rnsquadjs 0770 root panel -`. An older snippet (`0755 root root`) resets the directory at boot, after which a non-root api cannot create a server's directory, and an older bridge cannot open a directory a non-root api created, so a sidecar launch would fail. `infrastructure/operations/deploy-stand.sh` therefore decides per deploy: it sets `API_UID=1000` in `.release.env` when `/etc/tmpfiles.d/panel-host-bridge.conf` has the 0770 line, and `API_UID=0` (with a warning in the deploy log) when it does not, which is today's behaviour. The first deploy after the host has run the installer switches the api to uid 1000 by itself. An install always runs the installer through `infrastructure/operations/bootstrap.sh` and uses uid 1000.

| Combination | Works because |
| --- | --- |
| new bridge and snippet, api uid 1000 | the panel group writes the `0770` directories, the one-shot has aligned the existing ones, the bridge re-owns each directory and `config.json` at launch |
| new bridge, previous api image (uid 0) | the old api's `1001:1001 0600` file is re-owned to `root:1001 0640` at launch; the old api writes into the `root:panel 0770` directory as the owner (this is also the rollback case) |
| old bridge or snippet, `API_UID=0` | the api sets the group of `config.json` to 1001 itself (`CAP_CHOWN`), as before |

Host steps, once, with sudo (the stand shows the `API_UID` warning until then): `cd ~/apps/squad-admin-panel && sudo ./infrastructure/operations/install-host-bridge.sh` (it replaces `/usr/local/bin/panel-host-bridge` and installs and applies the tmpfiles.d snippet). Then push or redeploy; no restart by hand.

## Volumes

All named volumes are bind-mounted from `${DATA_DIR}` (set in `.env`). `install-host-bridge.sh` creates this directory tree automatically.

That is the install model. The stand ([`compose.stand.yml`](../../infrastructure/docker/compose.stand.yml)) keeps Postgres, Redis, the media, GeoIP and Caddy data in Docker named volumes it manages itself and binds only `backup_repo` and `backup_dump` under `${DATA_DIR}`, because the host bridge and `restore.sh` read those two from the host; the two models are not converged, and a volume is moved between them only by copying its data.

| Volume | Bind source | Contents |
|---|---|---|
| `postgres18_data` | `${DATA_DIR}/postgres18` | Postgres WAL + data files; mounted at `/var/lib/postgresql`, the cluster lives in `18/docker` below it ([upgrade procedure](postgres-major-upgrade.md)). |
| `redis_data` | `${DATA_DIR}/redis` | Redis AOF. |
| `caddy_data` | `${DATA_DIR}/caddy-data` | TLS certificates. |
| `caddy_config` | `${DATA_DIR}/caddy-config` | Caddy auto-config. |
| `backup_repo` | `${DATA_DIR}/backup-repo` | Restic repository (optional). `rebuild.sh` and `uninstall.sh` keep it, and `backup-dump/`, unless the operator gives a second explicit confirmation. |
| `backup_dump` | `${DATA_DIR}/backup-dump` | Logical dumps the backup service snapshots; `restore.sh` stages restored dumps under `restore/`. Mode `0700` (dumps are `0600`): they hold password hashes, sessions and encrypted secrets. |
| `media_data` | `${DATA_DIR}/media` | Uploaded media written by `api`. `install-host-bridge.sh` makes the bind source `0770 root:panel`, and `media-permissions` keeps the tree in the `panel` group with group-writable directories. |
| `squad-depot` | `${DATA_DIR}/depot` | Steam-fetched Squad game files (~45 GB). Populated once by `depot_update`. Created by `install-host-bridge.sh` and re-created with the same bind by `rebuild.sh`, never implicitly by Docker. |

Per-server configs and saved state live at `/var/lib/squad-panel/` (a symlink to `${DATA_DIR}/servers/`) on the host, bind-mounted into each Squad container.

## TLS

Caddy handles TLS automatically. Set `TLS_ISSUER` in `.env`:

| Value | Behavior |
|---|---|
| `internal` (default) | Self-signed local CA. Good for dev and LAN deployments. |
| `acme` | Let's Encrypt (or other ACME CA). Requires a public DNS name in `APP_DOMAIN` and a valid `ACME_EMAIL`. |

### SquadCalc on the stand host

The `stand` profile of [`infrastructure/caddy/Caddyfile`](../../infrastructure/caddy/Caddyfile) has a second site, `calc.${APP_DOMAIN}`,
that terminates TLS for a **separate** service running on the stand host outside this stack:
[SquadCalc](https://github.com/sh4rkman/SquadCalc) (a static site) together with the relay
that links it to the AGS-17 timer overlay (`/relay/<code>` WebSocket). Caddy only proxies
to `SQUADCALC_UPSTREAM` (default `host.docker.internal:9910`, reachable through the `caddy`
service's `host-gateway` alias). DuckDNS resolves every subdomain of `APP_DOMAIN` to the host
and the same `DUCKDNS_TOKEN` answers the DNS-01 challenge, so no extra DNS record or secret
is needed. If nothing listens on the upstream, the subdomain answers `502` and the panel at
`APP_DOMAIN` is unaffected.

### Purepath staging on the stand host

The same `stand` profile serves `purepath.${APP_DOMAIN}` for the Purepath staging stack
([`purepathai-lab/purepath`](https://github.com/purepathai-lab/purepath)), which also runs on the stand host outside this
stack. Caddy owns ports 80/443, so it only terminates TLS and proxies to `PUREPATH_UPSTREAM`
(default `host.docker.internal:3010`). An install does not load the `stand` sites. The site is tracked in git; a copy that exists only in the host's Caddyfile is removed by the next deploy.

## First deploy

Preferred path:

```bash
git clone git@github.com:seregatipich/squad-admin-panel.git
cd squad-admin-panel

sudo ./infrastructure/operations/bootstrap.sh
```

Manual path:

```bash
git clone git@github.com:seregatipich/squad-admin-panel.git
cd squad-admin-panel

cp .env.example .env
# Fill APP_DOMAIN, PANEL_PUBLIC_URL, POSTGRES_PASSWORD, APP_ENCRYPTION_KEY,
# SESSION_SECRET, PANEL_DB_USER (panel_app), PANEL_DB_PASSWORD (openssl rand -hex 32),
# REDIS_PASSWORD, REDIS_SIDECAR_PASSWORD and RESTIC_PASSWORD
# Generate secrets: openssl rand -base64 32 (POSTGRES_PASSWORD must be URL-safe: openssl rand -base64 24 | tr -d '/+=' | head -c 32)
# Save APP_ENCRYPTION_KEY offline — losing it makes RCON passwords unrecoverable.

sudo ./infrastructure/operations/install-host-bridge.sh
# idempotent — creates panel group, systemd unit + socket, data tree, squad-depot volume,
# and updates DATA_DIR, PANEL_GID and JOURNAL_GID in .env when the file exists.

sudo usermod -aG panel "$USER" && newgrp panel

docker compose config --quiet
docker compose up -d --build
```

`migrator` runs before `api` starts. When `api` becomes healthy, Caddy begins routing. Open `https://${APP_DOMAIN}/setup`, enter `PANEL_SETUP_TOKEN` from `.env` and sign in via Steam — that first login becomes Owner ([setup.md](setup.md)). The first Owner session is then redirected through `/setup` to save the organization name.

## Staging deployment gate

Use the same single-host model for dev/staging as production. A staging host is ready only after these checks pass:

```bash
docker compose config --quiet
sg panel -c 'bash infrastructure/operations/verify-bridge.sh'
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

## Compose files

Every deployment runs the same services, defined once in [`infrastructure/docker/compose.base.yml`](../../infrastructure/docker/compose.base.yml). It is not run on its own: each deployment's compose file pulls every service in with `extends` and adds only what differs.

| File | Run by | Adds to the base services |
|---|---|---|
| [`infrastructure/docker/compose.yml`](../../infrastructure/docker/compose.yml) | an install (`COMPOSE_FILE` in `.env`, `infrastructure/operations/bootstrap.sh`, `rebuild.sh`, the host bridge) | `build:` of the one workers image (every worker service names the same image and build, `WORKER` picks the worker at start-up) and of the other panel images, the migrator in `up` (the panel services wait for it), host ports from `CADDY_HTTP_PORT`/`CADDY_HTTPS_PORT`/`POSTGRES_HOST_PORT`/`REDIS_HOST_PORT`, data volumes bound under `DATA_DIR`, Caddy's `APP_IP`/`TLS_ISSUER`, a required `RESTIC_PASSWORD`, the declaration of the [Docker secrets](environment-variables.md#docker-secrets) from `PANEL_SECRETS_DIR` |
| [`infrastructure/docker/compose.stand.yml`](../../infrastructure/docker/compose.stand.yml) | the dev stand (`infrastructure/operations/deploy-stand.sh`, its host bridge) | the release images (`API_IMAGE`, `WEB_IMAGE`, `WORKERS_IMAGE`, `CADDY_IMAGE`), the migrator only in the `migrate` profile, fixed ports, named volumes for postgres/redis/caddy, Caddy's DuckDNS settings and `CADDY_PROFILE=stand`, `start_interval` on the healthchecks, the declaration of the [Docker secrets](environment-variables.md#docker-secrets) from `PANEL_SECRETS_DIR`, an optional `RESTIC_PASSWORD`, `pull_policy: never` for host-built images |
| [`infrastructure/docker/compose.local.yml`](../../infrastructure/docker/compose.local.yml) | local development, layered on `infrastructure/docker/compose.yml` (`COMPOSE_FILE=infrastructure/docker/compose.yml:infrastructure/docker/compose.local.yml`) | `next dev` for `web` with the sources bind-mounted, plain Docker volumes for Caddy and Redis |

**Installs from before the `infrastructure/` layout.** The compose files moved from `docker/` to `infrastructure/docker/`, the Caddyfile to `infrastructure/caddy/` and the host scripts from `scripts/` to `infrastructure/operations/`. An install whose `.env` still says `COMPOSE_FILE=docker/compose.yml` sets it to `infrastructure/docker/compose.yml`, then reruns `sudo infrastructure/operations/install-host-bridge.sh` so the bridge's `PANEL_COMPOSE_FILE` and its `restore.sh` path follow. On the stand, the drop-in `/etc/systemd/system/panel-host-bridge.service.d/stand.conf` sets `PANEL_COMPOSE_FILE=infrastructure/docker/compose.stand.yml`.

A change to a service therefore goes into `infrastructure/docker/compose.base.yml` and reaches both deployments: its environment, its Docker secrets (`NAME_FILE` variables and `secrets:`), the `WORKER` of a worker and the Redis start command (AOF, no eviction, the sidecar ACL, an RDB converted into the AOF on the first start) are defined there once. A new service also needs its `extends` entry (and `build:` or `image:`) in both deployment files, which `scripts/infra.test.ts` checks. `extends` does not carry top-level `volumes:`, `networks:` or `secrets:`, so each deployment file declares the volumes it mounts, the five [networks](#networks) and the twelve secret files. `scripts/infra.test.ts` checks the effective services of both deployments (it resolves `extends`); to see exactly what a deployment runs, render it:

```bash
docker compose -f infrastructure/docker/compose.yml config                     # an install, with .env
docker compose --env-file .env.stand --env-file .release.env -f infrastructure/docker/compose.stand.yml config
```

[`infrastructure/caddy/Caddyfile`](../../infrastructure/caddy/Caddyfile) serves both deployments as well: the panel routes live once in its `(panel)` snippet, and `CADDY_PROFILE` (default `install`, `stand` in `infrastructure/docker/compose.stand.yml`) picks the sites that import it — `APP_DOMAIN` and `https://APP_IP` with `TLS_ISSUER` certificates, or `APP_DOMAIN`, `calc.APP_DOMAIN` and `purepath.APP_DOMAIN` with DuckDNS DNS-01 certificates, which only the stand's Caddy image (`infrastructure/docker/caddy-duckdns.Dockerfile`) can answer.

## Panel update procedure

The stack is `infrastructure/docker/compose.yml` (see [Compose files](#compose-files)); `COMPOSE_FILE=infrastructure/docker/compose.yml` in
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
docker compose build api web worker-rcon worker-log-ingest worker-config-sync worker-audit-archiver worker-event-partition worker-role-expirer worker-metrics-sampler
docker compose up -d
sudo ./infrastructure/operations/sync-bridge-inputs.sh "$PWD"   # the host bridge's copy of the compose and env files
```

Run that last line after every `git pull` and after any `.env` edit (for example `RESTIC_PASSWORD`): the bridge's backup and restore read only that copy.

Migrations run automatically when the `migrator` service starts as part of `docker compose up -d`. No manual migration step is needed for panel updates.

If the bridge binary changed:

```bash
cd apps/bridge && make build
sudo install -m 0755 bin/panel-host-bridge /usr/local/bin/panel-host-bridge
sudo systemctl restart panel-host-bridge.service
```

### Upgrade note: media publisher removed (#206)

`worker-media-publisher` (YouTube/Telegram fan-out) is gone. `infrastructure/operations/deploy-stand.sh` runs `compose up -d --remove-orphans`, which removes the old container; on another install run `docker compose up -d --remove-orphans` once. `YOUTUBE_*`, `TELEGRAM_*` and `MEDIA_PUBLISHER_*` in `.env` are no longer read and can be deleted. The `media_publications` and `media_publish_settings` tables stay in the schema for one release so a rollback still finds them; a later migration drops them.

### Upgrade note: diag-flush and the media tree without uid 0 (#157)

The first update that runs `worker-diag-flush` unprivileged and keeps the media tree group-writable needs:

- **`JOURNAL_GID` in `.env`.** Re-run `sudo ./infrastructure/operations/install-host-bridge.sh` (it writes the host's `systemd-journal` GID next to `PANEL_GID`), or add `JOURNAL_GID=$(getent group systemd-journal | cut -d: -f3)` by hand. Compose falls back to `999` without it, which is wrong on many hosts and leaves the journald forwarder silently empty. On the stand, `infrastructure/operations/deploy-stand.sh` writes it to `.env.stand` once.
- **Nothing else by hand.** The `media-permissions` one-shot moves the existing media tree to the `panel` group on the first `up` and repeats the check on every later one. It runs over every file, so the first run on a large tree takes a while; later runs touch only what is off. If it fails, `up` fails and `api` does not start: `docker compose logs media-permissions` names the path.

Rolling back needs nothing either: owners never change, and directories and files only gain the `panel` group and group write. With a newer compose file and an older api image (the images change, the compose file stays) the api image creates new month directories `0755` until the next `up` runs `media-permissions` again; nothing fails meanwhile.

With `${DATA_DIR}/media` on NFS, a `root_squash` export maps the one-shot's uid 0 to `nobody`, so it cannot change groups and fails. Prepare the tree on the NFS server instead (`chgrp -R <PANEL_GID>` and `find … -type d -exec chmod g+rwx {} +`) and export it so that uid 1000 in group `<PANEL_GID>` (the api) can write it, or keep the volume on local disk.

### Upgrade note: unprivileged api, network segmentation, required database login

An install updated from a release before these changes needs, once:

- **`sudo ./infrastructure/operations/bootstrap.sh`** (or the pieces by hand): it re-runs `install-host-bridge.sh` (the current bridge and tmpfiles.d snippet that keep `/run/squad-panel/rnsquadjs` writable for the panel group, which the uid-1000 api needs) and adds `PANEL_DB_USER` and `PANEL_DB_PASSWORD` to an `.env` that lacks them. Without them `docker compose up` stops with `PANEL_DB_USER_is_required`; the migrator provisions the login on the next `up`, before the services that use it.
- Nothing for the networks and the one-shots: `up` creates the new networks and recreates every container once, and the one-shots fix the media volume and the sidecar tree.

On the stand none of this is manual except the host bridge step, which until it is done only leaves the api as uid 0 ([Running the api without root](#running-the-api-without-root)). **Rolling back across this change.** `infrastructure/operations/rollback-stand.sh` keeps the newer compose file, which passes the secrets as `*_FILE` variables that only newer images understand (they read the files themselves; images of the release before that exported them through the `load-secrets` entrypoint, and still work), so `infrastructure/operations/deploy-stand.sh` refuses to start an api or workers image that does neither (it has no `panel.secret-files` label and no `load-secrets` entrypoint) instead of crashing every service. Roll back to a release from before the change with `gh workflow run deploy.yml --ref dev -f sha=<sha>`, which deploys that commit's own compose file and Caddyfile; its services read the same `.env.stand` (now with `PANEL_DB_USER`, already provisioned in the database). Rolling back between releases that both contain the change works as before: owners never change and directories only gain group write.

### Upgrade note: Docker secrets for an install (#152)

An install now hands its secrets to the containers the way the stand does: files under `/run/secrets` named by `*_FILE` variables, one workers image, and the stand's Redis start command. `sudo ./infrastructure/operations/bootstrap.sh` does the upgrade and is safe to repeat:

1. It saves the old `.env` as `.env.bak.<timestamp>-docker-secrets` (the output names the file and the rollback) before it touches it. The secret values stay in `.env` (the backup service and `restore.sh` read them there); nothing is rotated.
2. `infrastructure/operations/provision-secrets.sh` adds `PANEL_SECRETS_DIR` (`${DATA_DIR}/secrets`) and `SECRETS_SHA` to `.env` and writes the twelve secret files (mode `0640`, group `panel`, directory `0700`).
3. `docker compose build` builds the one workers image, `docker compose up -d` recreates the containers once: they carry the secrets as files, and Postgres and Redis keep their data directories.

After editing a secret or a `*_HOST_PORT` in `.env`, run `sudo ./infrastructure/operations/provision-secrets.sh .` and `docker compose up -d`: only the services that mount a changed secret are recreated.

**Rollback.** `cp -p .env.bak.<timestamp>-docker-secrets .env`, check out the previous release, `docker compose up -d --build`. The previous release reads the secrets from `.env`, which the upgrade left intact, so nothing else is needed; the `secrets/` directory is inert. Redis authenticates through the password file now, so `docker compose exec redis redis-cli` needs `REDISCLI_AUTH="$(cat /run/secrets/redis_password)"` in front of it (the commands in [monitoring](monitoring.md) and [troubleshooting](troubleshooting.md) show it).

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
sg panel -c 'bash infrastructure/operations/verify-bridge.sh'   # bridge RPC smoke test
curl -sk https://${APP_DOMAIN}/health          # {"status":"ok"}
docker compose exec api wget -qO- http://localhost:3000/ready   # {"status":"ok","checks":{"postgres":"ok","redis":"ok","bridge":"ok"}}
curl -skI https://${APP_DOMAIN}/api/docs        # API docs UI responds
```

The `/ready` endpoint returns 503 if Postgres or Redis is unhealthy (a failing bridge alone is `degraded` with HTTP 200). It reports only `ok`/`fail` per check; the reason is in the api log (`readiness check failed`). It is not reachable through Caddy (#47): every request costs a Postgres query, a Redis PING and a bridge RPC.

Caddy's access log (`docker compose logs caddy`) masks the bearer credentials that public flows carry in the URL: the upload token (`?token=` and `/upload/<token>`) is written as `[REDACTED]` in `request.uri` and in the `Referer` header (`format filter` in the `(panel)` snippet of `infrastructure/caddy/Caddyfile`, which both deployments serve; the API masks the same values in its logs and `http.5xx` diagnostic events). On the stand, the `calc.${APP_DOMAIN}` site masks the overlay relay session code the same way (`/relay/[REDACTED]?role=page`; `/relay/health` is masked too). A new public route that puts a credential in its URL needs its pattern added there; `scripts/infra.test.ts` pins the current set.

## Backup (optional)

Enable the `backup` profile:

```bash
docker compose --profile backup up -d backup
```

Requires `RESTIC_REPOSITORY` and `RESTIC_PASSWORD` in `.env`. The panel's backup buttons run through the host bridge, which reads its own root-owned copy of `.env`, so after setting or changing them (or any other `.env` edit) run `sudo ./infrastructure/operations/sync-bridge-inputs.sh "$PWD"` once ([details](#backuprestore-from-the-panel-ui-infra-8-p1)). Snapshots are taken daily at 03:00 UTC. Retention: 7 daily, 4 weekly, 6 monthly.

`infrastructure/docker/compose.yml` has no fallback for `RESTIC_PASSWORD` any more: while it is empty, every `docker compose` command against the file fails (#47) — the repository holds full database dumps. Generate one with `openssl rand -hex 32` (`infrastructure/operations/bootstrap.sh` does). A repository initialised while the old `changeme` fallback was in effect still opens only with `changeme`; rotate it: set `RESTIC_PASSWORD=changeme` in `.env`, run `docker compose --profile backup run --rm --entrypoint restic backup key passwd` (it prompts for the new password), then put the new password in `.env`. The stand's `backup` service in `infrastructure/docker/compose.stand.yml` is the same service with the same staging tree under `${DATA_DIR}`; there an empty `RESTIC_PASSWORD` does not block `docker compose` (the backup profile is opt-in) and restic refuses to run with it. `infrastructure/operations/deploy-stand.sh` therefore checks `.env.stand` itself: a `RESTIC_REPOSITORY` without a `RESTIC_PASSWORD` aborts the deploy before anything is touched, and an empty `RESTIC_PASSWORD` alone prints a `warning: ... this stand has no backups` line. With a `RESTIC_PASSWORD` set, every compose call of the deploy runs with `--profile backup` (a `COMPOSE_PROFILES` in the caller's shell is ignored), so `up -d --remove-orphans` creates and recreates the `backup` service like any other: a release that changes it reaches the running container, on the current networks and hardening. Before #208 the deploy ran without the profile, Compose left the container alone, and it kept a configuration from before the `data` network: `pg_dump -h postgres` could not resolve the host and five nightly runs failed. The deploy waits only for a recreated `backup` to be *running*, since its health reports the age of the last snapshot, which a deploy cannot fix; an `unhealthy` backup prints `warning: the backup service is running/unhealthy: ...` at the end of the deploy instead of failing it. The backup container's healthcheck is unhealthy while the password is empty.

### What is backed up

`RESTIC_BACKUP_SOURCES` is `/data /media /servers/configs`: the logical dump staging tree (`backup_dump`: `pg_dump -Fc`, the Redis RDB, archived server logs), the uploaded-media volume `media_data`, mounted read-only at `/media`, and the game servers' config directories `${DATA_DIR}/servers/configs` (the host's `/var/lib/squad-panel/configs`, one `<server uuid>/ServerConfig/` per server), mounted read-only at `/servers/configs`. The config directories are in the backup because `config_versions` records only the writes the panel makes: the game rewrites some files itself (`Bans.cfg`), files edited on the host never pass through the panel, and a lost directory could otherwise be rebuilt only file by file from the editor's history. They include `Rcon.cfg` and `License.cfg`, so the snapshot holds the RCON password and the server license; the repository is encrypted with `RESTIC_PASSWORD` like the database dumps it already holds.

Each dump is written to `admin.dump.partial` / `dump.rdb.partial` and moved over the previous one only when it is complete: a failing `pg_dump` stops the run before the `mv`, so the staging tree keeps the last good dump (before #208 a failed `pg_dump -f` truncated it to 0 bytes).

`infrastructure/operations/restore.sh` restores only `/data` (databases); put media back by hand with `restic restore <snapshot> --target <dir> --include /media` and copy it into the volume. Left out on purpose:

| Volume / path | Why it is not backed up |
|---|---|
| `postgres18_data`/`pgdata18`, `redis_data`/`redisdata` | Covered by the logical dumps; a copy of live WAL/AOF files is not restorable reliably. |
| `caddy_data` | TLS certificates and the ACME account; re-issued through DNS-01 on the next start (mind the Let's Encrypt rate limits after a total loss). |
| `caddy_config` | Caddy auto-config cache. |
| `geoip_data`, `GEOIP_DB_DIR` | Downloaded GeoIP databases, re-fetched by the worker. |
| Squad game files (`squad-depot`, server installs) | Re-downloaded by SteamCMD. |
| `${DATA_DIR}/servers/saved` (`/var/lib/squad-panel/saved/<uuid>`) | The game's own runtime state and logs (`SquadGame/Saved`): rewritten every match, regenerated by the game, and the logs that matter are archived into `backup-dump/log-archive` before the retention sweep removes them. Nightly snapshots of it would churn without making anything restorable that is not already covered. |

#### Restoring a server's config directory

Stop the server in the panel first (the game rewrites some files while it runs), then restore the directory from a snapshot into a scratch directory and copy it back. On the stand (an install drops the two `--env-file` flags and uses `-f infrastructure/docker/compose.yml`), from the app directory, with `<uuid>` the server's id and `<snapshot>` an id from `restic snapshots` or `latest`:

```bash
sudo mkdir -m 0700 /tmp/config-restore
docker compose --env-file .env.stand --env-file .release.env -f infrastructure/docker/compose.stand.yml --profile backup \
  run --rm --no-deps --cap-add CHOWN --cap-add FOWNER -v /tmp/config-restore:/restore --entrypoint restic backup \
  restore <snapshot> --target /restore --include /servers/configs/<uuid>
sudo ls -la /tmp/config-restore/servers/configs/<uuid>/ServerConfig        # check what came back
sudo rsync -a /tmp/config-restore/servers/configs/<uuid>/ /var/lib/squad-panel/configs/<uuid>/
sudo rm -rf /tmp/config-restore
```

The service drops every capability but `DAC_READ_SEARCH`; the one-off restore adds `CHOWN` and `FOWNER` back so restic can give the files their original owner and mode (without them it restores the content as root and exits 1). The scratch directory must be root's (`sudo mkdir`): the container's root has no `DAC_OVERRIDE` to write into anyone else's. `rsync -a` keeps the owner and mode restic restored; it adds and overwrites files but deletes none (add `--delete` to make the directory exactly the snapshot's). A file restored this way was not written by the panel, so its editor shows it as changed outside the panel until it is saved there again. To restore a single file use `--include /servers/configs/<uuid>/ServerConfig/<file>.cfg`.

### Integrity check

A snapshot that was written is not proof it can be read back. After every successful backup the service runs `infrastructure/docker/backup-check.sh` (`POST_COMMANDS_SUCCESS`), which on one weekday a week runs `restic check --read-data-subset=5%` (the repository structure plus 5% of the pack data, so the whole repository is read about every 20 weeks). Settings, all optional: `BACKUP_CHECK_WEEKDAY` (ISO weekday 1-7, default `7`; `every` checks after every backup, `off` disables it) and `BACKUP_CHECK_READ_DATA_SUBSET` (default `5%`; `1/10` or `100%` are valid restic values). A failing check logs `BACKUP_CHECK_FAILED: ...` on stderr (`docker compose --profile backup logs backup | grep BACKUP_CHECK_FAILED`), makes that backup run exit non-zero (a manual run from the panel reports it as failed), and leaves the container `unhealthy` in `docker compose ps` until a later check passes. An invalid `BACKUP_CHECK_WEEKDAY` fails the same way, so a typo never silently disables the check.

### Freshness and failed runs

A run that fails never takes a snapshot, so it also never reaches the integrity check: the signal for it is the age of the last successful snapshot. Every successful run (nightly or the panel's manual one, which shares the staging volume) touches `/data/last-successful-backup` (`POST_COMMANDS_SUCCESS`), and the healthcheck turns the container `unhealthy` once that file is older than `BACKUP_MAX_AGE_HOURS` (default `26`: one missed nightly run plus slack), printing `BACKUP_STALE: the last successful backup is <n> h old (limit 26 h)` into the health log (`docker inspect --format '{{json .State.Health}}' <backup container>`). The file lives on the persistent staging tree, so recreating or restarting the container does not reset the clock; on a staging tree that has none yet (a new install, or the first deploy of this check) the healthcheck creates it, so the limit counts from then. The stand deploy prints a warning while the backup is unhealthy (see [Backup](#backup-optional)).

The image's backup script skips a run while `/run/lock/backup.lock` exists and removes that lock only at its very end, so a command that fails under its `set -e` (a `pg_dump` that cannot reach the database, a failed check) used to leave the lock behind, and every later run logged `Backup already running, skipping` until the container restarted (#208). The service sets `POST_COMMANDS_EXIT: rm -f /run/lock/backup.lock`: the script's `EXIT` trap, installed right after it takes the lock, runs it on every exit of a run that holds the lock, and a run skipped because another one is in progress exits before the trap and leaves that lock alone. A `backup` process killed with `SIGKILL` (no trap) still leaves the lock; restarting the container clears it (the image's entrypoint removes it on start), and the freshness check reports the missing snapshots meanwhile.

Nothing forwards a scheduled run's failure to the panel's monitoring pages yet: the container log and health state are the signals. To repair a failed repository follow the commands restic prints (`restic repair packs`, `restic repair snapshots --forget`) and take a fresh backup.
| `redis` | `redis:8-alpine@sha256:…` | Port 6379, bound to `127.0.0.1` only. Append-only persistence (the stand too). Password required (`REDIS_PASSWORD`); the sidecars use the restricted ACL user `rnsquadjs` (`REDIS_SIDECAR_PASSWORD`). |

### Disaster-recovery restore (manual)

Restore is a deliberate host operation, run with [`infrastructure/operations/restore.sh`](../../infrastructure/operations/restore.sh) — it is **not** automated (CI only exercises the mechanism, see below). Run a dry run first; it lists the snapshots and mutates nothing:

```bash
infrastructure/operations/restore.sh                        # dry run — prints the plan and `restic snapshots`
infrastructure/operations/restore.sh --apply                # destructive — overwrites live Postgres + Redis (latest)
infrastructure/operations/restore.sh --apply --snapshot ID  # destructive — restore a specific restic snapshot id
```

`--apply` restores the selected snapshot (default `latest`; `--snapshot` takes a restic short/long id or `latest` and is regex-validated so it cannot smuggle arguments): it waits for `postgres` to be healthy, stages the snapshot's `admin.dump` and `dump.rdb` under `${DATA_DIR}/backup-dump/restore` and stops if either is missing — before anything live changes — then stops the running `worker-*` services, saves a safety `pg_dump` of the live database to `${DATA_DIR}/backup-dump/pre-restore/admin-<UTC time>.dump` (owner-only; the newest 3 are kept, and the path is printed; the restore stops here if the dump fails, before anything is dropped), runs `pg_restore --single-transaction --exit-on-error --clean --if-exists` (a failure rolls the whole restore back instead of leaving a half-dropped schema), and reloads the Redis dataset. The workers start again when the script exits, whether it succeeded or not. The api stays up: the bridge runs the restore for the api's request and cancels it if that connection drops. The reload runs inside a one-off container of the `redis` service, so it works for the bind-mounted `${DATA_DIR}/redis` and for the stand's named volume `redisdata` alike. The live Redis files are moved aside to `/data/pre-restore` inside that volume rather than deleted, put back if loading the new dataset fails, and removed once it succeeds; the one-off load and the AOF rewrite give up after `REDIS_READY_ATTEMPTS` (600) and `REDIS_REWRITE_ATTEMPTS` (2000) polls 0.3 s apart, or as soon as that `redis-server` exits. A `pre-restore` directory left in the Redis volume by an interrupted restore blocks the next one until an operator inspects and removes it. The one-off container runs as root, so `--apply` needs no host permissions on the Redis data. Redis is loaded via a one-off `redis-server` that reads the restored `dump.rdb` and rewrites it into an AOF, because the `redis` service runs with `--appendonly yes` and would otherwise ignore a bare `dump.rdb`.

### Backup/restore from the panel UI (INFRA-8-P1)

Operators with the `host:manage` permission get a **Настройки → Бэкапы** (Settings → Backups) page (`/settings/backup`) that lists the restic snapshots, triggers a manual backup, and restores a chosen snapshot behind a strong typed confirmation (the operator must type the snapshot's short id). The API container has no docker socket, so these operations go through the Go host bridge — new RPCs `backup_snapshots` (`restic snapshots --json`), `backup_run` (`docker compose --profile backup run --rm --entrypoint /usr/local/bin/backup backup`, the image's backup script: dumps, snapshot, retention and the integrity check, the same flow as the nightly cron) and `backup_restore` (wraps `infrastructure/operations/restore.sh --apply --snapshot <id>`) — behind the routes `GET/POST /api/v1/host/backups` and `POST /api/v1/host/backups/:id/restore` (audited `backup.run` / `backup.restore`).

Because the bridge shells out to `docker compose` and `infrastructure/operations/restore.sh` as root, its systemd unit must name the directory, the compose file and the env files, so the RPCs inherit `RESTIC_PASSWORD` and `POSTGRES_PASSWORD` from the deploy's own env files. The directory is not the checkout, which the unprivileged deploy user owns, but its root-owned mirror `/usr/local/lib/panel-host-bridge/deploy`: [`infrastructure/operations/sync-bridge-inputs.sh <checkout>`](../../infrastructure/operations/sync-bridge-inputs.sh) (root only) copies the compose file, every compose file it pulls in through `extends: { file: … }` or `include:` (on the stand `compose.stand.yml` and `compose.base.yml`), the env files and `restore.sh` there at the same relative paths, `root:root`, directories `0755`, compose files and `restore.sh` `0644`, env files `0600`. It checks every input first (missing, absolute, outside the checkout, behind a symlink, or a compose file with `env_file:` or `project_directory:` fails, naming it) and replaces each file by a rename, so a failed run leaves the previous mirror as it was. The installer runs it on every run (it warns and skips while an env file does not exist yet; `infrastructure/operations/bootstrap.sh` runs it again once it has written `.env`), and every stand deploy runs it twice, see below. On a base install re-run the installer, or `sudo infrastructure/operations/sync-bridge-inputs.sh "$PWD"`, after `git pull` or an `.env` edit ([Panel update procedure](#panel-update-procedure)): until then the backup RPCs use the previous files. Only the bridge's backup and restore read the mirror; Compose resolves `../caddy/Caddyfile` of the `caddy` service there to a file the mirror does not hold, which neither path ever starts. `infrastructure/operations/install-host-bridge.sh` writes all three into its drop-in (`panel-host-bridge.service.d/install.conf`); the compose file and env files default to the base install (`infrastructure/docker/compose.yml`, `.env`), and to the stand files when the checkout is a stand (no `.env`, but `.env.stand` and `infrastructure/docker/compose.stand.yml` present; the installer logs it). Both branches of the drop-in (`DATA_DIR` under or outside `/home`) write all three variables. On a stand the host facts `DATA_DIR`, `PANEL_GID` and `JOURNAL_GID` are synchronized into `.env.stand` instead of `.env`. `PANEL_COMPOSE_FILE` and `PANEL_COMPOSE_ENV_FILES` in the environment override the detection:

```bash
# base install (defaults)
sudo ./infrastructure/operations/install-host-bridge.sh
# the stand, explicitly (the same result as the detection)
sudo PANEL_COMPOSE_FILE=infrastructure/docker/compose.stand.yml PANEL_COMPOSE_ENV_FILES=.env.stand,.release.env \
  ./infrastructure/operations/install-host-bridge.sh
```

```ini
# generated drop-in — [Service]
Environment=PANEL_COMPOSE_DIR=/usr/local/lib/panel-host-bridge/deploy   # the root-owned mirror of the checkout's inputs
Environment=PANEL_COMPOSE_FILE=infrastructure/docker/compose.yml         # relative to PANEL_COMPOSE_DIR
Environment=PANEL_COMPOSE_ENV_FILES=.env                  # comma-separated, relative
# ProtectSystem=strict also requires the deploy dir on ReadWritePaths for the restore path.
```

Unset or non-absolute `PANEL_COMPOSE_DIR`, or a compose/env file that is absolute or escapes it, makes the backup RPCs fail closed (`forbidden`), so the UI degrades to a clear error rather than running from an unexpected directory. `backup_restore` hands the same target to `infrastructure/operations/restore.sh` through `COMPOSE_FILE`, `COMPOSE_ENV_FILES` and `ENV_FILE`.

`infrastructure/operations/deploy-stand.sh` reads the unit's effective environment (`systemctl show panel-host-bridge -p Environment`) and stops the deploy, before any Docker call, when `PANEL_COMPOSE_DIR`, `PANEL_COMPOSE_FILE` or `PANEL_COMPOSE_ENV_FILES` differ from the mirror and the files it deploys (`/usr/local/lib/panel-host-bridge/deploy`, `infrastructure/docker/compose.stand.yml`, `.env.stand,.release.env`); the message names both sets. Just before that check it refreshes the mirror with `sudo -n infrastructure/operations/sync-bridge-inputs.sh <checkout>` (without `sudo` when it runs as root), so every stand deploy needs passwordless `sudo -n` for that script (the deploy runner has it). It runs again right after the deploy records the new `.release.env`, so the mirror always holds the release that runs; a first deploy, which has no `.release.env` yet, runs only that second sync. A failed sync fails the deploy and names the command, except on a host whose bridge unit cannot be read, where it only warns like the unit check. The sync removes mirror files that are no longer inputs (a former base install's `.env`, for example) once the new set is in place, and copies each input with `cp -P`, refusing one that turned into a symlink. `infrastructure/operations/uninstall.sh` removes `/usr/local/lib/panel-host-bridge`. A unit it cannot read only produces a warning. Without the check a bridge installed with the base files would fail `backup_run` on a stand with a missing env file, at the moment the backup is needed. Re-running `sudo ./infrastructure/operations/install-host-bridge.sh` from the stand checkout fixes the unit. A hand-written drop-in works too and is no longer needed once the installer has run from the stand checkout (a drop-in that sorts after `install.conf`, such as `stand.conf`, wins over it):

```bash
sudo mkdir -p /etc/systemd/system/panel-host-bridge.service.d
printf '[Service]\nEnvironment=PANEL_COMPOSE_FILE=infrastructure/docker/compose.stand.yml\nEnvironment=PANEL_COMPOSE_ENV_FILES=.env.stand,.release.env\n' \
  | sudo tee /etc/systemd/system/panel-host-bridge.service.d/stand.conf
sudo systemctl daemon-reload && sudo systemctl restart panel-host-bridge
```

The stand also needs `RESTIC_PASSWORD` in `.env.stand` (`openssl rand -hex 32`); the next deploy then starts the `backup` service with its profile (see [Backup](#backup-optional)), whose entrypoint initialises the restic repository, and `backup_run` and the `0 3 * * *` cron write snapshots to it.

**Acceptance procedure (full `down -v` recovery).** This is the manual proof that a total-loss restore works. It destroys the live stack — run it only against a scratch host or a copy of production:

```bash
docker compose --profile backup up -d backup      # start the backup service
docker compose --profile backup run --rm --entrypoint /usr/local/bin/backup backup   # force one snapshot now
docker compose --profile backup down -v            # stop everything, drop the volumes
rm -rf data/postgres/* data/redis/*                # bind mounts survive `down -v`; wipe them too
docker compose up -d postgres redis                # fresh, empty databases
infrastructure/operations/restore.sh --apply                          # restore from the restic repository
```

Because the panel's volumes are host bind mounts (`type=none, o=bind`), `down -v` removes the volume definitions but leaves `${DATA_DIR}/{postgres,redis}` on disk; the `rm -rf` step is required to genuinely simulate data loss. The automated equivalent — build the image, dump, snapshot, `down -v`, restore, assert the seeded row and key survive — runs in every `ci` run via [`scripts/test-backup-restore.sh`](../../scripts/test-backup-restore.sh) in the `checks` job.

## See also

- [`setup.md`](./setup.md) — initial host setup including first-owner claim.
- [`environment-variables.md`](./environment-variables.md) — full `.env` reference.
- [`migrations.md`](./migrations.md) — database migration workflow.
- [`monitoring.md`](./monitoring.md) — observability and diagnostics.
- [`docs/components/bridge/README.md`](../components/bridge/README.md) — bridge daemon details.
