import { parsePrivateHostAllowlist } from '@squad/shared-types';
import { z } from 'zod';

/**
 * An optional secret that compose may pass as a blank string.
 *
 * Both compose files write `SOME_SECRET: ${SOME_SECRET:-}`, so an unconfigured
 * secret arrives as `''`, not as `undefined`. Plain `.optional()` permits only
 * `undefined`, so `.min()` rejected the blank value and the API exited 1 in a
 * restart loop — the 2026-07-28 production outage. Treat blank as absent, which
 * is what an operator who left the variable unset means, while still rejecting a
 * short-but-non-empty secret that is a genuine misconfiguration.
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
 * Blank means unset (compose passes `${VAR:-}` as `''`). Anything that is not
 * a whole number of at least 60 000 — a typo like `5m`, `0`, `NaN` — fails
 * startup instead of reaching `setInterval`, which would treat it as ~1 ms and
 * hammer the privileged bridge (#85).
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
    SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(86400),
    SESSION_ABSOLUTE_TTL_SECONDS: z.coerce.number().int().positive().default(2592000),
    SESSION_TOUCH_THROTTLE_SECONDS: z.coerce.number().int().positive().default(60),
    BRIDGE_SOCKET: z.string().default('/run/panel-host-bridge/bridge.sock'),
    APP_DOMAIN: z.string().default('admin.localhost'),
    PANEL_PUBLIC_URL: z.url(),
    STEAM_API_KEY: z.string().optional(),
    DISCORD_CLIENT_ID: z.string().optional(),
    DISCORD_CLIENT_SECRET: z.string().optional(),
    DISCORD_PUBLIC_KEY: z.string().optional(),
    BALANCER_WEBHOOK_SECRET: optionalSecret(32),
    // Private-LAN allowlist for external-server RCON hosts (audit #333). Blank or
    // unset keeps every private range reachable; `none` or a CIDR list narrows it.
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
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    MEDIA_STORAGE_DIR: z.string().default('./media'),
    HOST_ORPHAN_SWEEP_INTERVAL_MS: hostIntervalMs(5 * 60_000),
    HOST_DOCKER_PRUNE_INTERVAL_MS: hostIntervalMs(24 * 60 * 60_000),
    // VIDEO-4 (#160) media publishing. Optional on both sides: the API only ever
    // reports whether a destination is configured, and `worker-media-publisher`
    // defers publications for a destination whose credentials are missing instead
    // of failing them. Blank values therefore disable a destination cleanly.
    YOUTUBE_CLIENT_ID: z.string().optional(),
    YOUTUBE_CLIENT_SECRET: z.string().optional(),
    YOUTUBE_REFRESH_TOKEN: z.string().optional(),
    TELEGRAM_BOT_TOKEN: z.string().optional(),
    TELEGRAM_CHAT_ID: z.string().optional(),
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
  });

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(): AppConfig {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    console.error('Invalid environment variables:');
    for (const issue of parsed.error.issues) {
      console.error(`  ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }
  return parsed.data;
}
