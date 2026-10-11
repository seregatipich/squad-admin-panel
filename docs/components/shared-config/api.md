# `shared-config` — API reference

Import paths:

```ts
import { ... } from '@squad/shared-config';               // full barrel (Node only)
import { ... } from '@squad/shared-config/permissions';   // browser-safe
import { ... } from '@squad/shared-config/role-colors';   // browser-safe
```

---

## `bridge-methods.ts`

### Constants

| Export | Type | Value |
|---|---|---|
| `BRIDGE_METHODS` | `readonly string[]` | Tuple of all allowed RPC method names |
| `BRIDGE_METHOD_POLICY` | `Record<BridgeMethod, BridgeMethodPolicy>` | Per-method client policy in one table: `timeoutMs?`, `retry` (retried once on a transport failure), `outcomeUnknown` (a timeout may still have taken effect), `streaming`. Keyed by `BridgeMethod`, so a method without a policy fails the type check |
| `BRIDGE_STREAMING_METHODS` | `readonly BridgeMethod[]` | derived from `BRIDGE_METHOD_POLICY`: `['container_logs_follow', 'depot_update', 'docker_prune', 'backup_run', 'backup_restore', 'file_read_stream']` |
| `BRIDGE_SOCKET_DEFAULT` | `string` | `/run/panel-host-bridge/bridge.sock` |
| `BRIDGE_MAX_FRAME_BYTES` | `number` | `16777216` (16 MiB) |
| `SQUAD_APP_ID` | `number` | `403240` (Steam app ID) |
| `PANEL_DATA_ROOT` | `string` | `/var/lib/squad-panel` |
| `PANEL_CONFIGS_ROOT` | `string` | `/var/lib/squad-panel/configs` |
| `PANEL_SAVED_ROOT` | `string` | `/var/lib/squad-panel/saved` |
| `DEPOT_VOLUME_NAME` | `string` | `squad-depot` |
| `SERVER_IMAGE` | `string` | `squad-server:latest` |
| `DEPOT_INIT_IMAGE` | `string` | `squad-panel/depot-init:latest` |
| `SERVER_CONTAINER_PREFIX` | `string` | `squad-` |
| `SERVER_CONTAINER_REGEX` | `RegExp` | Validates `squad-{uuid}` container names |
| `ALLOWED_CONFIG_FILES` | `readonly AllowedConfigFile[]` | 19 `.cfg` filenames editable via the config editor |
| `HOT_RELOAD_FILES` | `readonly AllowedConfigFile[]` | Files Squad re-reads live: `Admins.cfg`, `Bans.cfg`, `RemoteAdminListHosts.cfg`, `RemoteBanListHosts.cfg` |
| `ROTATION_FILES` | `readonly AllowedConfigFile[]` | 9 layer/rotation/voting config files |

### Types

| Export | Description |
|---|---|
| `BridgeMethod` | Union of the method name strings in `BRIDGE_METHODS` |
| `BridgeMethodPolicy` | Shape of one `BRIDGE_METHOD_POLICY` entry |
| `AllowedConfigFile` | Union of the 19 allowed `.cfg` filenames |

### `configFileClass(name: AllowedConfigFile): 'hot_reload' | 'rotation' | 'requires_restart'`

Returns the reload class for a config file. Used by the web UI to show a "restart required" badge.

```ts
import { configFileClass } from '@squad/shared-config';

configFileClass('Admins.cfg');      // 'hot_reload'
configFileClass('LayerRotation.cfg'); // 'rotation'
configFileClass('Server.cfg');      // 'requires_restart'
```

---

## `encryption.ts`

Decryption half of the AES-256-GCM secret envelope the API writes (`apps/api/src/lib/crypto.ts` `encrypt()` + `serialize()`) into `*_encrypted` `bytea` columns. The API and every worker that reads such a column use these functions. Node-only (`node:crypto`): exported from the package index for services, not for the web bundle.

