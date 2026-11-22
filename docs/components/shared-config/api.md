# `shared-config` — API reference

Value lists (method names, permission keys, colors, ports, paths) live in the source files under [`packages/shared-config/src/`](../../../packages/shared-config/src/); this page documents behavior and wire formats.

## `bridge-methods.ts`

- `BRIDGE_METHODS`: the closed allowlist of RPC names. `BRIDGE_METHOD_POLICY` holds per-method client policy (`timeoutMs?`, `retry` once on transport failure, `outcomeUnknown` when a timeout may still have taken effect, `streaming`, and `roles`: the `BridgeRole`s whose socket may call it, mirrored by the Go table in `apps/bridge/internal/handlers/roles.go` and checked by `bridge-roles-parity.test.ts`); keyed by `BridgeMethod`, so a method without a policy fails the type check. `BRIDGE_STREAMING_METHODS` is derived from it (these deliver `BridgeStreamFrame`s before the final response).
- Constants: `BRIDGE_SOCKET_DEFAULT` (`/run/panel-host-bridge/bridge.sock`), `BRIDGE_SOCKET_DISABLED` (`/dev/null/panel-host-bridge-disabled.sock`, a path no socket can exist at), `BRIDGE_MAX_FRAME_BYTES` (16 MiB), `SQUAD_APP_ID` (403240), `PANEL_DATA_ROOT` (`/var/lib/squad-panel`) with `PANEL_CONFIGS_ROOT` and `PANEL_SAVED_ROOT` below it, `DEPOT_VOLUME_NAME`, `SERVER_IMAGE`, `DEPOT_INIT_IMAGE`, `SERVER_CONTAINER_PREFIX`/`SERVER_CONTAINER_REGEX` (`squad-{uuid}`).
- `ALLOWED_CONFIG_FILES` (the 19 editable `.cfg` names), `HOT_RELOAD_FILES` (`Admins.cfg`, `RemoteAdminListHosts.cfg`; `AdminReloadServerConfig` makes Squad re-read them), `ROTATION_FILES` (layer/rotation/voting files plus `Bans.cfg`, `RemoteBanListHosts.cfg` and `ServerMessages.cfg`, which the game reads only at server start and at each match start, #264).
- `resolveBridgeSocket(configured, nodeEnv)` returns the socket a process connects to: an explicit non-blank path as is, otherwise `BRIDGE_SOCKET_DEFAULT` for `nodeEnv === 'production'` and `BRIDGE_SOCKET_DISABLED` for anything else (#209). The api config and the four bridge workers use it.
- `configFileClass(name)` returns `'hot_reload' | 'rotation' | 'requires_restart'`; the web config editor shows no banner, an informational hint, or a "restart required" warning respectively.

## `bounded-regex.ts`

Subpath `@squad/shared-config/bounded-regex` (Node-only: it imports `node:vm`; also re-exported by the barrel). The one runner for operator-supplied banned-name regexes, used by the API preview (`apps/api/src/routes/banned-names.ts`) and by the log-ingest matcher that enforces the rules on connect (`apps/workers/src/log-ingest/banname/matcher.ts`). Both call the one `findBannedNameRuleMatchBounded(rules, nickname, options)` here (exact, then substring, then regex, first match wins; regex rules under the budgets below), so the preview and the enforcement cannot drift. Every rule pattern goes through `normalizeBannedNamePattern` (`banned-names.ts`): trimmed, and a pattern left empty or longer than `BANNED_NAME_PATTERN_MAX` never matches.

- `REGEX_MATCH_TIMEOUT_MS` (50) and `REGEX_TOTAL_BUDGET_MS` (150): the per-rule and the all-rules budget, **in CPU time of the calling thread** (`threadCpuMs()`, from `process.threadCpuUsage()`). A paused or descheduled process does not spend them.
- `runRegexInSandbox(regex, nickname, timeoutMs)`: `regex.test` in a shared `vm` context whose `timeout` interrupts V8's backtracking; the deadline is wall-clock, and it throws `RegexMatchTimeoutError` when it fires.
- `testRegexWithinBudget(regex, nickname, timeoutMs, { now?, runRegex? })`: tells a slow regex from a starved process. A timeout after the thread ran for less than half of `timeoutMs` is repeated once with the CPU time not yet used; a timeout after at least half is final. A pathological regex burns its budget and is never repeated, so one rule costs at most `timeoutMs` of CPU. `now` and `runRegex` are test seams.

Why (#222): the `vm` deadline is wall-clock, so a process descheduled for longer than the budget made even a trivial rule time out and count as not matching. In log-ingest that lets a connecting player with a banned name stay in the game. Measured with `SIGSTOP`/`SIGCONT` pauses of 80 and 200 ms around a 5 ms rule, 103 and 102 of 1500 calls timed out with the plain runner and 0 and 2 with `testRegexWithinBudget`. A pathological regex timed out after 49.8 to 51 ms of thread CPU time in every one of 30 unpaused runs, so it is never repeated.

## `encryption.ts`

Decryption half of the AES-256-GCM envelope the API writes (`apps/api/src/lib/crypto.ts`) into `*_encrypted` `bytea` columns; used by the API and workers. Node-only (barrel only).

- `loadEncryptionKey(base64)` decodes `APP_ENCRYPTION_KEY`; throws unless exactly 32 bytes.
- `deserializeBlob(buf)` parses `{ v: 1, kv, iv, tag, ct }` (base64 fields); throws `invalid encrypted blob: ...` for non-JSON, non-object, version other than 1, non-integer `kv`, or non-canonical base64.
- `decryptString(key, blob)` returns UTF-8 plaintext; throws on unsupported version, IV not 12 bytes, tag not 16 bytes, or failed authentication.

## `secret-env.ts`

Node-only (barrel only). `SECRET_ENV_NAMES` lists the settings a service may receive as a file: `DATABASE_URL`, `REDIS_URL`, `SIDECAR_REDIS_URL`, `APP_ENCRYPTION_KEY`, `SESSION_SECRET`, `PANEL_DB_PASSWORD`.

- `readSecretEnv(name, env = process.env)` returns `env[name]`, or the content of the file `env[`${name}_FILE`]` names when that variable is not blank (Docker secrets in both deployments, mounted under `/run/secrets`). The trailing newline is dropped and the value is never written back into `env`, so it is in no process environment. Throws when `<NAME>` and `<NAME>_FILE` are both set or the file is unreadable; returns `undefined` when neither is set. Used by the api configuration, `runWorker`/`requiredEnv` in `@squad/worker-kit`, the workers that read a secret themselves, the `@squad/db` migrator and operator CLIs. See [environment-variables.md](../../operations/environment-variables.md#docker-secrets).

## `heartbeat.ts`

- `startHeartbeat({ redis, name, intervalMs?, onError?, statusFn?, shouldPublish? })` returns a stop function. Every `HEARTBEAT_INTERVAL_MS` (5 s) it does `SET worker:heartbeat:{name} <json> EX 30` (`HEARTBEAT_TTL_SECONDS`); `heartbeatKey(name)` builds the key. A beat is skipped while `shouldPublish()` returns `false`, so a stuck worker lets the key expire. Payload: `{ name, ts, pid, hostname?, version?, started_at, status? }` (ISO-8601 UTC). `GET /api/v1/health/workers` reads the keys; absent means dead.
- Progress gate: the timer runs independently of the work loop, so a worker calls `markProgress()` after each loop iteration. `createProgressGate({ staleAfterMs })` returns `{ markProgress(), shouldPublish() }` (stale after `staleAfterMs` without progress, fresh again on the next call). `tickStaleAfterMs(intervalMs, allowanceMs = 10 min)` is `intervalMs * 3 + allowanceMs`. `allProgressing(gates)` combines several loops (`log-ingest`: reconcile + two stream consumers; `discord`: notify + role sync); the array is read on every beat.

## `log-stream.ts` and `log-stream-sink.ts`

- Stream `panel:logs` (`PANEL_LOGS_STREAM`), `MAXLEN ~ 100000` (`PANEL_LOGS_MAXLEN`). `encodeLogEntry` writes single-letter fields: `s` source code, `l` level code, `m` message, `i` server id, `c` ctx. Source codes: `bridge B`, `rcon R`, `log-ingest L`, `worker W`, `depot D`, `install I`, `api A`. Level codes: `debug D`, `info I`, `warn W`, `error E`. `decodeLogEntry(streamId, fields)` takes the timestamp from the stream id and throws on an unknown source or level code. Consumers (`apps/api/src/routes/logs.ts`) read with `XREVRANGE`.
- `redisSinkStream({ redis, defaultSource, minLevel = 'debug' })` is a `Writable` taking newline-delimited pino JSON; attach it with `pino.multistream`. Per line: parse, map the level, drop below `minLevel`, take `src` (else `defaultSource`), strip pino-http keys (`req`, `res`, `responseTime`, `reqId`, `name`, `pid`, `hostname`, `time`, `v`, `service`) from `ctx`, `XADD`. A line that is not a JSON object is dropped.
- Redaction (workers' pino has no `redact` paths and the stream is web-readable): the value of any `ctx` key at any depth whose name contains `password`, `passwd`, `passphrase`, `secret`, `token`, `authorization`, `cookie` or `credential`, ends in `apiKey`/`privateKey`/`encryptionKey`/`licenseKey`/`accessKey`/`sessionKey`/`signingKey`/`secretKey` (case, `_`, `-` ignored), or is exactly `key`, becomes `[redacted]`; Discord webhook tokens anywhere in the line are masked with `redactDiscordSecrets`.
- An unterminated line is buffered up to `LOG_SINK_MAX_PENDING_CHARS` (1 MiB); beyond that the line is dropped through its next newline. An `xadd` failure is written to `process.stderr` once per sink instance.

## `metrics-pack.ts`

Stream `host:metrics` (`HOST_METRICS_STREAM`), `MAXLEN ~ 5760` (48 h at 30 s), written by `worker-metrics-sampler` (field `v`, JSON array) and read by `GET /api/v1/host/metrics/history`. `packHostMetrics` returns an 8-integer tuple: `[cpu_percent x100, ram_used_bytes, disk_used_bytes, net_rx_bytes_per_sec, net_tx_bytes_per_sec, load_avg_1m x100, load_avg_5m x100, load_avg_15m x100]`, rounded; negatives and `NaN` clamp to 0 (percent/load precision +-0.005). `unpackHostMetrics` divides indices 0, 5, 6, 7 by 100.

## `outbound-url.ts`

Policy for URLs fetched unattended (external ban sources). Pure string logic, usable in the web bundle.

- `checkOutboundUrl(raw)` returns `{ ok: true, url }` or `{ ok: false, reason }` with `reason` in `invalid_url`, `unsupported_scheme` (not `http:`/`https:`), `credentials_in_url`, `internal_host` (single-label names such as Compose services, `localhost`, `.local`, `.internal`, `.localdomain`, `.home.arpa`), `forbidden_address` (non-public IP literal; numeric forms like `0x7f.1` are normalised first). A passing hostname can still resolve to a private address, so the fetcher must check resolved addresses.
- `isPublicUnicastAddress(address)` is `true` only for globally reachable unicast IPv4/IPv6. Refused: loopback, RFC 1918, CGNAT, link-local, unique-local, multicast, documentation/benchmark ranges, IETF protocol assignments `2001::/23`, local-use NAT64 `64:ff9b:1::/48`, SRv6 `5f00::/16`, `0.0.0.0/8`, `240/4`, scoped IPv6, malformed input. IPv4-mapped, `64:ff9b::/96` NAT64 and 6to4 addresses are judged by the embedded IPv4.

## `permissions.ts` and `role-colors.ts`

- `PERMISSIONS` entries are `{ key, category, label, dangerous?, unimplemented? }`. `dangerous` means the UI requires explicit confirmation and the role editor flags it; `unimplemented` means the key exists in the registry and DB but has no active code path. `PERMISSION_KEYS`, `PERMISSION_CATEGORIES`, `PermissionKey` are derived; `isPermissionKey(x)` is the type guard.
- `ROLE_COLORS` is the 16-color palette (Tailwind names) equal to the `roles_color_palette` SQL CHECK; `isRoleColor(x)` is the guard.

## `pg-errors.ts`

The one Postgres error classifier for the API and the workers. drizzle-orm wraps the postgres-js error, so the SQLSTATE can sit several `cause` links down; every helper walks the chain (at most 5 links) through one private walker, and a route or worker must not hand-roll its own.

- `hasPgErrorCode(err, code)`, `isUniqueViolation(err, constraint?)`, `uniqueViolationConstraint(err)`: look for SQLSTATE `code`, a `23505` (optionally of a named constraint), and the name of the constraint a `23505` broke.
- `isConstraintViolation(err, code, constraint)`: a given SQLSTATE of a named constraint or trigger check (`players_last_owner_guard` is a `23514`).
- `pgErrorDetails(err)`: `{ code?, constraint? }` of the first error in the chain that carries a `code`.
- `PG_UNIQUE_VIOLATION`, `PG_FOREIGN_KEY_VIOLATION`, `PG_CHECK_VIOLATION`: the SQLSTATEs.

## `soldier-kit.ts` and `soldier-roles.ts`

`SOLDIER_PAWN_ROLE_IDS` (generated, see [game-assets.md](../web/game-assets.md#kit-icons)) maps a soldier pawn class to the `ListPlayers` role ids that spawn as it. `rolesOfSoldierPawn(pawn)` looks a class up by its exact name; `resolveKit(pawn, rosterRole)` picks the kit stored on a combat row: [log-ingest flows](../workers/log-ingest/flows.md#kits-of-the-attacker-and-the-victim). Exported from the package root and from `@squad/shared-config/soldier-kit` (the web UI imports the subpath).

## `rcon-host.ts`

`resolveRconHost(credsHost, env?)` resolves the RCON host: explicit credential value, else `RCON_HOST_DEFAULT`, else `127.0.0.1`; an empty string counts as unset. The API (Compose bridge network) uses `host.docker.internal`; worker-rcon (`--network host`) uses `127.0.0.1`.
