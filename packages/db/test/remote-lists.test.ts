import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDatabaseClient } from '../src/client.js';
import {
  ADMIN_LIST_PULL_WINDOW_MS,
  BAN_LIST_FETCH_GRACE_MS,
  BAN_LIST_FETCH_SLACK_MS,
  BAN_LIST_PULL_WINDOW_MS,
  loadBanListFetchStaleness,
  loadRemoteListPullState,
  resolveBanEnforcement,
  shouldSkipAdminsCfgWrite,
} from '../src/remote-lists.js';
import {
  matches,
  moderationActions,
  players,
  remoteListTokens,
  servers,
} from '../src/schema/index.js';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION_SQL = readFileSync(
  path.resolve(__dirname, '../drizzle/0162_remote_list_server_binding.sql'),
  'utf-8',
);
const NOW = new Date('2026-10-21T12:00:00.000Z');

let isolated: Awaited<ReturnType<typeof createIsolatedPackageTestDatabase>>;
let db: ReturnType<typeof createDatabaseClient>;

async function seedServer(
  flags: { admins?: boolean; bans?: boolean; status?: string; deleted?: boolean } = {},
): Promise<string> {
  const id = uuidv7();
  await db.insert(servers).values({
    id,
    displayName: `rl-${id}`,
    slug: `rl-${id}`,
    ...(flags.status ? { status: flags.status } : {}),
    ...(flags.deleted ? { deletedAt: NOW } : {}),
    adminsViaRemoteList: flags.admins ?? false,
    bansViaRemoteList: flags.bans ?? false,
  });
  return id;
}

async function seedToken(opts: {
  serverId: string | null;
  kind: 'admins' | 'bans';
  fetchedAgoMs: number | null;
  revoked?: boolean;
}) {
  await db.insert(remoteListTokens).values({
    id: uuidv7(),
    kind: opts.kind,
    label: 'test',
    tokenHash: uuidv7(),
    serverId: opts.serverId,
    lastFetchedAt: opts.fetchedAgoMs === null ? null : new Date(NOW.getTime() - opts.fetchedAgoMs),
    revokedAt: opts.revoked ? NOW : null,
  });
}

const MINUTE = 60_000;

async function seedMatches(serverId: string, starts: Date[]): Promise<void> {
  const newest = Math.max(...starts.map((startedAt) => startedAt.getTime()));
  // One open round per server: every round but the newest has ended.
  await db.insert(matches).values(
    starts.map((startedAt) => ({
      serverId,
      startedAt,
      ...(startedAt.getTime() === newest ? {} : { endedAt: new Date(startedAt.getTime() + 1000) }),
    })),
  );
}

