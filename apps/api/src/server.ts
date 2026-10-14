import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { redisSinkStream } from '@squad/shared-config';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { AppConfig } from './config.js';
import { loadEncryptionKey } from './lib/crypto.js';
import diagPlugin from './lib/diag.js';
import {
  buildLogger,
  logQuietRouteFailure,
  quietPollingRouteLogs,
  shouldDisableSensitiveAuthRequestLogging,
} from './lib/logger.js';
import { MEDIA_MAX_UPLOAD_BYTES } from './lib/media-storage.js';
import { addOpenApiDefaults } from './lib/openapi-defaults.js';
import { parseTrustProxy } from './lib/trust-proxy.js';
import auditPlugin from './plugins/audit.js';
import authPlugin from './plugins/auth.js';
import bridgePlugin from './plugins/bridge.js';
import bridgeHeartbeatPlugin from './plugins/bridge-heartbeat.js';
import cacheControlPlugin from './plugins/cache-control.js';
import csrfPlugin from './plugins/csrf.js';
import databasePlugin from './plugins/database.js';
import dbHealthPlugin from './plugins/db-health.js';
import errorDiagPlugin from './plugins/error-diag.js';
import eventsFeedPlugin from './plugins/events-feed.js';
import healthPlugin from './plugins/health.js';
import heartbeatWatchPlugin from './plugins/heartbeat-watch.js';
import installProgressPlugin from './plugins/install-progress.js';
import liveBusPlugin from './plugins/live-bus.js';
import metricsPlugin from './plugins/metrics.js';
import orphanSweepPlugin from './plugins/orphan-sweep.js';
import { registerRateLimits } from './plugins/rate-limit.js';
import redisPlugin from './plugins/redis.js';
import requestContextPlugin, { genRequestId } from './plugins/request-context.js';
import securityHeadersPlugin from './plugins/security-headers.js';
import sessionPrunePlugin from './plugins/session-prune.js';
import statusReconcilerPlugin from './plugins/status-reconciler.js';
import websocketPlugin from './plugins/websocket.js';
import { registerRoutes } from './routes/index.js';

// Side-effect import: augments the Fastify types with our plugin context.
import './plugins/types.js';

export async function buildServer(config: AppConfig) {
  const { logger, lateSink } = buildLogger(config.LOG_LEVEL);
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: parseTrustProxy(config.TRUST_PROXY),
    disableRequestLogging: shouldDisableSensitiveAuthRequestLogging,
    genReqId: genRequestId,
  });

  // Before any plugin or route is registered, so every polled route sees it.
  app.addHook('onRoute', quietPollingRouteLogs);
  // Before `swagger`, which reads each route's schema when its own hook fires.
  app.addHook('onRoute', addOpenApiDefaults);
  app.addHook('onResponse', logQuietRouteFailure);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.decorate('encryptionKey', loadEncryptionKey(config.APP_ENCRYPTION_KEY));
  app.decorate('config', config);

  await app.register(securityHeadersPlugin);
  // Global onSend: every reply, including the rate limiter's and the auth
  // hook's early 401/403/429 answers, carries the cache policy.
  await app.register(cacheControlPlugin);
  await app.register(cookie, { secret: config.SESSION_SECRET });
  // Before authPlugin: its pre-auth limiter must run ahead of the auth hook.
  await registerRateLimits(app as unknown as FastifyInstance);
  await app.register(swagger, {
    openapi: {
      info: { title: 'Squad Admin Panel API', version: '0.1.0-p0' },
      components: {
        securitySchemes: { cookieAuth: { type: 'apiKey', in: 'cookie', name: '__Host-sid' } },
      },
      security: [{ cookieAuth: [] }],
    },
    transform: jsonSchemaTransform,
  });
  // No `config`/`uiHooks` needed here: `authPlugin`'s `onRequest` hook is
  // registered with `fastify-plugin` (`fp()`), so it is NOT encapsulated to its
  // registration point — Fastify applies it at the root scope to every route on
  // this instance, including these swagger-ui routes, regardless of the order
  // `register()` calls happen in. The routes carry no `config.public`/
  // `config.permissions`, so they fall through to the fail-closed default and
  // require a session like the rest of the API.
  await app.register(swaggerUi, { routePrefix: '/api/docs' });
  await app.register(websocketPlugin, { allowedOrigin: config.PANEL_PUBLIC_URL });
  await app.register(multipart, { limits: { fileSize: MEDIA_MAX_UPLOAD_BYTES, files: 1 } });

  await app.register(requestContextPlugin);
  await app.register(databasePlugin, { config });
  await app.register(redisPlugin, { config });
  lateSink.setInner(redisSinkStream({ redis: app.redis, defaultSource: 'api' }));
  await app.register(diagPlugin);
  await app.register(errorDiagPlugin);
  await app.register(dbHealthPlugin);
  await app.register(heartbeatWatchPlugin);
  await app.register(liveBusPlugin);
  await app.register(eventsFeedPlugin, { databaseUrl: config.DATABASE_URL });
  await app.register(bridgePlugin, { config });
  await app.register(bridgeHeartbeatPlugin);
  await app.register(metricsPlugin);
  await app.register(healthPlugin);
  await app.register(csrfPlugin);
  await app.register(authPlugin);
  await app.register(auditPlugin);
  await app.register(installProgressPlugin);
  await app.register(statusReconcilerPlugin);
  await app.register(orphanSweepPlugin, {
    sweepIntervalMs: config.HOST_ORPHAN_SWEEP_INTERVAL_MS,
    dockerPruneIntervalMs: config.HOST_DOCKER_PRUNE_INTERVAL_MS,
  });
  await app.register(sessionPrunePlugin);

  await registerRoutes(app as unknown as FastifyInstance);

  return app;
}
