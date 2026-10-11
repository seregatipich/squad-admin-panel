import { AsyncLocalStorage } from 'node:async_hooks';
import type { Writable } from 'node:stream';
import { createDiscordRedactingStream } from '@squad/shared-config';
import pino, { type DestinationStream, multistream } from 'pino';
import { DISCORD_CALLBACK_PATH } from './discord-oauth.js';

export interface RequestContext {
  requestId: string;
  correlationId?: string;
  userId?: string;
  sessionId?: string;
}

export const als = new AsyncLocalStorage<RequestContext>();

/**
 * Auth callbacks whose query string carries one-time credentials: the Steam
 * OpenID assertion and the Discord OAuth `code`/`state`.
 */
const SENSITIVE_AUTH_CALLBACK_PATHS: ReadonlySet<string> = new Set([
  '/api/v1/auth/steam/callback',
  DISCORD_CALLBACK_PATH,
]);

/**
 * Fastify `disableRequestLogging` predicate: suppresses the automatic
 * request/response log lines (which include the full URL) for the sensitive
 * auth callbacks, so their credentials never reach stdout or the `panel:logs`
 * stream.
 *
 * @param request - the incoming request; only `url` is read.
 * @returns `true` when the path, ignoring the query string, is a sensitive callback.
 */
export function shouldDisableSensitiveAuthRequestLogging(request: { url: string }): boolean {
  return SENSITIVE_AUTH_CALLBACK_PATHS.has(request.url.split('?', 1)[0] ?? '');
}

/**
 * GETs the web client polls (every 3 s to 30 s per open tab: the dashboard
 * status cards, the server list and page, roster, metrics, map and config
 * drift). Their `incoming request`/`request completed` lines were the bulk of
 * the API's stdout and of the `panel:logs` stream, each one parsed, redacted
 * and XADDed, without saying anything the response itself does not.
 */
export const QUIET_POLLING_ROUTES: ReadonlySet<string> = new Set([
  '/api/v1/health/dependencies',
  '/api/v1/health/workers',
  '/api/v1/host/bridge-status',
  '/api/v1/host/metrics',
  '/api/v1/servers',
  '/api/v1/servers/:id',
  '/api/v1/servers/:id/roster',
  '/api/v1/servers/:id/metrics',
  '/api/v1/servers/:serverId/map',
  '/api/v1/servers/:id/configs/drift',
  '/api/v1/admins-cfg/drift',
  '/api/v1/players/online-status',
  '/api/v1/marks/active-summary',
]);

/**
 * Fastify `onRoute` hook: gives the {@link QUIET_POLLING_ROUTES} GETs (and
 * their implicit HEADs) a `warn` route log level, which drops Fastify's
 * info-level request/response lines while `request errored` (error level) and
 * any warning the handler writes still reach the log. A route that declares
 * its own `logLevel` keeps it. Unlike `disableRequestLogging`, this never
 * silences a failing request.
 *
 * @param route - The route being registered; `logLevel` is set in place.
 */
export function quietPollingRouteLogs(route: {
  method: string | string[];
  url: string;
  logLevel?: string;
}): void {
  // Fastify fills an unset level with the plugin's, which is '' by default.
  if (route.logLevel || !QUIET_POLLING_ROUTES.has(route.url)) return;
  const methods = Array.isArray(route.method) ? route.method : [route.method];
  if (methods.every((method) => method === 'GET' || method === 'HEAD')) route.logLevel = 'warn';
}

/**
 * Fastify `onResponse` hook: a {@link QUIET_POLLING_ROUTES} request that ends
 * in a 4xx/5xx still leaves one `warn` line, so quieting the polled routes
 * hides only their successes.
 */
export async function logQuietRouteFailure(
  req: {
    method: string;
    url: string;
    routeOptions: { logLevel?: string };
    log: { warn(obj: object, msg: string): void };
  },
  reply: { statusCode: number; elapsedTime: number },
): Promise<void> {
  if (reply.statusCode < 400 || req.routeOptions.logLevel !== 'warn') return;
  req.log.warn(
    {
      method: req.method,
      url: redactSensitiveUrl(req.url),
      statusCode: reply.statusCode,
      responseTimeMs: Math.round(reply.elapsedTime),
    },
    'request failed',
  );
}