| Export | Description |
|---|---|
| `EncryptedBlob` | `{ v: 1, kv, iv, tag, ct }`, the base64 fields of one encryption. |
| `loadEncryptionKey(base64)` | Decodes `APP_ENCRYPTION_KEY`; throws unless it is exactly 32 bytes. |
| `deserializeBlob(buf)` | Parses the column value; throws `invalid encrypted blob: ...` for non-JSON bytes, a non-object, a version other than 1, a non-integer `kv` or a field that is not canonical base64. |
| `decryptString(key, blob)` | Returns the UTF-8 plaintext; throws on an unsupported version, an IV that is not 12 bytes, a tag that is not 16 bytes, or a failed authentication (wrong key, tampered data). |

---

## `heartbeat.ts`

### Constants

| Export | Type | Value |
|---|---|---|
| `HEARTBEAT_INTERVAL_MS` | `number` | `5_000` |
| `HEARTBEAT_TTL_SECONDS` | `number` | `30` |
| `HEARTBEAT_PREFIX` | `string` | `worker:heartbeat:` |

### `heartbeatKey(name: string): string`

Returns the Redis key `worker:heartbeat:{name}`.

### `startHeartbeat(opts: StartHeartbeatOptions): () => void`

Starts a periodic heartbeat publisher. Returns a stop function.

```ts
import { startHeartbeat } from '@squad/shared-config';

const stop = startHeartbeat({
  redis,
  name: 'worker-rcon',
  version: '1.2.3',
  statusFn: () => `connected:${serverId}`,
  onError: (err) => logger.error(err, 'heartbeat failed'),
});

// on shutdown:
stop();
```

**Options:**

| Field | Type | Default | Description |
|---|---|---|---|
| `redis` | `HeartbeatRedis` | required | Minimal Redis interface: `set(key, value, 'EX', ttl)` |
| `name` | `string` | required | Worker name (e.g. `worker-rcon`) |
| `intervalMs` | `number` | `HEARTBEAT_INTERVAL_MS` | Publish frequency |
| `onError` | `(err: Error) => void` | undefined | Called on Redis set failure |
| `statusFn` | `() => string \| undefined` | undefined | Returns a short ad-hoc status string |
| `shouldPublish` | `() => boolean` | always publish | Evaluated before every beat; a beat is skipped while it returns `false`, so a worker whose loop is stuck lets the key age out |

### Progress gate: `createProgressGate`, `tickStaleAfterMs`, `allProgressing`

A heartbeat timer runs independently of the work loop. A worker marks progress each time its loop finishes an iteration and hands the gate to `startHeartbeat`, so a wedged loop stops the beats instead of looking healthy.

| Export | Description |
|---|---|
| `createProgressGate({ staleAfterMs })` | Returns `{ markProgress(), shouldPublish() }`. Starts fresh, goes stale after `staleAfterMs` without `markProgress()` and becomes fresh again on the next call. |
| `tickStaleAfterMs(intervalMs, allowanceMs = DEFAULT_ITERATION_ALLOWANCE_MS)` | `intervalMs × 3 + allowanceMs` (the allowance defaults to 10 min, the worker statement timeout). |
| `allProgressing(gates)` | A single `shouldPublish` that is `true` only while every gate is fresh, for workers with several loops (`log-ingest`: reconcile + two stream consumers; `discord`: notify + role sync). The array is read on every beat, so gates added later count. |

```ts
const progress = createProgressGate({ staleAfterMs: tickStaleAfterMs(15_000) });
startHeartbeat({ redis, name: 'worker-x', shouldPublish: progress.shouldPublish });
// at the end of every loop iteration:
progress.markProgress();
```

**HeartbeatPayload** written to Redis (JSON-serialized):

```ts
{
  name: string;
  ts: string;          // ISO-8601 UTC
  pid: number;
  hostname?: string;
  version?: string;
  started_at: string;  // ISO-8601 UTC, when startHeartbeat was called
  status?: string;
}
```

---

## `log-stream.ts`

### Constants

