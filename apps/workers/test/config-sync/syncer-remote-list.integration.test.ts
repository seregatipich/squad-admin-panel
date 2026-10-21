import { createDatabaseClient } from '@squad/db';
import { remoteListTokens, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from '../../../../packages/db/test/helpers/isolated-database.js';
import { ADMINS_CFG_STATUS_KEY_PREFIX, syncServerAdminsCfg } from '../../src/config-sync/syncer.js';

/**
 * Issue #196 phase 1: config-sync leaves `Admins.cfg` alone for a server that pulls the panel's
 * admin list, but only when the operator switched the server on AND a token bound to it was
 * fetched recently. Real Postgres and Redis; the bridge is a recording stand-in.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL;
const MINUTE = 60_000;

let isolated: Awaited<ReturnType<typeof createIsolatedPackageTestDatabase>>;
let db: ReturnType<typeof createDatabaseClient>;
let redis: Redis;
let serverId: string;

function logger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  } as never;
}

function bridge() {
  return {
    fileRead: vi.fn().mockResolvedValue({ content: '' }),
    fileAtomicWrite: vi.fn().mockResolvedValue({ written: true }),
  };
}

async function seedServer(adminsViaRemoteList: boolean): Promise<string> {
  const id = uuidv7();
  await db.insert(servers).values({
    id,
    displayName: `rl-${id}`,
    slug: `rl-${id}`,
    status: 'stopped',
    adminsViaRemoteList,
  });
  return id;
}

async function seedToken(opts: {
  serverId: string | null;
  kind?: 'admins' | 'bans';
  fetchedAgoMs: number | null;
  revoked?: boolean;
}): Promise<void> {
  await db.insert(remoteListTokens).values({
    id: uuidv7(),
    kind: opts.kind ?? 'admins',
    label: 'test',
    tokenHash: uuidv7(),
    serverId: opts.serverId,
    lastFetchedAt: opts.fetchedAgoMs === null ? null : new Date(Date.now() - opts.fetchedAgoMs),
    revokedAt: opts.revoked ? new Date() : null,
  });
}

async function sync(fakeBridge: ReturnType<typeof bridge>, mode: 'active' | 'passive' = 'active') {
  return syncServerAdminsCfg({ db, redis, bridge: fakeBridge as never, log: logger() }, serverId, {
    reason: mode === 'passive' ? 'drift_check' : 'role.update',
    actorPlayerId: null,
    mode,
    requestReload: false,
  });
}

describeIfDbAndRedis('config-sync skips servers that pull the admin list', () => {
  beforeAll(async () => {
    if (!DATABASE_URL || !REDIS_URL) throw new Error('integration infrastructure is required');
    isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'config_sync_remote_list');
    db = createDatabaseClient(isolated.url);
    redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
  }, 120_000);

  afterAll(async () => {
    await redis?.quit().catch(() => undefined);
    await isolated?.drop();
  });

  beforeEach(async () => {
    await db.delete(remoteListTokens);
  });

  afterEach(async () => {
    await redis.del(`${ADMINS_CFG_STATUS_KEY_PREFIX}${serverId}`);
  });

  it('writes the segment as before when the switch is off, even if a bound token is fetched', async () => {
    serverId = await seedServer(false);
    await seedToken({ serverId, fetchedAgoMs: MINUTE });
    const fakeBridge = bridge();
    const result = await sync(fakeBridge);
    expect(result.state).toBe('wrote');
    expect(fakeBridge.fileAtomicWrite).toHaveBeenCalledTimes(1);
  });

  it('skips the file when the switch is on and a bound admin token was fetched within 10 minutes', async () => {
    serverId = await seedServer(true);
    await seedToken({ serverId, fetchedAgoMs: 9 * MINUTE });
    const fakeBridge = bridge();
    const result = await sync(fakeBridge);
    expect(result.state).toBe('skipped');
    expect(fakeBridge.fileRead).not.toHaveBeenCalled();
    expect(fakeBridge.fileAtomicWrite).not.toHaveBeenCalled();
    expect(result.adminsCount).toBe(0);
  });

  it.each([
    ['no token at all', async () => undefined],
    ['a bound token never fetched', async () => seedToken({ serverId, fetchedAgoMs: null })],
    [
      'a bound token fetched 11 minutes ago',
      async () => seedToken({ serverId, fetchedAgoMs: 11 * MINUTE }),
    ],
    [
      'a revoked bound token',
      async () => seedToken({ serverId, fetchedAgoMs: MINUTE, revoked: true }),
    ],
    ['an unbound token', async () => seedToken({ serverId: null, fetchedAgoMs: MINUTE })],
    [
      'a bound ban-list token only',
      async () => seedToken({ serverId, kind: 'bans', fetchedAgoMs: MINUTE }),
    ],
  ])('keeps writing when the switch is on but there is %s', async (_name, arrange) => {
    serverId = await seedServer(true);
    await arrange();
    const fakeBridge = bridge();
    const result = await sync(fakeBridge);
    expect(result.state).toBe('wrote');
    expect(fakeBridge.fileAtomicWrite).toHaveBeenCalledTimes(1);
  });

  it('ignores the token of another server', async () => {
    serverId = await seedServer(true);
    const other = await seedServer(true);
    await seedToken({ serverId: other, fetchedAgoMs: MINUTE });
    const result = await sync(bridge());
    expect(result.state).toBe('wrote');
  });

  it('replaces a stale drift status with unknown on a skipped sweep, so no drift banner lingers', async () => {
    serverId = await seedServer(true);
    await redis.set(
      `${ADMINS_CFG_STATUS_KEY_PREFIX}${serverId}`,
      JSON.stringify({
        state: 'drift',
        last_synced_at: null,
        last_segment_hash: 'a',
        last_db_hash: 'b',
      }),
    );
    await seedToken({ serverId, fetchedAgoMs: MINUTE });
    const fakeBridge = bridge();
    const result = await sync(fakeBridge, 'passive');
    expect(result.state).toBe('skipped');
    const status = JSON.parse(
      (await redis.get(`${ADMINS_CFG_STATUS_KEY_PREFIX}${serverId}`)) ?? '{}',
    ) as { state: string };
    expect(status.state).toBe('unknown');
    expect(fakeBridge.fileAtomicWrite).not.toHaveBeenCalled();
  });

  it('resumes writing as soon as the server is switched off', async () => {
    serverId = await seedServer(true);
    await seedToken({ serverId, fetchedAgoMs: MINUTE });
    expect((await sync(bridge())).state).toBe('skipped');
    await db.update(servers).set({ adminsViaRemoteList: false }).where(eq(servers.id, serverId));
    expect((await sync(bridge())).state).toBe('wrote');
  });
});
