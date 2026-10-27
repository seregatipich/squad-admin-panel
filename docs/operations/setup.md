# Setup

## Host requirements

- Ubuntu 22.04 / 24.04 LTS or Debian 12. (The bridge uses Linux-only APIs. To only develop and run tests, macOS works too: see [local development](../development/local-development.md).)
- Docker Engine 24+ and Compose v2.
- Public IPv4 if you want the Squad server to appear in the community browser; LAN-only is fine for dev.
- ~50 GB free disk for the depot volume.

## First install

```bash
git clone git@github.com:seregatipich/squad-admin-panel.git
cd squad-admin-panel

cp .env.example .env
# Fill in: APP_DOMAIN, PANEL_PUBLIC_URL, POSTGRES_PASSWORD, APP_ENCRYPTION_KEY, SESSION_SECRET.
# PANEL_PUBLIC_URL must be the full public URL (e.g. https://squad-panel.example.com).
# It is required for Steam OpenID return_to host-binding.
# Generate secrets:
#   openssl rand -base64 32                                # APP_ENCRYPTION_KEY, SESSION_SECRET
#   openssl rand -base64 24 | tr -d '/+=' | head -c 32   # POSTGRES_PASSWORD (must be URL-safe)
# Save APP_ENCRYPTION_KEY OFFLINE — losing it makes encrypted secrets unrecoverable.
# STEAM_API_KEY is optional; without it player names fall back to "Player <last 4 of SteamID>".

sudo ./infrastructure/operations/install-host-bridge.sh
# Idempotent. Creates the `panel` system group, installs the systemd unit + socket,
# creates the data tree, provisions the squad-depot bind volume, and updates
# DATA_DIR, PANEL_GID and JOURNAL_GID in .env when the file exists.

sudo usermod -aG panel "$USER"
newgrp panel
# Now the current shell can talk to /run/panel-host-bridge/bridge.sock.

docker compose up -d --build
# wait ~2 min, then browse to https://${APP_DOMAIN}/
```

## First-time setup

After `docker compose up -d`, the API, web, DB, Redis, workers, and bridge should be healthy before the first login. The 6 seeded roles (`Owner`, `Admin`, `Moderator`, `QueuePriority`, `Cameraman`, `Intern`) are created by DB migrations.

**First login becomes Owner, but only with the setup code.** Read `PANEL_SETUP_TOKEN` from the deployment's `.env` (`.env.stand` on the stand; `infrastructure/operations/bootstrap.sh` and `infrastructure/operations/deploy-stand.sh` generate it and say where it is). Open `https://${APP_DOMAIN}/setup`, enter the code and click **«Подтвердить код»** (`POST /api/v1/setup/claim-token`: constant-time comparison, 5 attempts per minute per IP), then **"Войти через Steam"**. The code earns the browser a ten-minute `__Host-setup-claim` cookie that the first Steam OpenID callback on a fresh panel spends, once, to assign the Owner role to that Steam account (`claimFirstOwner` in `apps/api/src/lib/first-owner.ts`). A Steam login without the code lands on `/setup?error=setup_token_required` with no session and no role. All subsequent logins skip the claim, and the code is ignored once an Owner exists. With `PANEL_SETUP_TOKEN` blank the web claim is disabled (`503 setup_token_not_configured`); use `mint:owner-session` below.

After the Owner session is created, the dashboard layout checks `GET /api/v1/setup/status`. If `setup_completed=false`, the browser is redirected to `/setup`. Enter the organization/community name and submit; `POST /api/v1/setup/complete` stores it and marks setup complete. A completed panel redirects `/setup` back to `/`.

## Re-arming first-owner / transferring Owner