| Export | Type | Value |
|---|---|---|
| `LOG_SOURCES` | `readonly LogSource[]` | `['bridge','rcon','log-ingest','worker','depot','install','api']` |
| `LOG_LEVELS` | `readonly LogLevel[]` | `['debug','info','warn','error']` |
| `PANEL_LOGS_STREAM` | `string` | `panel:logs` |
| `PANEL_LOGS_MAXLEN` | `number` | `100_000` |

### `encodeLogEntry(e: Omit<LogEntry, 'ts'>): Record<string, string>`

Encodes a log entry into Redis Stream field map using single-letter keys (`s`, `l`, `m`, `i`, `c`).

```ts
encodeLogEntry({ source: 'rcon', level: 'info', msg: 'auth ok', serverId: '...' })
// { s: 'R', l: 'I', m: 'auth ok', i: '...' }
```

### `decodeLogEntry(streamId: string, fields: Record<string, string>): LogEntry`

Decodes a Redis Stream entry back to `LogEntry`. Extracts the timestamp from the stream ID prefix.

Throws if `fields.s` or `fields.l` are unknown codes.

### `sourceCode(s: LogSource): string`

Maps a source name to its single-letter code. `bridge → 'B'`, `rcon → 'R'`, `log-ingest → 'L'`, `worker → 'W'`, `depot → 'D'`, `install → 'I'`, `api → 'A'`.

---

## `log-stream-sink.ts`

### `redisSinkStream(opts: RedisSinkOptions): Writable`

Creates a `node:stream.Writable` that accepts newline-delimited pino JSON and writes each log line as a Redis Stream entry to `PANEL_LOGS_STREAM`.

```ts
import { redisSinkStream } from '@squad/shared-config';
import pino from 'pino';

const sink = redisSinkStream({ redis, defaultSource: 'api', minLevel: 'info' });
const logger = pino({ level: 'info' }, pino.multistream([{ stream: sink }]));
```

**Options:**

| Field | Type | Default | Description |
|---|---|---|---|
| `redis` | `RedisLike` | required | `xadd(...args)` interface |
| `defaultSource` | `LogSource` | required | Used when the log line has no `src` field |
| `minLevel` | `LogLevel` | `'debug'` | Lines below this level are dropped |

The sink strips pino-http metadata keys (`req`, `res`, `responseTime`, `reqId`, `name`, `pid`, `hostname`, `time`, `v`, `service`) from the `ctx` field to avoid leaking PII or verbose HTTP objects.