describeIfDb('remote list pull state (#196)', () => {
  beforeAll(async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_remote_lists');
    db = createDatabaseClient(isolated.url);
  }, 120_000);

  afterAll(async () => {
    await db?.$client.end();
    await isolated?.drop();
  });

  beforeEach(async () => {
    await db.delete(remoteListTokens);
  });

  it('counts only active bound tokens of the kind and reports the newest fetch', async () => {
    const serverId = await seedServer();
    await seedToken({ serverId, kind: 'bans', fetchedAgoMs: 60_000 });
    await seedToken({ serverId, kind: 'bans', fetchedAgoMs: 30_000 });
    await seedToken({ serverId, kind: 'bans', fetchedAgoMs: 1_000, revoked: true });
    await seedToken({ serverId, kind: 'admins', fetchedAgoMs: 1_000 });
    await seedToken({ serverId: null, kind: 'bans', fetchedAgoMs: 1_000 });

    const state = await loadRemoteListPullState(db, serverId, 'bans', NOW);
    expect(state.tokenCount).toBe(2);
    expect(state.lastFetchedAt).toEqual(new Date(NOW.getTime() - 30_000));
    expect(state.pulling).toBe(true);
  });

  it('reports no fetch and not pulling for a server without tokens', async () => {
    const serverId = await seedServer();
    expect(await loadRemoteListPullState(db, serverId, 'admins', NOW)).toEqual({
      tokenCount: 0,
      lastFetchedAt: null,
      pulling: false,
    });
  });

  it('draws the pulling line at 10 minutes for the admin list and 3 hours for the ban list', async () => {
    const serverId = await seedServer();
    await seedToken({ serverId, kind: 'admins', fetchedAgoMs: ADMIN_LIST_PULL_WINDOW_MS });
    await seedToken({ serverId, kind: 'bans', fetchedAgoMs: BAN_LIST_PULL_WINDOW_MS });
    expect((await loadRemoteListPullState(db, serverId, 'admins', NOW)).pulling).toBe(true);
    expect((await loadRemoteListPullState(db, serverId, 'bans', NOW)).pulling).toBe(true);

    const later = new Date(NOW.getTime() + 1);
    expect((await loadRemoteListPullState(db, serverId, 'admins', later)).pulling).toBe(false);
    expect((await loadRemoteListPullState(db, serverId, 'bans', later)).pulling).toBe(false);
  });

  it('resolves the ban path to the list only with the switch on and a recent bound fetch', async () => {
    const off = await seedServer({ bans: false });
    await seedToken({ serverId: off, kind: 'bans', fetchedAgoMs: 1_000 });
    const idle = await seedServer({ bans: true });
    const stale = await seedServer({ bans: true });
    await seedToken({ serverId: stale, kind: 'bans', fetchedAgoMs: BAN_LIST_PULL_WINDOW_MS + 1 });
    const live = await seedServer({ bans: true });
    await seedToken({ serverId: live, kind: 'bans', fetchedAgoMs: 1_000 });

    expect(await resolveBanEnforcement(db, off, NOW)).toBe('bans_cfg');
    expect(await resolveBanEnforcement(db, idle, NOW)).toBe('bans_cfg');
    expect(await resolveBanEnforcement(db, stale, NOW)).toBe('bans_cfg');
    expect(await resolveBanEnforcement(db, live, NOW)).toBe('remote_list');
    expect(await resolveBanEnforcement(db, uuidv7(), NOW)).toBe('bans_cfg');
  });

  it('skips the Admins.cfg write only with the switch on and a recent bound admin fetch', async () => {
    const off = await seedServer({ admins: false });
    await seedToken({ serverId: off, kind: 'admins', fetchedAgoMs: 1_000 });
    const onlyBans = await seedServer({ admins: true });
    await seedToken({ serverId: onlyBans, kind: 'bans', fetchedAgoMs: 1_000 });
    const live = await seedServer({ admins: true });
    await seedToken({ serverId: live, kind: 'admins', fetchedAgoMs: 1_000 });

    expect(await shouldSkipAdminsCfgWrite(db, off, NOW)).toBe(false);
    expect(await shouldSkipAdminsCfgWrite(db, onlyBans, NOW)).toBe(false);
    expect(await shouldSkipAdminsCfgWrite(db, live, NOW)).toBe(true);
    expect(await shouldSkipAdminsCfgWrite(db, uuidv7(), NOW)).toBe(false);
  });

  it('binds a token to a server with a cascade, and keeps both switches off by default', async () => {
    const serverId = await seedServer();
    const [row] = await db
      .select({ admins: servers.adminsViaRemoteList, bans: servers.bansViaRemoteList })
      .from(servers);
    expect(row).toEqual({ admins: false, bans: false });
    await seedToken({ serverId, kind: 'bans', fetchedAgoMs: null });
    await db.$client`DELETE FROM servers WHERE id = ${serverId}`;
    expect(await db.select().from(remoteListTokens)).toEqual([]);
  });
});

