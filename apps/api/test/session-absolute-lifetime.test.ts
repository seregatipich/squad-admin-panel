import cookie from '@fastify/cookie';
import type { BridgeClient } from '@squad/bridge-client';
import * as schema from '@squad/db/schema';
import { players, roles, sessions as sessionsTable } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import Redis from 'ioredis';
import postgres from 'postgres';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession, resolveSession } from '../src/lib/sessions.js';
import authPlugin, { SESSION_COOKIE } from '../src/plugins/auth.js';
import liveBusPlugin from '../src/plugins/live-bus.js';
import authRoutes from '../src/routes/auth.js';
import { createIsolatedSchema, makeFakeBridge, runMigrations } from './integration/harness.js';
import { hostRedisUrl } from './integration/isolated-db.js';

const DAY_SECONDS = 24 * 60 * 60;

async function buildApp(opts: { dbUrl: string; absoluteTtlSeconds?: number }) {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const sql = postgres(opts.dbUrl, { max: 4, onnotice: () => undefined });
  // biome-ignore lint/suspicious/noExplicitAny: integration test
  const db = drizzle(sql, { schema }) as any;
  const redis = new Redis(hostRedisUrl());
  app.decorate('db', db);
  app.decorate('redis', redis);
  app.decorate('bridge', makeFakeBridge() as unknown as BridgeClient);
  const testConfig = {
    PANEL_PUBLIC_URL: 'https://panel.test',
    STEAM_API_KEY: '',
    SESSION_TTL_SECONDS: 21600,
    SESSION_TOUCH_THROTTLE_SECONDS: 60,
    SESSION_ABSOLUTE_TTL_SECONDS: opts.absoluteTtlSeconds ?? 30 * DAY_SECONDS,
  };
  // biome-ignore lint/suspicious/noExplicitAny: simplified test config
  app.decorate('config', testConfig as any);
  await app.register(cookie, { secret: 'a'.repeat(48) });
  await app.register(liveBusPlugin);
  await app.register(authPlugin);
  await app.register(authRoutes);
  await app.ready();
  return {
    app,
    db,
    redis,
    sql,
    cleanup: async () => {
      await app.close();
      await sql.end({ timeout: 5 });
      await redis.flushdb();
      await redis.quit();
    },
  };
}

async function seedAuthedPlayer(
  // biome-ignore lint/suspicious/noExplicitAny: drizzle test handle
  db: any,
  redis: Redis,
  steamId64: bigint,
  scope: 'panel' | 'self_service' = 'panel',
): Promise<{ token: string; sessionId: string }> {
  const ownerRoleRows = await db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
    .limit(1);
  const ownerRoleId = ownerRoleRows[0]?.id;
  if (!ownerRoleId) throw new Error('Owner role missing — migration 0009 not applied?');
  const [{ id: playerId }] = await db
    .insert(players)
    .values({
      steamId64,
      canonicalName: 'TestPlayer',
      canonicalNameNormalized: 'testplayer',
      roleId: ownerRoleId,
    })
    .returning({ id: players.id });
  const result = await createSession(db, redis, {
    playerId,
    ip: null,
    userAgent: 'test-ua',
    ttlMs: 21600 * 1000,
    scope,
  });
  return { token: result.token, sessionId: result.session.id };
}

/** Moves a session's creation time into the past without touching its sliding deadline. */
async function backdateCreation(
  // biome-ignore lint/suspicious/noExplicitAny: drizzle test handle
  db: any,
  redis: Redis,
  sessionId: string,
  ageSeconds: number,
): Promise<void> {
  await db
    .update(sessionsTable)
    .set({ createdAt: new Date(Date.now() - ageSeconds * 1000) })
    .where(eq(sessionsTable.id, sessionId));
  await redis.del(`session:${sessionId}`);
}

describe('absolute session lifetime (ASVS 3.3.2)', () => {
  let schemaInfo: Awaited<ReturnType<typeof createIsolatedSchema>>;
  let h: Awaited<ReturnType<typeof buildApp>>;

  beforeEach(async () => {
    schemaInfo = await createIsolatedSchema();
    await runMigrations(schemaInfo.url);
    h = await buildApp({ dbUrl: schemaInfo.url });
  });
  afterEach(async () => {
    await h.cleanup();
    await schemaInfo.drop();
  });

  const whoAmI = (token: string) =>
    h.app.inject({ method: 'GET', url: '/api/v1/me', cookies: { [SESSION_COOKIE]: token } });

  it('rejects a recently active session older than the cap and deletes it', async () => {
    const { token, sessionId } = await seedAuthedPlayer(h.db, h.redis, 76561198000000401n);
    await backdateCreation(h.db, h.redis, sessionId, 31 * DAY_SECONDS);
    // Active just now, with a sliding deadline far in the future.
    await h.db
      .update(sessionsTable)
      .set({ lastActivityAt: new Date(), expiresAt: new Date(Date.now() + 6 * 3600_000) })
      .where(eq(sessionsTable.id, sessionId));

    expect((await whoAmI(token)).statusCode).toBe(401);
    const rows = await h.db.select().from(sessionsTable).where(eq(sessionsTable.id, sessionId));
    expect(rows).toHaveLength(0);
  });

  it('keeps accepting a session younger than the cap', async () => {
    const { token, sessionId } = await seedAuthedPlayer(h.db, h.redis, 76561198000000402n);
    await backdateCreation(h.db, h.redis, sessionId, 29 * DAY_SECONDS);

    expect((await whoAmI(token)).statusCode).toBe(200);
    expect((await whoAmI(token)).statusCode).toBe(200);
  });

  it('applies to self-service sessions too', async () => {
    const { token, sessionId } = await seedAuthedPlayer(
      h.db,
      h.redis,
      76561198000000403n,
      'self_service',
    );
    await backdateCreation(h.db, h.redis, sessionId, 31 * DAY_SECONDS);

    expect((await whoAmI(token)).statusCode).toBe(401);
  });

  it('honours a cap configured through SESSION_ABSOLUTE_TTL_SECONDS', async () => {
    await h.cleanup();
    h = await buildApp({ dbUrl: schemaInfo.url, absoluteTtlSeconds: 3600 });
    const { token, sessionId } = await seedAuthedPlayer(h.db, h.redis, 76561198000000404n);
    await backdateCreation(h.db, h.redis, sessionId, 2 * 3600);

    expect((await whoAmI(token)).statusCode).toBe(401);
  });

  it('enforces the cap on a session served from the Redis cache', async () => {
    const { token } = await seedAuthedPlayer(h.db, h.redis, 76561198000000405n);
    // createSession primed the cache; resolving with a 1 s cap after 1.2 s must reject.
    expect(await resolveSession(h.db, h.redis, token, 1)).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(await resolveSession(h.db, h.redis, token, 1)).toBeNull();
    expect(await h.db.select().from(sessionsTable)).toHaveLength(0);
  });
});
