import { z } from 'zod';

/**
 * Bounds of the optional container resource limits, in lockstep with the
 * bridge's `validate.MinServerMemoryMB` .. `validate.MaxServerPids`
 * (apps/bridge/internal/validate/server.go). The floors keep a limit from
 * killing the game server at boot; the ceilings keep a typo from standing in
 * for "unlimited" (which is `null`).
 */
export const SERVER_MEMORY_MB_MIN = 256;
export const SERVER_MEMORY_MB_MAX = 1_048_576;
export const SERVER_PIDS_LIMIT_MIN = 64;
export const SERVER_PIDS_LIMIT_MAX = 32_768;

export const serverSettingsUpdate = z
  .strictObject({
    game_port: z.number().int().min(1024).max(65_535).optional(),
    query_port: z.number().int().min(1024).max(65_535).optional(),
    beacon_port: z.number().int().min(1024).max(65_535).optional(),
    rcon_port: z.number().int().min(1024).max(65_535).optional(),
    max_players: z.number().int().min(1).max(100).optional(),
    tickrate: z.number().int().min(10).max(60).optional(),
    // Bare IP literal only: it becomes the RCONIP=/MULTIHOME= launch args.
    multihome: z.union([z.ipv4(), z.ipv6()]).nullable().optional(),
    // Launch-arg and cgroup knobs the container is never started with: only the "unset" value
    // is accepted (and ignored), a real value is rejected rather than stored as if in force.
    extra_args: z.literal('').optional(),
    cpu_affinity: z.null().optional(),
    cpu_weight: z.null().optional(),
    niceness: z.null().optional(),
    io_weight: z.null().optional(),
    // Container resource limits, applied by `docker run` on the next (re)start. `null` = unlimited.
    // `memory_max_mb` is the hard limit (`--memory`), `memory_high_mb` the soft one (`--memory-reservation`).
    memory_high_mb: z
      .number()
      .int()
      .min(SERVER_MEMORY_MB_MIN)
      .max(SERVER_MEMORY_MB_MAX)
      .nullable()
      .optional(),
    memory_max_mb: z
      .number()
      .int()
      .min(SERVER_MEMORY_MB_MIN)
      .max(SERVER_MEMORY_MB_MAX)
      .nullable()
      .optional(),
    pids_limit: z
      .number()
      .int()
      .min(SERVER_PIDS_LIMIT_MIN)
      .max(SERVER_PIDS_LIMIT_MAX)
      .nullable()
      .optional(),
    // Per-server toggle for panel-owned in-game chat commands and the `!rules` reply text.
    // `rules_text` is capped to worker-rcon's single-message limit (one `AdminWarn`).
    chat_commands_enabled: z.boolean().optional(),
    rules_text: z.string().max(300).nullable().optional(),
    // When true, rotated logs expiring under the retention sweep are copied into the restic
    // backup staging tree before deletion.
    archive_logs_to_backup: z.boolean().optional(),
  })
  .refine(
    (d) => {
      const ports = [d.game_port, d.query_port, d.beacon_port, d.rcon_port].filter(
        (p) => p !== undefined,
      );
      return new Set(ports).size === ports.length;
    },
    { message: 'Ports must be unique' },
  )
  .refine(
    (d) =>
      d.memory_high_mb == null || d.memory_max_mb == null || d.memory_high_mb <= d.memory_max_mb,
    { message: 'memory_high_mb must not exceed memory_max_mb', path: ['memory_high_mb'] },
  );
export type ServerSettingsUpdate = z.infer<typeof serverSettingsUpdate>;

/**
 * Rejects control characters (C0, DEL, C1 — CR/LF included) and the Unicode
 * line/paragraph separators: License.cfg is rendered as
 * `LicenseId=<id>\nLicenseKey=<key>\n`, so a line break would inject extra lines.
 */
const LICENSE_FIELD_PATTERN = /^[^\p{Cc}\u2028\u2029]*$/u;

