# Security model

## Threats and mitigations

| Threat | Mitigation |
|---|---|
| Hostile container / compromised image | The bridge is the only path to root; its socket is `0660 root:panel`, and `SO_PEERCRED` plus a primary-GID check rejects callers outside the `panel` group. Every RPC runs through a validator (paths, image names, container-name regex, ufw action/port/proto). Allowed images: `squad-server:latest` and `squad-panel/depot-init:latest`. |
| Stolen session cookie | Opaque server-side session ids, sliding 6 h TTL (`SESSION_TTL_SECONDS`) with a 30-day absolute cap (`SESSION_ABSOLUTE_TTL_SECONDS`). Cookie `__Host-sid`: `Secure; HttpOnly; SameSite=lax; Path=/`. Session touch is throttled to one DB write per 60 s (`SESSION_TOUCH_THROTTLE_SECONDS`), serialised by a Redis `SETNX`. |
| Session forged through Redis | The `session:<id>` cache entry carries an HMAC-SHA256 over id and contents under a key generated in the API process (`apps/api/src/lib/sessions.ts`). A forged or foreign entry is a cache miss and the session is read from Postgres (`apps/api/test/security/session-cache-forgery.test.ts`). |
| Audit log tampering | DB triggers reject `UPDATE`/`DELETE`/`TRUNCATE` on `audit_log` and `config_versions`. Each row stores `row_hash = sha256(prev_hash || canonical(row))` over every column (`hash_version = 2`); inserts are serialised by an advisory lock. `pnpm verify:audit-chain` validates the chain out-of-band. `audit_log.id` is `bigserial`: serialise as `String(...)`. |
| Next.js middleware auth bypass (CVE-2025-29927) | The proxy never authorises; the gate is server-side `requireSession()` in `(dashboard)/layout.tsx`. |
| Fail-open permission default | The auth hook is fail-closed (`config.public: true` is the only opt-out); see [rbac.md](rbac.md#enforcement) and `apps/api/test/security/fail-open-default.test.ts`. |
| Self-service (VIP) login reaching the panel | A Steam login whose role has no `panel_access` gets `sessions.scope = 'self_service'`. `plugins/auth.ts` honours it only on routes with `config.selfService` and drops `req.user` everywhere else (401). Deny-by-default is needed because many routes authorise on `req.user` alone (`apps/api/test/security/self-service-session.test.ts`). |
| Container escape into other servers | Squad containers run `--user 1001:1001 --read-only` with two RW bind mounts (own `ServerConfig/` and `Saved/`); the depot volume is `:ro`; nothing else is shared except the bridge socket. |
| Steam-CDN-as-backdoor | `depot_update` runs a transient `depot-init` container with steamcmd args composed inside the bridge; callers cannot inject tokens. |
| Lateral movement to RCON | Squad containers run `--network host` and the seeded `Rcon.cfg` (`IP=0.0.0.0`) and `RCONIP` make the game listen on every interface, because the api reaches it through `host.docker.internal`, so the host firewall is the filter. The panel opens a server's RCON TCP port in ufw only `from` the source the api connects from (`PANEL_RCON_SOURCE_CIDR`, or the detected `egress` subnet when blank; bridge `ufw_rule` `from`, never `any` or `/0`) and opens nothing when it cannot tell. The same `ufw_rule add` with `from` removes the unrestricted rule older installs created for that port. A server that is neither reinstalled, deleted nor given a new RCON port keeps its old rule, so each host needs a one-time check: `ufw status` must show no `squad-rcon-*` rule from `Anywhere` ([troubleshooting](../operations/troubleshooting.md#one-time-check-on-existing-hosts-262), [#262](https://github.com/seregatipich/squad-admin-panel/issues/262)). |
| Operator-supplied hosts aimed at the panel host | `rcon_host`/`ssh_host` (`rconHostString`, `packages/shared-types/src/api.ts`) refuse loopback, unspecified, link-local, multicast/reserved, IPv4-in-IPv6, non-canonical numeric forms, `localhost` and single-label names (`isRestrictedNetworkHost`, `packages/shared-types/src/network-host.ts`). Private LAN ranges are allowed unless narrowed by `EXTERNAL_HOST_PRIVATE_ALLOWLIST` (`none` or a CIDR list), checked on save and again by `worker-rcon` at connect time on the literal and each DNS answer it dials (rebinding safe). `rcon_password` refuses control characters. |
| Untrusted code on the self-hosted runners | Workflows trigger only on `push` and `workflow_dispatch`, never `pull_request`; the deploy runs in the `stand` environment that admits `dev` alone. See [ci.md](../development/ci.md#runners-and-trust-model). |
| Authenticated responses cached by a browser or proxy | `plugins/cache-control.ts` sends `Vary: Cookie, Authorization` on every API response and `Cache-Control: private, no-store` on caller-specific ones, including early 401/403. The federated banlist keeps `ETag` with `private, no-cache`. |
| Unauthenticated resource exhaustion | HTTP metrics are labelled by route template only (`__unmatched__` for the rest) so client URLs cannot grow the registry. `GET /metrics` needs `host:metrics` and is not routed by Caddy. Clan stats accept real days in 2000-01-01..2999-12-31 and windows of at most 366 days. Both `/api/v1/public/stats` routes use a 300 s Redis window cache and a 30/min per-IP rate limit. |
| Missing CSP / security headers on web | `apps/web/next.config.mjs` sets nosniff, `X-Frame-Options: DENY`, HSTS, `Referrer-Policy: no-referrer`, Permissions-Policy and COOP on every route. `apps/web/src/proxy.ts` sets a per-request nonce CSP (`apps/web/src/lib/csp.ts`): `script-src 'self' 'nonce-<n>'` without `unsafe-inline`, `'unsafe-eval'` only outside production, no third-party origin (Monaco is vendored under `apps/web/public/monaco/vs`). Tests: `apps/web/src/lib/csp.test.ts`, `apps/web/test/proxy.test.ts`. |

## Trust boundaries

- Browser to Caddy: TLS terminates at Caddy; only 80/443 are published.
- Containers to bridge: the unix socket is bind-mounted only into `api`, `worker-log-ingest`, `worker-config-sync`, `worker-metrics-sampler` and `worker-scheduler` (both compose files); `worker-rcon` does not mount it. Group membership is checked on every connection.
- Container users: every panel container drops all capabilities and runs `no-new-privileges`. The api, the migrator and every worker run as uid 1000 with the panel group as primary group; the api falls back to uid 0 (with only `CAP_CHOWN`) on a stand host whose bridge predates the `root:panel 0770` sidecar tree, until the host re-runs `install-host-bridge.sh`. Uid 0 is otherwise left to the network-less `media-permissions` and `rnsquadjs-permissions` one-shots (`chgrp`/`chmod` only) and to the third-party images that start as root and drop privileges themselves or must (`caddy`, `postgres`, `redis`, `backup`). Details and reasons: [deployment.md](../operations/deployment.md#container-hardening).
- Container networks: five compose networks (`edge`, `app`, `data`, `egress`, `loopback`). Postgres and Redis are on the internal `data` network with the services that use them, so `caddy` and `web`, which take untrusted input, have no route to either; a service that does not call the internet has no route out; no worker publishes a port; the only published ports are Caddy's and the two databases on `127.0.0.1` (the host-network `worker-rcon` and the rnsquadjs sidecars connect there). `scripts/infra.test.ts` asserts the layout from the rendered configuration. Details: [deployment.md](../operations/deployment.md#networks).
- Bridge to host: root with `CAP_NET_ADMIN` (ufw) and `CAP_CHOWN`/`CAP_FOWNER` (sidecar socket directory). File paths are allowlisted under `/var/lib/squad-panel/configs/{uuid}/ServerConfig/*.cfg`, `/var/lib/squad-panel/saved/{uuid}/**` and `/var/lib/docker/volumes/squad-depot/**` (RO). The unit [`panel-host-bridge.service`](../../apps/bridge/deploy/panel-host-bridge.service) targets a `systemd-analyze security` score below 3.0 (offline 2.7).

## Secrets and TLS

Secrets live in `.env` (an install) or `.env.stand` (the dev stand), never in git. On the stand `scripts/deploy-stand.sh` turns them into Docker secret files in a `0700` directory outside the synced tree (`0640`, panel group), and the services get `<NAME>_FILE` variables instead of the values, so `docker inspect` and `docker compose config` show none of the database, Redis, encryption or session secrets ([environment-variables.md](../operations/environment-variables.md#docker-secrets)). The database login is least-privilege on both: `PANEL_DB_USER` / `PANEL_DB_PASSWORD` are required, and only the migrator and `worker-event-partition` hold the owner's URL.

| Variable | Purpose | Rotation |
|---|---|---|
| `POSTGRES_PASSWORD` | DB superuser (the migrator and `worker-event-partition`) | Restart DB and api; sessions stay valid. |
| `PANEL_DB_PASSWORD` | `PANEL_DB_USER`, the least-privilege login of the api and workers | Change it in `.env` / `.env.stand`; the migrator rotates the role (the stand deploy runs it before recreating the services). |
| `APP_ENCRYPTION_KEY` | 32-byte base64; decrypts `server_credentials.rcon_password_encrypted` and `license_key_encrypted`. Losing it breaks those decrypts. | Bumps `key_version` and re-encrypts. `openssl rand -base64 32`, keep a copy offline. |
| `SESSION_SECRET` | Cookie signing | Rotating invalidates sessions. |

`TLS_ISSUER=internal` uses Caddy's internal CA (dev); `acme` gets a Let's Encrypt certificate for `APP_DOMAIN`.

## Rate limiting and attack surface

- Steam callback is rate-limited by IP; all API calls are limited to 300/min per `(IP, steamId64)`; static assets bypass the limiter.
- Public: 80/443 only (the stand: 443). Postgres and Redis sit on an internal compose network and are published only on `127.0.0.1`. Per server: game/query/beacon UDP are opened by ufw for everyone; RCON TCP only for the api's source subnet (`PANEL_RCON_SOURCE_CIDR`, detected when blank).

## Hardening checks

- Dependabot alerts are disabled on this private repository (owner action open). `ci` runs `pnpm audit --prod --audit-level=high` warn-only; Dependabot version updates are held back by a `cooldown`. Hand-bumped pins: [ci.md](../development/ci.md#pins-and-supply-chain). Release images carry no provenance or SBOM attestations ([deployment.md](../operations/deployment.md#how-a-push-reaches-the-stand)).
- `govulncheck ./...` on the bridge (CI); gitleaks on staged files (Lefthook) and on `origin/dev..HEAD` (pre-push checklist).
- Reporting a vulnerability: [`.github/SECURITY.md`](../../.github/SECURITY.md).