const REDACTED = '[redacted]';
/** Query parameters that carry a bearer credential (the public upload token). */
const SENSITIVE_QUERY_PARAM_RE = /([?&]token=)[^&#]*/gi;
/** Path segments that are themselves a credential (appeal tracking tokens). */
const SENSITIVE_PATH_RE = /^(\/api\/v1\/public\/appeals\/)[^/?#]+/;

/**
 * Masks credentials that travel in a request URL — `?token=` (the one-time
 * media upload token) and the `/api/v1/public/appeals/:token` tracking token —
 * so request logs and diagnostic events, which reach the panel's log stream
 * and export, never carry a usable token.
 *
 * @param url The raw request URL (path and query).
 * @returns The URL with every token value replaced by `[redacted]`.
 */
export function redactSensitiveUrl(url: string): string {
  return url
    .replace(SENSITIVE_PATH_RE, `$1${REDACTED}`)
    .replace(SENSITIVE_QUERY_PARAM_RE, `$1${REDACTED}`);
}

interface LoggedRequest {
  method?: string;
  url?: unknown;
  headers?: Record<string, unknown>;
  host?: string;
  ip?: string;
  socket?: { remotePort?: number };
}

/**
 * Fastify's default `req` serializer with the URL passed through
 * {@link redactSensitiveUrl}. Fastify prefers a `loggerInstance`'s own
 * serializers over its defaults, so this governs "incoming request" and error
 * logs. Anything that is not a request (no string `url`) is logged as given.
 */
function serializeRequest(req: LoggedRequest): unknown {
  if (!req || typeof req.url !== 'string') return req;
  return {
    method: req.method,
    url: redactSensitiveUrl(req.url),
    version: req.headers?.['accept-version'],
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket?.remotePort,
  };
}

class LateSink {
  private inner: Writable | null = null;
  setInner(s: Writable): void {
    this.inner = s;
  }
  write(chunk: string): boolean {
    return this.inner ? this.inner.write(chunk) : true;
  }
}

export function buildLogger(level: string): { logger: pino.Logger; lateSink: LateSink } {
  const isDev = process.env.NODE_ENV !== 'production';
  const redact = {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      'req.headers["x-api-key"]',
      'req.body.password',
      'req.body.passwordConfirm',
      'req.body.totp_code',
      'req.body.backup_code',
      'req.body.client_secret',
      'req.body.token',
      'req.body.apiKey',
      'req.body.api_key',
      'rcon_password',
      '*.rcon_password',
      '*.*.rcon_password',
      'license_key',
      '*.license_key',
      '*.*.license_key',
      'APP_ENCRYPTION_KEY',
      '*.APP_ENCRYPTION_KEY',
    ],
    censor: '[redacted]',
  };
  const mixin = () => als.getStore() ?? {};
  const base = { service: 'api' };
  const serializers = { req: serializeRequest };
  const lateSink = new LateSink();
  const sinkStream: DestinationStream = createDiscordRedactingStream(lateSink);
  if (isDev) {
    const pretty = pino.transport({
      target: 'pino-pretty',
      options: { colorize: true, singleLine: true, translateTime: 'SYS:HH:MM:ss' },
    });
    const logger = pino(
      { level, base, redact, mixin, serializers },
      multistream([
        { level: level as pino.Level, stream: createDiscordRedactingStream(pretty) },
        { level: level as pino.Level, stream: sinkStream },
      ]),
    );
    return { logger, lateSink };
  }
  const logger = pino(
    { level, base, redact, mixin, serializers },
    multistream([
      { level: level as pino.Level, stream: createDiscordRedactingStream(process.stdout) },
      { level: level as pino.Level, stream: sinkStream },
    ]),
  );
  return { logger, lateSink };
}

export type { LateSink };