export const serverPatch = z
  .strictObject({
    display_name: z
      .string()
      .min(1)
      .max(120)
      .regex(/^[^\r\n"]+$/, 'must not contain quotes or newlines')
      .optional(),
    description: z.string().max(500).nullable().optional(),
    tags: z.array(z.string().min(1).max(50)).max(20).optional(),
    license_id: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(LICENSE_FIELD_PATTERN, 'license_control_characters')
      .nullable()
      .optional(),
    license_key: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .regex(LICENSE_FIELD_PATTERN, 'license_control_characters')
      .nullable()
      .optional(),
  })
  // The license is written to License.cfg as an id+key pair, so half-updates are rejected
  // (route maps this issue to 422 license_incomplete): setting the key requires the id in the
  // same request; clearing exactly one side would leave an orphaned half. No format regex: the
  // real key format is not publicly specified.
  .superRefine((d, ctx) => {
    const incomplete =
      (typeof d.license_key === 'string' && typeof d.license_id !== 'string') ||
      (d.license_key === null && typeof d.license_id === 'string') ||
      (d.license_id === null && d.license_key === undefined);
    if (incomplete) {
      ctx.addIssue({
        code: 'custom',
        message: 'license_incomplete',
        path: ['license_key'],
      });
    }
  });
export type ServerPatch = z.infer<typeof serverPatch>;

/**
/**
 * The `a2s:status:<id>` cache entry of worker-rcon. A query that got no answer carries
 * `visible: null` and the `reason`: silence says nothing about the server's visibility, so it
 * must not be shown as hidden or offline. `last_success_at` is `null` when there never was an answer.
 */
export const a2sStatus = z.strictObject({
  visible: z.boolean().nullable(),
  server_name: z.string().optional(),
  map: z.string().optional(),
  players: z.number().int().optional(),
  max_players: z.number().int().optional(),
  latency_ms: z.number().optional(),
  reason: z.string().optional(),
  queried_at: z.iso.datetime(),
  last_success_at: z.iso.datetime().nullable().optional(),
});
export type A2SStatus = z.infer<typeof a2sStatus>;

export const crashEntry = z.object({
  timestamp: z.iso.datetime(),
  exit_code: z.number().int(),
  oom_killed: z.boolean(),
  restart_count: z.number().int(),
});
export type CrashEntry = z.infer<typeof crashEntry>;

export const metricsPoint = z.object({
  timestamp: z.string(),
  cpu_percent: z.number(),
  mem_bytes: z.number(),
  mem_percent: z.number(),
  pids: z.number().int(),
  tickrate: z.number().optional(),
});
export type MetricsPoint = z.infer<typeof metricsPoint>;

/**
 * Response schemas for the server settings page in `apps/web`. They describe
 * only the fields the page reads and strip the rest, so the API can add fields
 * without breaking the UI; a missing or mistyped field makes `safeParse` fail.
 */

export const serverSettingsView = z.object({
  server_id: z.string(),
  game_port: z.number(),
  query_port: z.number(),
  beacon_port: z.number(),
  rcon_port: z.number(),
  max_players: z.number(),
  tickrate: z.number(),
  multihome: z.string().nullable(),
  seed_live_at: z.number(),
  seed_hysteresis: z.number(),
  chat_commands_enabled: z.boolean(),
  rules_text: z.string().nullable(),
  // Defaults to false so a response from an older release still parses.
  archive_logs_to_backup: z.boolean().default(false),
  // Resource limits in MiB / process count; null = unlimited. Default to null for older responses.
  memory_high_mb: z.number().nullable().default(null),
  memory_max_mb: z.number().nullable().default(null),
  pids_limit: z.number().nullable().default(null),
});
export type ServerSettingsView = z.infer<typeof serverSettingsView>;

export const serverLicenseState = z.object({
  configured: z.boolean(),
  license_id: z.string().nullable(),
  updated_at: z.string().nullable(),
  restart_required: z.boolean(),
});
export type ServerLicenseState = z.infer<typeof serverLicenseState>;

/**
 * Where the SquadGame.log feed of an external server stands, as `log_source` on
 * `GET /api/v1/servers` and `GET /api/v1/servers/:id` (#175). `null` on those responses means the
 * server is panel-hosted and needs no remote log source. `no_report`: the source is enabled but
 * `worker-log-ingest` has written no status. Carries no host, user, path or key.
 */
export const logSourceState = z.enum([
  'not_configured',
  'disabled',
  'no_report',
  'connecting',
  'connected',
  'error',
  'stale',
]);
export type LogSourceState = z.infer<typeof logSourceState>;

export const logSourceSummary = z.object({
  state: logSourceState,
  last_line_at: z.string().nullable(),
  /** Plain text, at most 200 characters; set for `error`. */
  error: z.string().nullable(),
});
export type LogSourceSummary = z.infer<typeof logSourceSummary>;

export const serverDetailResponse = z.object({
  server: z.object({
    status: z.string(),
    display_name: z.string(),
    tags: z.array(z.string()).nullish(),
    runtime: z.string().nullish(),
    license: serverLicenseState.nullish(),
  }),
  settings: serverSettingsView.nullable(),
  log_source: logSourceSummary.nullish(),
  connection: z
    .object({ rcon_host: z.string().nullable(), rcon_port: z.number().nullable() })
    .nullish(),
  container: z
    .object({ running: z.boolean().nullish(), started_at: z.string().nullish() })
    .nullish(),
});
export type ServerDetailResponse = z.infer<typeof serverDetailResponse>;

export const logSourceView = z.object({
  configured: z.boolean(),
  ssh_host: z.string().optional(),
  ssh_port: z.number().optional(),
  ssh_user: z.string().optional(),
  log_path: z.string().optional(),
  enabled: z.boolean().optional(),
  public_key: z.string().optional(),
  host_key_fingerprint: z.string().nullish(),
  key_version: z.number().optional(),
  status: z
    .object({
      state: z.enum(['connecting', 'connected', 'error']),
      ts: z.string(),
      lines: z.number().optional(),
      last_line_at: z.string().nullish(),
      error: z.string().nullish(),
    })
    .nullable(),
});
export type LogSourceView = z.infer<typeof logSourceView>;

export const externalConnectionResponse = z.object({
  rcon_host: z.string().nullable(),
  rcon_port: z.number().nullable(),
  query_port: z.number().nullable(),
  game_port: z.number().nullable(),
});
export type ExternalConnectionResponse = z.infer<typeof externalConnectionResponse>;

export const seedingSettingsResponse = z.object({
  seed_live_at: z.number(),
  seed_hysteresis: z.number(),
});
export type SeedingSettingsResponse = z.infer<typeof seedingSettingsResponse>;

export const meSquadPermissionsResponse = z.object({
  squad_permissions: z.array(z.string()).optional(),
});

export const sidecarIntegrationResponse = z.object({
  server_id: z.string(),
  mode: z.enum(['production', 'shadow', 'legacy']),
  cutover: z.boolean(),
  status: z
    .object({ state: z.enum(['connected', 'disconnected']), last_change: z.string() })
    .nullable(),
});
