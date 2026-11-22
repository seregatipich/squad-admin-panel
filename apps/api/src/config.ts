import { readSecretEnv, resolveBridgeSocket } from '@squad/shared-config';
import { parsePrivateHostAllowlist } from '@squad/shared-types';
import { z } from 'zod';
import { isRconSourceCidr } from './lib/rcon-firewall.js';
import { isValidTrustProxy } from './lib/trust-proxy.js';

/**
 * An optional secret that compose may pass as a blank string.
 *
 * Both compose files write `SOME_SECRET: ${SOME_SECRET:-}`, so an unconfigured
 * secret arrives as `''`, not `undefined`, and a plain `.optional().min()` would
 * reject it and crash-loop the API. Blank is treated as absent, while a
 * short-but-non-empty secret is still rejected as a misconfiguration.
 */
function optionalSecret(min: number) {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().min(min).optional(),
  );
}

/**
 * A millisecond interval for a periodic host task, at least one minute.
 *
 * Blank means unset (compose passes `${VAR:-}` as `''`). Anything that is not a
 * whole number of at least 60 000 (`5m`, `0`, `NaN`) fails startup instead of
 * reaching `setInterval`, which would treat it as ~1 ms and hammer the bridge.
 */
function hostIntervalMs(defaultMs: number) {
  return z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.coerce.number().int().min(60_000).default(defaultMs),
  );
}

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_HOST: z.string().default('0.0.0.0'),
    API_PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    APP_ENCRYPTION_KEY: z
      .string()
      .min(32, 'APP_ENCRYPTION_KEY must be at least 32 bytes (base64 of 32 random bytes)'),
    SESSION_SECRET: z.string().min(32),
    SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(21600),
    SESSION_ABSOLUTE_TTL_SECONDS: z.coerce.number().int().positive().default(2592000),
    SESSION_TOUCH_THROTTLE_SECONDS: z.coerce.number().int().positive().default(60),
    // Unset or blank resolves after parsing: the real socket in production, a
    // path that can never connect anywhere else (#209; see resolveBridgeSocket).
    BRIDGE_SOCKET: z.string().optional(),
    APP_DOMAIN: z.string().default('admin.localhost'),
    PANEL_PUBLIC_URL: z.url(),
    STEAM_API_KEY: z.string().optional(),
    DISCORD_CLIENT_ID: z.string().optional(),
    DISCORD_CLIENT_SECRET: z.string().optional(),
    DISCORD_PUBLIC_KEY: z.string().optional(),
    // One-time secret that lets the first Steam login become the panel Owner.
    // Unset leaves a panel without an Owner unclaimable through the web (use
    // `mint:owner-session`); it is ignored once an Owner exists.
    PANEL_SETUP_TOKEN: optionalSecret(16),
    // Private-LAN allowlist for external-server RCON hosts. Blank or unset keeps
    // every private range reachable; `none` or a CIDR list narrows it.
    EXTERNAL_HOST_PRIVATE_ALLOWLIST: z
      .string()
      .optional()
      .refine(
        (value) => {
          try {
            parsePrivateHostAllowlist(value);
            return true;
          } catch {
            return false;
          }
        },
        { message: 'must be blank, "none", or comma-separated IPv4/IPv6 addresses or CIDRs' },
      ),
    // The one source (address or CIDR) the panel opens each server's RCON TCP port to in ufw.
    // Blank or unset opens no RCON rule at all (#262); `0.0.0.0/0` and `::/0` are refused.
    PANEL_RCON_SOURCE_CIDR: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      z
        .string()
        .trim()
        .refine(isRconSourceCidr, {
          message: 'must be blank, or one IPv4/IPv6 address or CIDR block narrower than /0',
        })
        .optional(),
    ),
    // Which peers' X-Forwarded-For the API believes (see lib/trust-proxy.ts). Blank trusts
    // loopback and private ranges, i.e. the Caddy container; `false`, a hop count or a
    // list of peers narrows or moves that.
    TRUST_PROXY: z.string().optional().refine(isValidTrustProxy, {
      message:
        'must be blank, "false", a hop count, or a comma-separated list of loopback, linklocal, uniquelocal, IPs and CIDRs',
    }),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    MEDIA_STORAGE_DIR: z.string().default('./media'),
    HOST_ORPHAN_SWEEP_INTERVAL_MS: hostIntervalMs(5 * 60_000),
    HOST_DOCKER_PRUNE_INTERVAL_MS: hostIntervalMs(24 * 60 * 60_000),
  })
  .superRefine((config, ctx) => {
    // Session and OpenID state cookies are `Secure` with the `__Host-` prefix,
    // and Steam binds the OpenID realm to this origin, so a production panel
    // must be served from a bare HTTPS origin.
    if (config.NODE_ENV !== 'production') return;
    try {
      const url = new URL(config.PANEL_PUBLIC_URL);
      if (
        url.protocol !== 'https:' ||
        (url.pathname !== '' && url.pathname !== '/') ||
        url.search ||
        url.hash ||
        url.username ||
        url.password
      ) {
        throw new Error('unsafe origin');
      }
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['PANEL_PUBLIC_URL'],
        message: 'PANEL_PUBLIC_URL must be an HTTPS origin in production',
      });
    }
  })
  .transform((config) => ({
    ...config,
    BRIDGE_SOCKET: resolveBridgeSocket(config.BRIDGE_SOCKET, config.NODE_ENV),
  }));

export type AppConfig = z.infer<typeof envSchema>;

/**
 * Reads and validates the API configuration from the process environment.
 *
 * The secrets (`DATABASE_URL`, `REDIS_URL`, `APP_ENCRYPTION_KEY`, `SESSION_SECRET`) may be given
 * as `<NAME>_FILE`; they are read from the file here and never put back into `process.env`.
 *
 * @throws Error when a secret is set both directly and as a file, or its file is unreadable.
 */
export function loadConfig(): AppConfig {
  const parsed = envSchema.safeParse({
    ...process.env,
    DATABASE_URL: readSecretEnv('DATABASE_URL'),
    REDIS_URL: readSecretEnv('REDIS_URL'),
    APP_ENCRYPTION_KEY: readSecretEnv('APP_ENCRYPTION_KEY'),
    SESSION_SECRET: readSecretEnv('SESSION_SECRET'),
  });
  if (!parsed.success) {
    console.error('Invalid environment variables:');
    for (const issue of parsed.error.issues) {
      console.error(`  ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }
  return parsed.data;
}