The stream is readable from the web UI, so the sink also redacts on its own (the workers' pino instances have no `redact` paths): the value of any `ctx` key, at any depth, whose name contains `password`, `passwd`, `passphrase`, `secret`, `token`, `authorization`, `cookie` or `credential`, ends in `apiKey`/`privateKey`/`encryptionKey`/`licenseKey`/`accessKey`/`sessionKey`/`signingKey`/`secretKey` (case, `_` and `-` ignored), or is exactly `key`, becomes `[redacted]`; Discord webhook tokens anywhere in the line are masked with `redactDiscordSecrets`. A line that is not a JSON object is dropped.

An unterminated line is held until its newline only up to `LOG_SINK_MAX_PENDING_CHARS` (1 MiB); past that the partial line and the rest of it up to the next newline are dropped, so a writer that never sends a newline cannot grow the buffer without bound.

On `redis.xadd` failure the error is written to `process.stderr` once per sink instance (latch prevents log storms).

---

## `metrics-pack.ts`

### Constants

| Export | Type | Value |
|---|---|---|
| `HOST_METRICS_STREAM` | `string` | `host:metrics` |
| `HOST_METRICS_MAXLEN` | `number` | `5760` (48 h at 30 s intervals) |

### `packHostMetrics(m: HostMetricsSample): number[]`

Encodes a metrics sample into an 8-element integer array for compact Redis Stream storage. Percentages and load averages are multiplied by 100; byte counts are stored as raw integers.

```ts
packHostMetrics({ cpu_percent: 73.51, ram_used_bytes: 1234567890, ... })
// [7351, 1234567890, 55667788, 1234, 567, 53, 71, 89]
```

Tuple order: `[cpu×100, ram_used, disk_used, net_rx, net_tx, load1m×100, load5m×100, load15m×100]`.

### `unpackHostMetrics(v: number[]): HostMetricsSample`

Inverse of `packHostMetrics`. Divides indices 0, 5, 6, 7 by 100.

---

## `outbound-url.ts`

Outbound-request policy for URLs a panel service fetches unattended (external ban sources, audit #100). Pure string logic, usable from the web bundle.

### `checkOutboundUrl(raw: string): OutboundUrlCheck`

Returns `{ ok: true, url }` or `{ ok: false, reason }`, where `reason` is `invalid_url`, `unsupported_scheme` (anything but `http:`/`https:`), `credentials_in_url`, `internal_host` (single-label names such as the Compose services `redis`/`postgres`/`api`, `localhost`, `.local`, `.internal`, `.localdomain`, `.home.arpa`) or `forbidden_address` (a non-public IP literal; numeric forms such as `0x7f.1` are normalised by the URL parser first). A passing hostname can still resolve to a private address — the fetching side must check resolved addresses.

### `isPublicUnicastAddress(address: string): boolean`

`true` only for a globally reachable unicast IPv4/IPv6 address. Refuses loopback, RFC 1918, CGNAT (`100.64/10`), link-local (`169.254/16`, `fe80::/10`), unique-local (`fc00::/7`), multicast, documentation/benchmark ranges (`2001:db8::/32`, `3fff::/20`), the IETF protocol assignments `2001::/23` (Teredo, benchmarking `2001:2::/48`, ORCHID), local-use NAT64 `64:ff9b:1::/48`, SRv6 SIDs `5f00::/16`, `0.0.0.0/8`, `240/4`, scoped IPv6 and malformed input; IPv4-mapped, well-known-prefix NAT64 (`64:ff9b::/96`) and 6to4 IPv6 addresses are judged by their embedded IPv4 address.

## `permissions.ts`

### Constants

| Export | Type | Description |
|---|---|---|
| `PERMISSIONS` | `readonly PermissionDef[]` | 48-entry registry (see [data-model.md](data-model.md) for full list) |
| `PERMISSION_KEYS` | `readonly PermissionKey[]` | All 48 key strings derived from `PERMISSIONS` |
| `PERMISSION_CATEGORIES` | `readonly PermissionCategory[]` | 16 category strings |

### `isPermissionKey(x: string): x is PermissionKey`

Type guard. Returns `true` if `x` is a valid permission key.

```ts
if (isPermissionKey(req.body.key)) { /* narrowed to PermissionKey */ }
```

---

## `rcon-host.ts`

### `resolveRconHost(credsHost, env?): string`

Resolves the RCON host to dial for a server. Priority: explicit credential value → `RCON_HOST_DEFAULT` env var → `'127.0.0.1'`.

```ts
import { resolveRconHost } from '@squad/shared-config';

// In apps/api (compose bridge network): RCON_HOST_DEFAULT=host.docker.internal
resolveRconHost(null, process.env);       // 'host.docker.internal'

// In worker-rcon (--network host):       RCON_HOST_DEFAULT=127.0.0.1
resolveRconHost(null, process.env);       // '127.0.0.1'

// Pinned remote instance:
resolveRconHost('203.0.113.5', process.env); // '203.0.113.5'
```

Empty string is treated as `null/undefined` — it does not short-circuit resolution.

---

## `role-colors.ts`

### Constants

| Export | Type | Value |
|---|---|---|
| `ROLE_COLORS` | `readonly RoleColor[]` | 16-entry palette (see [data-model.md](data-model.md)) |
| `ROLE_COLOR_SET` | `ReadonlySet<string>` | Set for O(1) lookup |

### `isRoleColor(x: string): x is RoleColor`

Type guard. Returns `true` if `x` is one of the 16 palette colors.

```ts
import { isRoleColor } from '@squad/shared-config/role-colors';

isRoleColor('emerald');  // true
isRoleColor('magenta');  // false
```