describeIfDb('stale ban-list fetch detection (#196, S6)', () => {
  const HOUR = 3_600_000;
  /** How long after a match start the game's fetch reaches the panel when it is healthy. */
  const HEALTHY_FETCH_DELAY_MS = 10_000;

  beforeAll(async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_stale_fetch');
    db = createDatabaseClient(isolated.url);
  }, 120_000);

  afterAll(async () => {
    await db?.$client.end();
    await isolated?.drop();
  });

  beforeEach(async () => {
    await db.delete(remoteListTokens);
  });

  const agoFromNow = (ms: number): Date => new Date(NOW.getTime() - ms);

  async function seedBan(
    serverId: string,
    opts: { enforcedVia: 'remote_list' | 'bans_cfg'; reverted?: boolean; expiresAt?: Date },
  ): Promise<void> {
    const [player] = await db
      .insert(players)
      .values({
        steamId64: BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000)),
        canonicalName: 'Banned',
        canonicalNameNormalized: 'banned',
      })
      .returning({ id: players.id });
    await db.insert(moderationActions).values({
      playerId: (player as { id: string }).id,
      serverId,
      actionType: 'ban',
      authorSystemLabel: 'test',
      context: {
        enforced_via: opts.enforcedVia,
        ...(opts.expiresAt ? { expires_at: opts.expiresAt.toISOString() } : {}),
      },
      createdAt: agoFromNow(10 * HOUR),
      revertedAt: opts.reverted ? agoFromNow(HOUR) : null,
    });
  }

  /**
   * A running server with a bound ban token last fetched at `fetchedAt`, matches starting at
   * `starts` and `listOnlyBans` permanent bans that live only in the published list.
   */
  async function serverWith(
    fetchedAt: Date | null,
    starts: Date[],
    flags: { runtime?: 'container' | 'external'; listOnlyBans?: number } = {},
  ): Promise<string> {
    const serverId = await seedServer({ status: 'running' });
    if (flags.runtime) {
      await db.update(servers).set({ runtime: flags.runtime }).where(eq(servers.id, serverId));
    }
    await db.insert(remoteListTokens).values({
      id: uuidv7(),
      kind: 'bans',
      label: 'test',
      tokenHash: uuidv7(),
      serverId,
      lastFetchedAt: fetchedAt,
    });
    if (starts.length > 0) await seedMatches(serverId, starts);
    for (let index = 0; index < (flags.listOnlyBans ?? 1); index++) {
      await seedBan(serverId, { enforcedVia: 'remote_list' });
    }
    return serverId;
  }

  /** Match starts 45 minutes apart (the production cadence), the newest `latestAgoMs` before NOW. */
  const cadence = (latestAgoMs: number, count = 4): Date[] =>
    Array.from({ length: count }, (_, i) => agoFromNow(latestAgoMs + i * 45 * MINUTE));

  const afterStart = (start: Date): Date => new Date(start.getTime() + HEALTHY_FETCH_DELAY_MS);

  describe('a fetch missed at the latest match start (false negative of the cadence window)', () => {
    it.each([6, 10, 25, 44])(
      'flags it %i minutes after the start when only the previous start was fetched',
      async (minutesAgo) => {
        const starts = cadence(minutesAgo * MINUTE);
        const serverId = await serverWith(afterStart(starts[1] as Date), starts);

        expect((await loadBanListFetchStaleness(db, serverId, NOW))?.stale).toBe(true);
      },
    );

    it('reports the evidence: the missed start, the last fetch and its age', async () => {
      const starts = cadence(20 * MINUTE);
      const lastFetchedAt = afterStart(starts[1] as Date);
      const serverId = await serverWith(lastFetchedAt, starts);

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toEqual({
        stale: true,
        overdue: true,
        assessable: true,
        unassessableReason: null,
        lastFetchedAt,
        ageMs: NOW.getTime() - lastFetchedAt.getTime(),
        latestMatchStartedAt: starts[0],
        listOnlyBans: 1,
      });
    });

    it('flags a persistent outage one match after the last good fetch', async () => {
      const starts = cadence(10 * MINUTE, 4);
      const serverId = await serverWith(afterStart(starts[3] as Date), starts);

      expect((await loadBanListFetchStaleness(db, serverId, NOW))?.stale).toBe(true);
    });

    it('does not flag the start whose fetch arrived', async () => {
      const starts = cadence(20 * MINUTE);
      const serverId = await serverWith(afterStart(starts[0] as Date), starts);

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toMatchObject({
        stale: false,
        overdue: false,
        assessable: true,
        unassessableReason: null,
      });
    });
  });

  describe('timing slack and grace', () => {
    it('defers the verdict until the grace after a match start has passed', async () => {
      const previous = agoFromNow(50 * MINUTE);
      const justStarted = await serverWith(afterStart(previous), [
        agoFromNow(BAN_LIST_FETCH_GRACE_MS - 1),
        previous,
      ]);
      expect((await loadBanListFetchStaleness(db, justStarted, NOW))?.stale).toBe(false);

      const graceOver = await serverWith(afterStart(previous), [
        agoFromNow(BAN_LIST_FETCH_GRACE_MS + 1),
        previous,
      ]);
      expect((await loadBanListFetchStaleness(db, graceOver, NOW))?.stale).toBe(true);
    });

    it('accepts a fetch logged slightly before the start the panel recorded', async () => {
      const start = agoFromNow(20 * MINUTE);
      const fetchedJustBefore = await serverWith(
        new Date(start.getTime() - BAN_LIST_FETCH_SLACK_MS),
        [start],
      );
      expect((await loadBanListFetchStaleness(db, fetchedJustBefore, NOW))?.stale).toBe(false);

      const fetchedTooEarly = await serverWith(
        new Date(start.getTime() - BAN_LIST_FETCH_SLACK_MS - 1),
        [start],
      );
      expect((await loadBanListFetchStaleness(db, fetchedTooEarly, NOW))?.stale).toBe(true);
    });
  });

  describe('a server that starts no matches expects no fetch (false positive of the age window)', () => {
    it('does not flag an external server that stopped after its last fetched match', async () => {
      const start = agoFromNow(5 * HOUR);
      const serverId = await serverWith(afterStart(start), [start], { runtime: 'external' });

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toMatchObject({
        stale: false,
        assessable: false,
        unassessableReason: 'match_start_too_old',
      });
    });

    it('does not flag a server whose last start is older than the pull window, even unfetched', async () => {
      const start = agoFromNow(BAN_LIST_PULL_WINDOW_MS + MINUTE);
      const serverId = await serverWith(agoFromNow(10 * HOUR), [start], { runtime: 'external' });

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toMatchObject({
        stale: false,
        overdue: false,
        assessable: false,
        unassessableReason: 'match_start_too_old',
      });
    });

    it('stays assessable at the edge of the pull window', async () => {
      const start = agoFromNow(BAN_LIST_PULL_WINDOW_MS);
      const serverId = await serverWith(agoFromNow(10 * HOUR), [start], { runtime: 'external' });

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toMatchObject({
        overdue: true,
        assessable: true,
        unassessableReason: null,
      });
    });

    it('says it cannot judge a server without any match data, instead of reporting it healthy', async () => {
      const serverId = await serverWith(agoFromNow(10 * HOUR), [], { runtime: 'external' });

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toMatchObject({
        stale: false,
        overdue: false,
        assessable: false,
        unassessableReason: 'no_match_data',
        latestMatchStartedAt: null,
        listOnlyBans: 1,
      });
    });

    it('ignores match starts after the reference time', async () => {
      const serverId = await serverWith(agoFromNow(10 * HOUR), [new Date(NOW.getTime() + HOUR)]);

      expect((await loadBanListFetchStaleness(db, serverId, NOW))?.stale).toBe(false);
    });
  });

  describe('only a ban that lives in the list makes a missed fetch matter', () => {
    const overdueStarts = cadence(20 * MINUTE);

    async function overdueServerWithBans(bans: Parameters<typeof seedBan>[1][]): Promise<string> {
      const serverId = await serverWith(afterStart(overdueStarts[1] as Date), overdueStarts, {
        listOnlyBans: 0,
      });
      for (const ban of bans) await seedBan(serverId, ban);
      return serverId;
    }

    it('stays quiet when no ban is held by the list', async () => {
      const serverId = await overdueServerWithBans([]);

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toMatchObject({
        stale: false,
        overdue: true,
        listOnlyBans: 0,
      });
    });

    it('does not count bans in Bans.cfg, reverted bans or bans that expired', async () => {
      const serverId = await overdueServerWithBans([
        { enforcedVia: 'bans_cfg' },
        { enforcedVia: 'remote_list', reverted: true },
        { enforcedVia: 'remote_list', expiresAt: agoFromNow(MINUTE) },
      ]);

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toMatchObject({
        stale: false,
        listOnlyBans: 0,
      });
    });

    it('counts the permanent and the unexpired list-held bans of this server only', async () => {
      const serverId = await overdueServerWithBans([
        { enforcedVia: 'remote_list' },
        { enforcedVia: 'remote_list', expiresAt: new Date(NOW.getTime() + HOUR) },
      ]);
      const other = await serverWith(afterStart(overdueStarts[1] as Date), overdueStarts);

      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toMatchObject({
        stale: true,
        listOnlyBans: 2,
      });
      expect(await loadBanListFetchStaleness(db, other, NOW)).toMatchObject({ listOnlyBans: 1 });
    });
  });

  it('does not apply to a server that is not running, deleted, unbound, never fetched or revoked', async () => {
    const stopped = await seedServer({ status: 'stopped' });
    await seedToken({ serverId: stopped, kind: 'bans', fetchedAgoMs: 5 * HOUR });
    const deleted = await seedServer({ status: 'stopped', deleted: true });
    await seedToken({ serverId: deleted, kind: 'bans', fetchedAgoMs: 5 * HOUR });
    const unbound = await seedServer({ status: 'running' });
    await seedToken({ serverId: null, kind: 'bans', fetchedAgoMs: 5 * HOUR });
    const adminsOnly = await seedServer({ status: 'running' });
    await seedToken({ serverId: adminsOnly, kind: 'admins', fetchedAgoMs: 5 * HOUR });
    const never = await serverWith(null, cadence(20 * MINUTE));
    const revoked = await seedServer({ status: 'running' });
    await seedToken({ serverId: revoked, kind: 'bans', fetchedAgoMs: 5 * HOUR, revoked: true });

    for (const serverId of [stopped, deleted, unbound, adminsOnly, never, revoked, uuidv7()]) {
      expect(await loadBanListFetchStaleness(db, serverId, NOW)).toBeNull();
    }
  });
});

