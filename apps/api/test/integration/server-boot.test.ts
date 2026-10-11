import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { players, roles } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import type { AppConfig } from '../../src/config.js';
import { createSession } from '../../src/lib/sessions.js';
import { buildServer } from '../../src/server.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { ensureWorkerDatabase, hostRedisUrl } from './isolated-db.js';

/**
 * Boots the production `buildServer` (not the harness's hand-copied plugin
 * list) against the worker database and Redis. Only the bridge is faked, and
 * only by pointing it at a socket path nothing listens on: the client connects
 * lazily and retries in the background, so no bridge process is needed. The
 * plugins the harness omits (helmet, the pre-auth rate limiter, swagger-ui and
 * its auth coverage, the database/redis/bridge/metrics plugins) are exercised
 * for real.
 */

const OWNER_STEAM_ID64 = testSteamId(189600);
const PRE_AUTH_LIMIT = 3000;

let app: FastifyInstance;
let mediaDir: string;
let ownerCookie: string;

describeIfDbAndRedis('production buildServer', () => {
  beforeAll(async () => {
    mediaDir = mkdtempSync(path.join(tmpdir(), 'squad-server-boot-'));
    const config = {
      NODE_ENV: 'test',
      API_HOST: '127.0.0.1',
      API_PORT: 0,
      DATABASE_URL: await ensureWorkerDatabase(),
      REDIS_URL: hostRedisUrl(),
      APP_ENCRYPTION_KEY: Buffer.alloc(32, 0x42).toString('base64'),
      SESSION_SECRET: 'b'.repeat(48),
      SESSION_TTL_SECONDS: 21600,
      SESSION_ABSOLUTE_TTL_SECONDS: 2_592_000,
      SESSION_TOUCH_THROTTLE_SECONDS: 60,
      BRIDGE_SOCKET: path.join(mediaDir, 'no-such-bridge.sock'),
      APP_DOMAIN: 'test.localhost',
      PANEL_PUBLIC_URL: 'https://panel.test',
      LOG_LEVEL: 'fatal',
      MEDIA_STORAGE_DIR: mediaDir,
      HOST_ORPHAN_SWEEP_INTERVAL_MS: 5 * 60_000,
      HOST_DOCKER_PRUNE_INTERVAL_MS: 24 * 60 * 60_000,
    } as AppConfig;
    app = (await buildServer(config)) as unknown as FastifyInstance;
    await app.ready();

    const [ownerRole] = await app.db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
      .limit(1);
    const [owner] = await app.db
      .insert(players)
      .values({
        steamId64: OWNER_STEAM_ID64,
        canonicalName: 'Boot Owner',
        canonicalNameNormalized: 'boot owner',
        roleId: ownerRole?.id,
      })
      .returning({ id: players.id });
    const { token } = await createSession(app.db, app.redis, {
      playerId: owner?.id ?? '',
      ip: null,
      userAgent: 'server-boot-test',
      ttlMs: 21_600_000,
    });
    ownerCookie = `__Host-sid=${token}`;
  });

  afterAll(async () => {
    await app?.close();
    rmSync(mediaDir, { recursive: true, force: true });
  });

  it('serves a public route with the full set of security headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/health', remoteAddress: '198.51.100.10' });

    expect(res.statusCode).toBe(200);
    expect(res.headers['strict-transport-security']).toContain('max-age=');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res.headers['permissions-policy']).toContain('camera=()');
  });

  it('puts the security headers on the auth hook early 401 too', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/players',
      remoteAddress: '198.51.100.11',
    });

    expect(res.statusCode).toBe(401);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['permissions-policy']).toContain('camera=()');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  it('answers a registerRoutes route for an authenticated owner', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/roles',
      headers: { cookie: ownerCookie },
      remoteAddress: '198.51.100.12',
    });

    expect(res.statusCode).toBe(200);
  });

  it('answers an unknown path with the flat 404 envelope', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/definitely-not-a-route',
      headers: { cookie: ownerCookie },
      remoteAddress: '198.51.100.12',
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('answers a body that fails the schema with the flat validation_failed envelope', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      headers: { cookie: ownerCookie },
      payload: { name: 12 },
      remoteAddress: '198.51.100.12',
    });

    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json()).sort()).toEqual(['error', 'message']);
    expect(res.json().error).toBe('validation_failed');
  });

  it('keeps the OpenAPI document behind authentication', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/docs/json',
      remoteAddress: '198.51.100.13',
    });

    expect(res.statusCode).toBe(401);
  });

  it('adds the generated operationId to every route of the served OpenAPI document', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/docs/json',
      headers: { cookie: ownerCookie },
      remoteAddress: '198.51.100.12',
    });

    expect(res.statusCode).toBe(200);
    const spec = res.json<{ paths: Record<string, Record<string, { operationId?: string }>> }>();
    expect(spec.paths['/api/v1/health/workers']?.get?.operationId).toBe('get_health_workers');
    expect(spec.paths['/api/v1/roles/{id}']?.put?.operationId).toBe('put_roles_by_id');
  });

  it('throttles one client IP with 429 once the pre-auth budget is spent', async () => {
    const remoteAddress = '198.51.100.200';
    // Unauthenticated 401s: the auth hook answers before the per-route limiter
    // (1200 per minute) counts them, so only the pre-auth limiter can stop this.
    const probe = () => app.inject({ method: 'GET', url: '/api/v1/players', remoteAddress });
    let lastStatus = 0;
    for (let i = 0; i < PRE_AUTH_LIMIT; i++) lastStatus = (await probe()).statusCode;
    expect(lastStatus).toBe(401);

    const limited = await probe();

    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe('rate_limited');
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.headers['x-content-type-options']).toBe('nosniff');
    const otherClient = await app.inject({
      method: 'GET',
      url: '/health',
      remoteAddress: '198.51.100.201',
    });
    expect(otherClient.statusCode).toBe(200);
  }, 60_000);
});
