import { readFileSync } from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createDatabaseClient } from '../src/client.js';
import {
  ADMIN_LIST_PULL_WINDOW_MS,
  BAN_LIST_FETCH_GRACE_MS,
  BAN_LIST_PULL_WINDOW_MS,
  BAN_LIST_STALE_MIN_WINDOW_MS,
  loadBanListFetchStaleness,
  loadRemoteListPullState,
  resolveBanEnforcement,
  resolveBanListStaleWindow,
  shouldSkipAdminsCfgWrite,
} from '../src/remote-lists.js';
import { matches, remoteListTokens, servers } from '../src/schema/index.js';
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

/** Start times `gapMs` apart, newest first, the newest `latestAgoMs` before NOW. */
function matchStarts(count: number, gapMs: number, latestAgoMs = 5 * MINUTE): Date[] {
  return Array.from(
    { length: count },
    (_, index) => new Date(NOW.getTime() - latestAgoMs - index * gapMs),
  );
}

async function seedMatches(serverId: string, starts: Date[]): Promise<void> {
  await db.insert(matches).values(starts.map((startedAt) => ({ serverId, startedAt })));
}

it('keeps the fixed 3 hour stale window without enough match starts to measure', () => {
  expect(resolveBanListStaleWindow([])).toEqual({
    windowMs: BAN_LIST_PULL_WINDOW_MS,
    source: 'fixed',
  });
  expect(resolveBanListStaleWindow(matchStarts(5, 45 * MINUTE))).toEqual({
    windowMs: BAN_LIST_PULL_WINDOW_MS,
    source: 'fixed',
  });
});

it('measures the stale window as twice the median match gap plus the grace', () => {
  expect(resolveBanListStaleWindow(matchStarts(6, 45 * MINUTE))).toEqual({
    windowMs: 2 * 45 * MINUTE + BAN_LIST_FETCH_GRACE_MS,
    source: 'matches',
  });
});

it('clamps the measured window between 30 minutes and the 3 hour pull window', () => {
  expect(resolveBanListStaleWindow(matchStarts(8, 5 * MINUTE)).windowMs).toBe(
    BAN_LIST_STALE_MIN_WINDOW_MS,
  );
  expect(resolveBanListStaleWindow(matchStarts(8, 150 * MINUTE)).windowMs).toBe(
    BAN_LIST_PULL_WINDOW_MS,
  );
});

it('ignores gaps longer than the pull window, which are the server being down', () => {
  const starts = [
    ...matchStarts(4, 40 * MINUTE),
    new Date(NOW.getTime() - 20 * 3_600_000),
    new Date(NOW.getTime() - 20 * 3_600_000 - 40 * MINUTE),
    new Date(NOW.getTime() - 20 * 3_600_000 - 80 * MINUTE),
  ];
  const window = resolveBanListStaleWindow(starts);
  expect(window.source).toBe('matches');
  expect(window.windowMs).toBe(2 * 40 * MINUTE + BAN_LIST_FETCH_GRACE_MS);
});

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

  async function runningServerFetchedAgo(fetchedAgoMs: number | null): Promise<string> {
    const serverId = await seedServer({ status: 'running' });
    await seedToken({ serverId, kind: 'bans', fetchedAgoMs });
    return serverId;
  }

  it('flags a fetch older than twice the measured match gap and reports the window it used', async () => {
    const serverId = await runningServerFetchedAgo(110 * MINUTE);
    await seedMatches(serverId, matchStarts(8, 45 * MINUTE, 30 * MINUTE));

    expect(await loadBanListFetchStaleness(db, serverId, NOW)).toEqual({
      stale: true,
      lastFetchedAt: new Date(NOW.getTime() - 110 * MINUTE),
      ageMs: 110 * MINUTE,
      windowMs: 100 * MINUTE,
      windowSource: 'matches',
    });
  });

  it('does not flag a fetch within the window, one match old or a long match', async () => {
    const serverId = await runningServerFetchedAgo(100 * MINUTE);
    await seedMatches(serverId, matchStarts(8, 45 * MINUTE, 30 * MINUTE));
    expect((await loadBanListFetchStaleness(db, serverId, NOW))?.stale).toBe(false);

    const oneMatchOld = await runningServerFetchedAgo(50 * MINUTE);
    await seedMatches(oneMatchOld, matchStarts(8, 45 * MINUTE, 30 * MINUTE));
    expect((await loadBanListFetchStaleness(db, oneMatchOld, NOW))?.stale).toBe(false);
  });

  it('falls back to the fixed 3 hour window for a server without match history', async () => {
    const fresh = await runningServerFetchedAgo(BAN_LIST_PULL_WINDOW_MS);
    expect(await loadBanListFetchStaleness(db, fresh, NOW)).toMatchObject({
      stale: false,
      windowMs: BAN_LIST_PULL_WINDOW_MS,
      windowSource: 'fixed',
    });

    const overdue = await runningServerFetchedAgo(BAN_LIST_PULL_WINDOW_MS + 1);
    expect((await loadBanListFetchStaleness(db, overdue, NOW))?.stale).toBe(true);
  });

  it('defers the verdict while a match has just started, then flags it', async () => {
    const justStarted = await runningServerFetchedAgo(4 * 3_600_000);
    await seedMatches(justStarted, matchStarts(1, 0, BAN_LIST_FETCH_GRACE_MS - 1));
    expect((await loadBanListFetchStaleness(db, justStarted, NOW))?.stale).toBe(false);

    const missed = await runningServerFetchedAgo(4 * 3_600_000);
    await seedMatches(missed, matchStarts(1, 0, BAN_LIST_FETCH_GRACE_MS));
    expect((await loadBanListFetchStaleness(db, missed, NOW))?.stale).toBe(true);
  });

  it('does not apply to a server that is not running, deleted, unbound, never fetched or revoked', async () => {
    const stopped = await seedServer({ status: 'stopped' });
    await seedToken({ serverId: stopped, kind: 'bans', fetchedAgoMs: 5 * 3_600_000 });
    const deleted = await seedServer({ status: 'stopped', deleted: true });
    await seedToken({ serverId: deleted, kind: 'bans', fetchedAgoMs: 5 * 3_600_000 });
    const unbound = await seedServer({ status: 'running' });
    await seedToken({ serverId: null, kind: 'bans', fetchedAgoMs: 5 * 3_600_000 });
    const adminsOnly = await seedServer({ status: 'running' });
    await seedToken({ serverId: adminsOnly, kind: 'admins', fetchedAgoMs: 5 * 3_600_000 });
    const never = await runningServerFetchedAgo(null);
    const revoked = await seedServer({ status: 'running' });
    await seedToken({
      serverId: revoked,
      kind: 'bans',
      fetchedAgoMs: 5 * 3_600_000,
      revoked: true,
    });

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