The first-owner claim is one-shot (`panel_meta.first_owner_claimed`). To re-arm it on a test panel, reset the database as in [migrations.md](migrations.md#full-db-reset-dev--staging-only) and log in again. If the last Owner lost Steam access on a real panel, do not reset it or hand-edit sessions; run, with `DATABASE_URL` loaded from the deployment's protected environment (not pasted into shell history):

```bash
pnpm --silent mint:owner-session -- \
  --steam-id64 '<new SteamID64>' --confirm-steam-id64 '<new SteamID64>' --name '<current player name>'
```

It atomically creates or updates the player, assigns the system Owner role without expiry, queues `Admins.cfg` reconciliation, appends an audit row and prints a six-hour session token (only its hash is stored). Treat stdout as a secret: use it only as the `__Host-sid` cookie on the target panel and revoke the session from the account page afterwards. An API process that cached the old permissions needs up to 30 s to see the new role. Clearing the former Owner is a separate step done in the panel, so the last-Owner invariant stays in force.

## Verifying the install

```bash
sg panel -c 'bash infrastructure/operations/verify-bridge.sh'   # smoke-tests the bridge and its allowlists
curl -sk https://${APP_DOMAIN}/health         # {"status":"ok"}
docker compose exec api wget -qO- http://localhost:3000/ready   # {"status":"ok","checks":{...}} — not proxied by Caddy
curl -skI https://${APP_DOMAIN}/api/docs       # API docs UI responds
```

`infrastructure/operations/verify-bridge.sh` calls `ping`, `host_info`, `host_metrics`, `process_info` and `container_inspect` (each must succeed) and three allowlist probes (`file_read` of `/etc/shadow`, `file_atomic_write` outside the permitted roots, `container_run` with a non-allowlisted image) that must each be refused with `forbidden`; any other response exits non-zero, and a refused probe's body is never printed.

## First Squad server

1. Log in via Steam. Create a server in the install wizard.
2. The first install triggers `bridge.depot_update` — this takes ~25 minutes (≈45 GB) on a clean host. Subsequent installs reuse the depot volume.
3. After `depot_update` finishes, the wizard seeds 19 cfg files, opens UFW rules, and starts the container.
4. The dashboard's RCON status indicator turns green within ~30 s of the container reaching `running`.

## Connecting an existing Squad server (external)

A server the panel does not host — running on another machine, possibly managed by another tool — can be attached over RCON only.

1. On the server's host, read `Rcon.cfg` (`Port=` and `Password=`) and note the A2S query port from the launch line (`QueryPort=`, default 27165).
2. Make sure the host allows TCP connections to the RCON port **from the panel's public IP** (Squad servers usually firewall RCON; `worker-rcon` runs with `network_mode: host`, so the panel host's own address is the source). UDP to the query port is optional but powers the A2S visibility check.
3. In the panel open **Серверы → Добавить сервер → Подключить существующий** (Servers → Add server → Connect existing), enter the name, RCON host/port/password and ports, and submit. The row appears immediately as `работает` (running) with the badge «внешний» (external); RCON goes green within ~15–30 s (`worker-rcon` reconcile 15 s + first poll).
4. To change the address or rotate the password later: **Сервер → Настройки → RCON-подключение** (Server → Settings → RCON connection).

**Reading its `SquadGame.log` too (combat, connects, matches).** Open **Сервер → Настройки → Источник логов (SSH)** (Server → Settings → Log source (SSH)), enter the game host, SSH user, and the absolute path to `SquadGame.log` (for a screen-hosted server usually `/opt/<install>/SquadGame/Saved/Logs/SquadGame.log`), and save: the panel generates its own key pair and shows the public key. Append that line to `~/.ssh/authorized_keys` of that user on the game host; within ~15 s worker-log-ingest connects, pins the host key, and the section shows «читается» (being read). The worker needs `APP_ENCRYPTION_KEY` (both compose files pass it). Chat lines are not in the log — they come only over RCON.

What you get over RCON alone: live players, squads and teams, queue, current and next layer, A2S visibility, seeding state, and every RCON admin action (kick, ban, warn, broadcast, change/set next layer, disband/remove from squad, force team). What stays empty until that host's `SquadGame.log` is available to the panel: combat log, match history, connect/disconnect events with IPs, and everything derived from them (dossiers, leaderboards, alt detection). The server list and page show a badge for the state of the log source, and the empty or frozen pages say why and link to the settings section; if data is missing, see [External server: no combat or match data](../components/workers/log-ingest/troubleshooting.md#external-server-no-combat-or-match-data). Container controls (start/stop/restart, game update, config editor, rotation files, monitoring, log files) are hidden — the API answers 409 `external_server` for them.

## Updating

The panel: `git pull && docker compose up -d --build`, then `DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin pnpm db:migrate` unless the `migrator` service already ran (stand and release procedure: [deployment.md](deployment.md)). The bridge is deployed separately: `cd apps/bridge && make build && sudo install -m 0755 bin/panel-host-bridge /usr/local/bin/panel-host-bridge && sudo systemctl restart panel-host-bridge.service`.

Squad: trigger **Settings -> Depot -> Update** in the UI, or `curl -sk -X POST https://${APP_DOMAIN}/api/v1/depot/update -H "Cookie: __Host-sid=${SID}"`. Restart each running server container afterwards: the depot volume is mounted read-only, so a running container keeps the old files until restarted.