describeIfDb('migration 0162 remote_list_server_binding (#196)', () => {
  it('applies on the previous schema, is idempotent, and leaves existing tokens unbound', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const previous = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_rl_binding', {
      throughMigration: '0161_config_snapshots',
    });
    const sql = postgres(previous.url, { max: 1, onnotice: () => undefined });
    try {
      await sql`INSERT INTO remote_list_tokens (id, kind, label, token_hash)
        VALUES (gen_random_uuid(), 'bans', 'old', 'old-hash')`;
      await sql.unsafe(MIGRATION_SQL);
      await sql.unsafe(MIGRATION_SQL);

      const [old] = await sql<{ server_id: string | null }[]>`
        SELECT server_id FROM remote_list_tokens WHERE token_hash = 'old-hash'`;
      expect(old?.server_id).toBeNull();
      const [server] = await sql<{ id: string; a: boolean; b: boolean }[]>`
        INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'Binding', 'binding')
        RETURNING id, admins_via_remote_list AS a, bans_via_remote_list AS b`;
      expect(server).toMatchObject({ a: false, b: false });
      await sql`INSERT INTO remote_list_tokens (id, kind, label, token_hash, server_id)
        VALUES (gen_random_uuid(), 'admins', 'bound', 'bound-hash', ${server?.id ?? null})`;
      await sql`DELETE FROM servers WHERE id = ${server?.id ?? null}`;
      const [left] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM remote_list_tokens WHERE token_hash = 'bound-hash'`;
      expect(left?.n).toBe(0);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await previous.drop();
    }
  }, 120_000);
});
