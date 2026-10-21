import { createDatabaseClient } from '@squad/db';
import { auditLog, remoteListTokens, servers } from '@squad/db/schema';
import { desc, eq, sql } from 'drizzle-orm';
import Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

/** A bridge stand-in over one file: reads return what the last write stored. */
function bridge(initial = '') {
  let content = initial;
  return {
    fileRead: vi.fn(async () => ({ content })),
    fileAtomicWrite: vi.fn(async ({ content: written }: { content: string }) => {
      content = written;
      return { written: true };
    }),
    current: () => content,
  };
}

const STALE_ADMINS_CFG = [
  '//SQUAD-PANEL BEGIN — не редактировать вручную',
  'Group=Demoted:kick,ban',
  '',
  'Admin=0002aa0186d9414e8e15c66eb3dbf7e5:Demoted',
  '//SQUAD-PANEL END',
  '',
  'Admin=76561198000000001:Manual // hand edit',
  '',
].join('\r\n');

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

  it('writes no segment when the switch is on and a bound admin token was fetched within 10 minutes', async () => {
    serverId = await seedServer(true);
    await seedToken({ serverId, fetchedAgoMs: 9 * MINUTE });
    const fakeBridge = bridge();
    const result = await sync(fakeBridge);
    expect(result.state).toBe('skipped');
    expect(fakeBridge.fileAtomicWrite).not.toHaveBeenCalled();
    expect(result.adminsCount).toBe(0);
  });

  it('skips without writing once the managed segment is empty, and leaves a file with no segment alone', async () => {
    serverId = await seedServer(true);
    await seedToken({ serverId, fetchedAgoMs: 9 * MINUTE });
    const emptied = bridge(
      ['//SQUAD-PANEL BEGIN — не редактировать вручную', '//SQUAD-PANEL END', ''].join('\r\n'),
    );
    expect((await sync(emptied)).state).toBe('skipped');
    expect(emptied.fileAtomicWrite).not.toHaveBeenCalled();

    const untouched = bridge('Admin=76561198000000001:Manual\r\n');
    expect((await sync(untouched)).state).toBe('skipped');
    expect(untouched.fileAtomicWrite).not.toHaveBeenCalled();
  });

  it('empties a managed segment left from before the switch once, keeps the lines outside it, then skips', async () => {
    serverId = await seedServer(true);
    await seedToken({ serverId, fetchedAgoMs: MINUTE });
    const fakeBridge = bridge(STALE_ADMINS_CFG);

    const first = await sync(fakeBridge);
    expect(first.state).toBe('wrote');
    expect(fakeBridge.fileAtomicWrite).toHaveBeenCalledTimes(1);
    expect(fakeBridge.current()).not.toContain('Demoted');
    expect(fakeBridge.current()).toContain('Admin=76561198000000001:Manual // hand edit');
    expect(fakeBridge.current()).toContain('//SQUAD-PANEL BEGIN');
    expect(fakeBridge.current()).toContain('//SQUAD-PANEL END');
    const status = JSON.parse(
      (await redis.get(`${ADMINS_CFG_STATUS_KEY_PREFIX}${serverId}`)) ?? '{}',
    ) as { state: string };
    expect(status.state).toBe('unknown');

    const second = await sync(fakeBridge);
    expect(second.state).toBe('skipped');
    expect(fakeBridge.fileAtomicWrite).toHaveBeenCalledTimes(1);
  });

  it('cleans the segment on a passive sweep too, and reports an unreadable file instead of skipping', async () => {
    serverId = await seedServer(true);
    await seedToken({ serverId, fetchedAgoMs: MINUTE });
    const passive = bridge(STALE_ADMINS_CFG);
    expect((await sync(passive, 'passive')).state).toBe('wrote');
    expect(passive.current()).not.toContain('Demoted');

    const broken = bridge(STALE_ADMINS_CFG);
    broken.fileRead.mockRejectedValue(new Error('bridge unavailable'));
    const result = await sync(broken);
    expect(result.state).toBe('unreachable');
    expect(broken.fileAtomicWrite).not.toHaveBeenCalled();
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
    const fakeBridge = bridge('Admin=76561198000000001:Manual\r\n');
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
    expect((await sync(bridge('Admin=76561198000000001:Manual\r\n'))).state).toBe('skipped');
    await db.update(servers).set({ adminsViaRemoteList: false }).where(eq(servers.id, serverId));
    expect((await sync(bridge())).state).toBe('wrote');
  });

  describe('when the pull evidence lapses after the cleanup emptied the segment', () => {
    let seededRoleId: string | null = null;
    let seededPlayerId: string | null = null;

    /** Seeds one role and one admin so the DB-generated segment is not empty. */
    async function seedAdmin(): Promise<void> {
      const suffix = uuidv7().replaceAll('-', '').slice(0, 12);
      const roleId = uuidv7();
      const playerId = uuidv7();
      seededRoleId = roleId;
      seededPlayerId = playerId;
      await db.execute(
        sql`INSERT INTO roles (id, name) VALUES (${roleId}, ${`Moderator-${suffix}`})`,
      );
      await db.execute(
        sql`INSERT INTO role_squad_permissions (role_id, squad_permission_key) VALUES (${roleId}, 'kick')`,
      );
      await db.execute(
        sql`INSERT INTO players (id, canonical_name, canonical_name_normalized, eos_id, role_id)
            VALUES (${playerId}, ${`Admin-${suffix}`}, ${`admin-${suffix}`}, ${`0002${suffix}${'0'.repeat(16)}`}, ${roleId})`,
      );
    }

    afterEach(async () => {
      if (seededPlayerId) await db.execute(sql`DELETE FROM players WHERE id = ${seededPlayerId}`);
      if (seededRoleId) {
        await db.execute(sql`DELETE FROM role_squad_permissions WHERE role_id = ${seededRoleId}`);
        await db.execute(sql`DELETE FROM roles WHERE id = ${seededRoleId}`);
      }
      seededRoleId = null;
      seededPlayerId = null;
    });

    it('writes the segment back on the next passive sweep, and not before the evidence lapses', async () => {
      await seedAdmin();
      serverId = await seedServer(true);
      await seedToken({ serverId, fetchedAgoMs: MINUTE });
      const fakeBridge = bridge(STALE_ADMINS_CFG);

      expect((await sync(fakeBridge)).state).toBe('wrote');
      expect(fakeBridge.current()).not.toContain('Group=Moderator');
      const writesAfterCleanup = fakeBridge.fileAtomicWrite.mock.calls.length;

      expect((await sync(fakeBridge, 'passive')).state).toBe('skipped');
      expect(fakeBridge.fileAtomicWrite).toHaveBeenCalledTimes(writesAfterCleanup);

      await db
        .update(remoteListTokens)
        .set({ lastFetchedAt: new Date(Date.now() - 11 * MINUTE) })
        .where(eq(remoteListTokens.serverId, serverId));

      const restored = await sync(fakeBridge, 'passive');
      expect(restored.state).toBe('wrote');
      expect(fakeBridge.current()).toContain('Group=Moderator');
      expect(fakeBridge.current()).toContain('Admin=76561198000000001:Manual // hand edit');

      const again = await sync(fakeBridge, 'passive');
      expect(again.state).toBe('in_sync');
      const [lastAudit] = await db
        .select({ actionType: auditLog.actionType, context: auditLog.context })
        .from(auditLog)
        .where(eq(auditLog.targetId, serverId))
        .orderBy(desc(auditLog.id))
        .limit(1);
      expect(lastAudit?.actionType).toBe('admins_cfg.synced');
      expect(lastAudit?.context).toMatchObject({ restored: 'remote_list_lapsed' });
    });

    it('leaves a segment alone that was emptied without the cleanup, as drift', async () => {
      await seedAdmin();
      serverId = await seedServer(false);
      const emptied = bridge(
        ['//SQUAD-PANEL BEGIN — не редактировать вручную', '//SQUAD-PANEL END', ''].join('\r\n'),
      );
      const result = await sync(emptied, 'passive');
      expect(result.state).toBe('drift');
      expect(emptied.fileAtomicWrite).not.toHaveBeenCalled();
    });
  });
});
