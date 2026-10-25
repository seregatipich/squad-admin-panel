import {
  adminsCfgSyncOutbox,
  auditLog,
  clanMembers,
  clans,
  createDatabaseClient,
  playerIpHistory,
  playerNameHistory,
  players,
  roleSquadPermissions,
  roles,
  servers,
} from '@squad/db';
import type { EventEnvelope, PlayerConnectedPayload } from '@squad/shared-types';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { handlePlayerConnected } from '../../src/log-ingest/player-identity/store.js';

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = '00000000-0000-7000-8000-000000000122';

// Test-range identities (unique per file) so cleanup stays scoped to this suite.
const EOS_IDEMPOTENT = 'aa00000000000000000000000000e001';
const EOS_CONCURRENT = 'aa00000000000000000000000000e002';
const EOS_RENAME = 'aa00000000000000000000000000e003';
const EOS_BACKFILL = 'aa00000000000000000000000000e004';
const EOS_CONFLICT = 'aa00000000000000000000000000e005';
const EOS_IP = 'aa00000000000000000000000000e006';
const EOS_ATOMIC = 'aa00000000000000000000000000e007';
const EOS_REPLAY = 'aa00000000000000000000000000e008';
const EOS_REPLAY_CONFLICT = 'aa00000000000000000000000000e009';
const ALL_EOS = [
  EOS_REPLAY,
  EOS_REPLAY_CONFLICT,
  EOS_ATOMIC,
  EOS_IDEMPOTENT,
  EOS_CONCURRENT,
  EOS_RENAME,
  EOS_BACKFILL,
  EOS_CONFLICT,
  EOS_IP,
];

const STEAM_BACKFILL = '76561199220000004';
const STEAM_CONFLICT_1 = '76561199220000051';
const STEAM_CONFLICT_2 = '76561199220000052';
const STEAM_IP = '76561199220000006';
const STEAM_ATOMIC = '76561199220000007';
const STEAM_PRECEDENCE = '76561199220000053';

function connectEvent(
  payload: Partial<PlayerConnectedPayload>,
  ts: Date = new Date(),
): EventEnvelope {
  return {
    event_id: uuidv7(),
    version: 1,
    type: 'player.connected',
    server_id: SERVER_ID,
    ts: ts.toISOString(),
    actor: null,
    correlation_id: null,
    payload: {
      steam_id64: null as unknown as string,
      eos_id: null,
      name: 'PL1 Player',
      ip: null,
      ...payload,
    },
  };
}

async function cleanup(): Promise<void> {
  // `audit_log` is append-only (trigger-enforced), so audit rows cannot be
  // deleted. Each test creates players with fresh uuidv7 ids, so audit counts
  // queried by `target_id` stay scoped to a single run regardless. Deleting the
  // players cascades their name/ip history away.
  await db.delete(players).where(inArray(players.eosId, ALL_EOS));
  await db.delete(players).where(eq(players.steamId64, BigInt(STEAM_PRECEDENCE)));
}

afterEach(cleanup);
afterAll(async () => {
  await cleanup();
  await db.$client.end();
});

async function playerByEos(eosId: string) {
  const rows = await db.select().from(players).where(eq(players.eosId, eosId)).limit(1);
  return rows[0];
}

async function auditsFor(playerId: string, action: string) {
  return db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.targetId, playerId), eq(auditLog.actionType, action)));
}

describeIfDb('handlePlayerConnected (real database)', () => {
  it('is idempotent: a repeated identical connect creates no new rows', async () => {
    const event = connectEvent({ eos_id: EOS_IDEMPOTENT, steam_id64: '76561199220000001' });
    const first = await handlePlayerConnected(db, event);
    expect(first).toMatchObject({ outcome: 'created' });

    const created = await playerByEos(EOS_IDEMPOTENT);
    const firstSeen = created?.lastSeenAt;

    const second = await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_IDEMPOTENT,
        steam_id64: '76561199220000001',
      }),
    );
    expect(second).toMatchObject({ outcome: 'updated', nameChanged: false });

    const rows = await db.select().from(players).where(eq(players.eosId, EOS_IDEMPOTENT));
    expect(rows).toHaveLength(1);

    const history = await db
      .select()
      .from(playerNameHistory)
      .where(eq(playerNameHistory.playerId, rows[0]!.id));
    expect(history).toHaveLength(1);

    const createdAudits = await auditsFor(rows[0]!.id, 'player.created');
    expect(createdAudits).toHaveLength(1);

    const after = await playerByEos(EOS_IDEMPOTENT);
    expect(after?.lastSeenAt?.getTime()).toBeGreaterThanOrEqual(firstSeen?.getTime() ?? 0);
  });

  it('collapses concurrent connects of the same eos_id to a single row', async () => {
    const mk = () =>
      connectEvent({ eos_id: EOS_CONCURRENT, steam_id64: '76561199220000002', name: 'Concur' });
    await Promise.all([
      handlePlayerConnected(db, mk()),
      handlePlayerConnected(db, mk()),
      handlePlayerConnected(db, mk()),
    ]);

    const rows = await db.select().from(players).where(eq(players.eosId, EOS_CONCURRENT));
    expect(rows).toHaveLength(1);
    const history = await db
      .select()
      .from(playerNameHistory)
      .where(eq(playerNameHistory.playerId, rows[0]!.id));
    expect(history).toHaveLength(1);
  });

  it('updates canonical name and appends a name-history row on rename', async () => {
    await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_RENAME,
        steam_id64: '76561199220000003',
        name: 'OldNick',
      }),
    );
    await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_RENAME,
        steam_id64: '76561199220000003',
        name: 'NewNick',
      }),
    );

    const player = await playerByEos(EOS_RENAME);
    expect(player?.canonicalName).toBe('NewNick');

    const history = await db
      .select()
      .from(playerNameHistory)
      .where(eq(playerNameHistory.playerId, player?.id ?? ''));
    expect(history.map((h) => h.name).sort()).toEqual(['NewNick', 'OldNick']);
  });

  it('back-fills steam_id64 and persists it with a steam_linked audit', async () => {
    const created = await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_BACKFILL,
        steam_id64: null as unknown as string,
        name: 'EpicOnly',
      }),
    );
    expect(created).toMatchObject({ outcome: 'created' });
    expect((await playerByEos(EOS_BACKFILL))?.steamId64).toBeNull();

    const linked = await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_BACKFILL,
        steam_id64: STEAM_BACKFILL,
        name: 'EpicOnly',
      }),
    );
    expect(linked).toMatchObject({ outcome: 'updated', steamLinked: true, conflict: false });

    const player = await playerByEos(EOS_BACKFILL);
    expect(player?.steamId64).toBe(BigInt(STEAM_BACKFILL));
    expect(player?.steamEosConflict).toBe(false);
    expect(await auditsFor(player?.id ?? '', 'player.steam_linked')).toHaveLength(1);
  });

  it('rolls back the steam link when the audit insert fails (single transaction)', async () => {
    await handlePlayerConnected(
      db,
      connectEvent({ eos_id: EOS_ATOMIC, steam_id64: null as unknown as string, name: 'Atomic' }),
    );
    const before = await playerByEos(EOS_ATOMIC);

    const failingAuditDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'transaction') return Reflect.get(target, prop, receiver);
        return (run: (tx: typeof db) => Promise<unknown>) =>
          target.transaction((tx) =>
            run(
              new Proxy(tx, {
                get(txTarget, txProp, txReceiver) {
                  if (txProp !== 'insert') return Reflect.get(txTarget, txProp, txReceiver);
                  return (table: unknown) => {
                    if (table === auditLog) throw new Error('audit insert failed');
                    return txTarget.insert(table as typeof playerNameHistory);
                  };
                },
              }) as unknown as typeof db,
            ),
          );
      },
    });

    await expect(
      handlePlayerConnected(
        failingAuditDb,
        connectEvent({ eos_id: EOS_ATOMIC, steam_id64: STEAM_ATOMIC, name: 'Atomic' }),
      ),
    ).rejects.toThrow('audit insert failed');

    const after = await playerByEos(EOS_ATOMIC);
    expect(after?.steamId64).toBeNull();
    expect(after?.lastSeenAt).toEqual(before?.lastSeenAt);
  });

  it('flags and persists a steam<->eos conflict, storing the latest steam', async () => {
    await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_CONFLICT,
        steam_id64: STEAM_CONFLICT_1,
        name: 'Conflicter',
      }),
    );
    const result = await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_CONFLICT,
        steam_id64: STEAM_CONFLICT_2,
        name: 'Conflicter',
      }),
    );
    expect(result).toMatchObject({ outcome: 'updated', conflict: true });

    const player = await playerByEos(EOS_CONFLICT);
    expect(player?.steamEosConflict).toBe(true);
    expect(player?.steamId64).toBe(BigInt(STEAM_CONFLICT_2));
    expect(await auditsFor(player?.id ?? '', 'player.eos_steam_conflict')).toHaveLength(1);
  });

  // Regression for #63 finding 932: lookupIdentity's `or(eq(eosId), eq(steamId64))`
  // with no ORDER BY had undefined precedence between two *distinct* existing
  // rows — one carrying only the eos_id, another only this steam_id64 — and
  // applyToExisting would then try to (back)fill that steam_id64 onto
  // whichever row it got, which throws on the unique index whenever the
  // value already belongs to the *other* row. It must resolve the eos-owned
  // row deterministically and treat the cross-row clash as a conflict to
  // audit, never a crash.
  it('flags a cross-row steam_id64 clash as a conflict instead of crashing (deterministic eos precedence)', async () => {
    // Steam-only row inserted first so an unordered heap scan would be most
    // likely to surface it before the eos-only row inserted second.
    await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: null,
        steam_id64: STEAM_PRECEDENCE,
        name: 'SteamOnlyPlayer',
      }),
    );
    await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_CONFLICT,
        steam_id64: null as unknown as string,
        name: 'EpicOnlyPlayer',
      }),
    );

    const result = await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_CONFLICT,
        steam_id64: STEAM_PRECEDENCE,
        name: 'EpicOnlyPlayer',
      }),
    );

    expect(result.outcome).toBe('updated');
    if (result.outcome !== 'updated') throw new Error('unreachable');
    expect(result.conflict).toBe(true);

    // The eos-matched row is the one that gets updated (never the
    // steam-only row picked at random), and it never acquires a steam_id64
    // that a different row already owns.
    const eosRow = await playerByEos(EOS_CONFLICT);
    expect(eosRow?.steamId64).toBeNull();
    expect(eosRow?.steamEosConflict).toBe(true);
    expect(await auditsFor(eosRow?.id ?? '', 'player.eos_steam_conflict')).toHaveLength(1);
  });

  it('records an IP observation and updates last_known_ip when the connect carries an ip', async () => {
    await handlePlayerConnected(
      db,
      connectEvent({
        eos_id: EOS_IP,
        steam_id64: STEAM_IP,
        name: 'WithIp',
        ip: '198.51.100.23',
      }),
    );

    const player = await playerByEos(EOS_IP);
    expect(player?.lastKnownIp).toBe('198.51.100.23');
    const ipRows = await db
      .select()
      .from(playerIpHistory)
      .where(eq(playerIpHistory.playerId, player?.id ?? ''));
    expect(ipRows).toHaveLength(1);
    expect(ipRows[0]?.ip).toBe('198.51.100.23');
  });

  describe('replayed connect lines', () => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

    async function seedTwoConnects() {
      const older = connectEvent(
        {
          eos_id: EOS_REPLAY,
          steam_id64: '76561199220000081',
          name: 'OldNick',
          ip: '198.51.100.81',
        },
        minutesAgo(30),
      );
      const newer = connectEvent(
        {
          eos_id: EOS_REPLAY,
          steam_id64: '76561199220000081',
          name: 'NewNick',
          ip: '198.51.100.82',
        },
        minutesAgo(10),
      );
      await handlePlayerConnected(db, older);
      await handlePlayerConnected(db, newer);
      return { older, newer };
    }

    it('applies the first processing of each connect in order: name, last_seen_at and IPs', async () => {
      await seedTwoConnects();

      const player = await playerByEos(EOS_REPLAY);
      expect(player?.canonicalName).toBe('NewNick');
      expect(player?.lastSeenAt.getTime()).toBeGreaterThan(minutesAgo(11).getTime());
      expect(player?.lastSeenAt.getTime()).toBeLessThan(minutesAgo(9).getTime());
      expect(player?.lastKnownIp).toBe('198.51.100.82');
    });

    it('does not roll the name, last_seen_at or last_known_ip back when an older line is replayed', async () => {
      const { older } = await seedTwoConnects();
      const before = await playerByEos(EOS_REPLAY);

      const replay = await handlePlayerConnected(db, older);

      expect(replay).toMatchObject({ outcome: 'updated', nameChanged: false });
      const after = await playerByEos(EOS_REPLAY);
      expect(after?.canonicalName).toBe('NewNick');
      expect(after?.lastSeenAt).toEqual(before?.lastSeenAt);
      expect(after?.lastKnownIp).toBe('198.51.100.82');
      expect(after?.updatedAt).toEqual(before?.updatedAt);
    });

    it('records the IP and the name history once, however often a line is replayed', async () => {
      const { older, newer } = await seedTwoConnects();

      await handlePlayerConnected(db, older);
      await handlePlayerConnected(db, newer);
      await handlePlayerConnected(db, older);

      const player = await playerByEos(EOS_REPLAY);
      const ips = await db
        .select()
        .from(playerIpHistory)
        .where(eq(playerIpHistory.playerId, player?.id ?? ''));
      expect(ips.map((row) => [row.ip, row.observationCount]).sort()).toEqual([
        ['198.51.100.81', 1],
        ['198.51.100.82', 1],
      ]);
      const names = await db
        .select()
        .from(playerNameHistory)
        .where(eq(playerNameHistory.playerId, player?.id ?? ''));
      expect(names.map((row) => [row.name, row.observationCount]).sort()).toEqual([
        ['NewNick', 1],
        ['OldNick', 1],
      ]);
    });

    it('still back-fills a missing steam_id64 from a replayed line, without conflict or rollback', async () => {
      await handlePlayerConnected(
        db,
        connectEvent({ eos_id: EOS_REPLAY, steam_id64: null as unknown as string, name: 'Epic' }),
      );
      const replayed = connectEvent(
        { eos_id: EOS_REPLAY, steam_id64: '76561199220000083', name: 'Stale' },
        minutesAgo(60),
      );

      const result = await handlePlayerConnected(db, replayed);

      expect(result).toMatchObject({ outcome: 'updated', steamLinked: true, nameChanged: false });
      const player = await playerByEos(EOS_REPLAY);
      expect(player?.steamId64).toBe(BigInt('76561199220000083'));
      expect(player?.canonicalName).toBe('Epic');
    });

    it('does not flag a conflict or overwrite the stored steam id from a replayed older line', async () => {
      await handlePlayerConnected(
        db,
        connectEvent({
          eos_id: EOS_REPLAY_CONFLICT,
          steam_id64: '76561199220000091',
          name: 'Stable',
        }),
      );
      const replayed = connectEvent(
        { eos_id: EOS_REPLAY_CONFLICT, steam_id64: '76561199220000092', name: 'Stable' },
        minutesAgo(60),
      );

      const result = await handlePlayerConnected(db, replayed);

      expect(result).toMatchObject({ outcome: 'updated', conflict: false });
      const player = await playerByEos(EOS_REPLAY_CONFLICT);
      expect(player?.steamId64).toBe(BigInt('76561199220000091'));
      expect(player?.steamEosConflict).toBe(false);
      expect(await auditsFor(player?.id ?? '', 'player.eos_steam_conflict')).toHaveLength(0);
    });
  });
});

describeIfDb('handlePlayerConnected: Admins.cfg sync when an EOS id is linked (#257)', () => {
  const EOS_ROLE_HOLDER = 'aa00000000000000000000000000e101';
  const EOS_CLAN_MEMBER = 'aa00000000000000000000000000e102';
  const EOS_PLAIN = 'aa00000000000000000000000000e103';
  const EOS_LAPSED_CLAN = 'aa00000000000000000000000000e104';
  const EOS_PLAIN_CLAN = 'aa00000000000000000000000000e105';
  const STEAM_BASE = 76561199220000100n;

  const createdPlayerIds: string[] = [];
  const createdRoleIds: string[] = [];
  const createdClanIds: string[] = [];
  let serverId: string;
  let leaderCount = 0n;

  async function outboxRowsFor(playerId: string) {
    return db
      .select({ serverId: adminsCfgSyncOutbox.serverId, payload: adminsCfgSyncOutbox.payload })
      .from(adminsCfgSyncOutbox)
      .where(sql`${adminsCfgSyncOutbox.payload}->>'request_id' = ${`player-eos-link:${playerId}`}`);
  }

  async function containerServerIds(): Promise<string[]> {
    const rows = await db
      .select({ id: servers.id })
      .from(servers)
      .where(and(sql`${servers.deletedAt} IS NULL`, eq(servers.runtime, 'container')));
    return rows.map((row) => row.id);
  }

  /** A player the way a Steam login creates it: a SteamID64 and no EOS id. */
  async function seedSteamOnlyPlayer(steamOffset: bigint, roleId?: string): Promise<string> {
    const id = uuidv7();
    await db.insert(players).values({
      id,
      steamId64: STEAM_BASE + steamOffset,
      canonicalName: `Steam Only ${steamOffset}`,
      canonicalNameNormalized: `steam only ${steamOffset}`,
      roleId,
    });
    createdPlayerIds.push(id);
    return id;
  }

  /** A role with one Squad permission by default; `[]` makes one that emits no Admins.cfg line. */
  async function seedRole(squadPermissions: string[] = ['kick']): Promise<string> {
    const id = uuidv7();
    await db.insert(roles).values({ id, name: `eos-link-${id}` });
    if (squadPermissions.length > 0) {
      await db
        .insert(roleSquadPermissions)
        .values(squadPermissions.map((squadPermissionKey) => ({ roleId: id, squadPermissionKey })));
    }
    createdRoleIds.push(id);
    return id;
  }

  async function seedClanMember(
    playerId: string,
    opts: { hasPriority: boolean; priorityExpiresAt?: Date },
  ): Promise<void> {
    const clanId = uuidv7();
    await db.insert(clans).values({
      id: clanId,
      name: `eos-${clanId.slice(-12)}`,
      priorityExpiresAt: opts.priorityExpiresAt,
    });
    createdClanIds.push(clanId);
    // A clan must have exactly one leader before it can hold any other member.
    leaderCount += 1n;
    const leaderId = await seedSteamOnlyPlayer(900n + leaderCount);
    await db.insert(clanMembers).values([
      { clanId, playerId: leaderId, memberRole: 'leader' },
      { clanId, playerId, memberRole: 'member', hasPriority: opts.hasPriority },
    ]);
  }

  function connectWithEos(eosId: string, steamOffset: bigint, name = 'Steam Only') {
    return handlePlayerConnected(
      db,
      connectEvent({ eos_id: eosId, steam_id64: String(STEAM_BASE + steamOffset), name }),
    );
  }

  beforeEach(async () => {
    serverId = uuidv7();
    await db.insert(servers).values({
      id: serverId,
      displayName: `eos-link-${serverId}`,
      slug: `eos-link-${serverId}`,
    });
  });

  afterEach(async () => {
    // Cascades drop the outbox rows of the test server; the other servers' rows
    // are matched by this suite's request ids.
    await db.delete(adminsCfgSyncOutbox).where(
      inArray(
        sql`${adminsCfgSyncOutbox.payload}->>'request_id'`,
        createdPlayerIds.map((id) => `player-eos-link:${id}`),
      ),
    );
    await db.delete(clans).where(inArray(clans.id, createdClanIds));
    await db.delete(players).where(inArray(players.id, createdPlayerIds));
    await db.delete(roles).where(inArray(roles.id, createdRoleIds));
    await db.delete(servers).where(eq(servers.id, serverId));
    createdPlayerIds.length = 0;
    createdRoleIds.length = 0;
    createdClanIds.length = 0;
    await db
      .delete(players)
      .where(
        inArray(players.eosId, [
          EOS_ROLE_HOLDER,
          EOS_CLAN_MEMBER,
          EOS_PLAIN,
          EOS_LAPSED_CLAN,
          EOS_PLAIN_CLAN,
        ]),
      );
  });

  it('queues one sync per container server when a role holder gets its EOS id', async () => {
    const playerId = await seedSteamOnlyPlayer(1n, await seedRole());

    const outcome = await connectWithEos(EOS_ROLE_HOLDER, 1n);

    expect(outcome).toMatchObject({ outcome: 'updated', playerId });
    const rows = await outboxRowsFor(playerId);
    expect(rows.map((row) => row.serverId).sort()).toEqual((await containerServerIds()).sort());
    expect(rows.map((row) => row.serverId)).toContain(serverId);
    expect(rows[0]?.payload).toMatchObject({
      reason: 'player.eos_linked',
      actor_player_id: null,
      request_id: `player-eos-link:${playerId}`,
    });
  });

  it('queues a sync when a clan-priority member gets its EOS id', async () => {
    const playerId = await seedSteamOnlyPlayer(2n);
    await seedClanMember(playerId, { hasPriority: true });

    await connectWithEos(EOS_CLAN_MEMBER, 2n);

    expect((await outboxRowsFor(playerId)).map((row) => row.serverId)).toContain(serverId);
  });

  it('queues no sync for a role holder whose role has no Squad permission', async () => {
    const playerId = await seedSteamOnlyPlayer(7n, await seedRole([]));

    await connectWithEos(EOS_PLAIN, 7n);

    expect(await outboxRowsFor(playerId)).toEqual([]);
  });

  it('queues no sync for a player without a role or clan priority', async () => {
    const playerId = await seedSteamOnlyPlayer(3n);

    await connectWithEos(EOS_PLAIN, 3n);

    expect(await outboxRowsFor(playerId)).toEqual([]);
  });

  it('queues no sync for a clan member without priority or with lapsed priority', async () => {
    const withoutPriority = await seedSteamOnlyPlayer(4n);
    await seedClanMember(withoutPriority, { hasPriority: false });
    const lapsed = await seedSteamOnlyPlayer(5n);
    await seedClanMember(lapsed, {
      hasPriority: true,
      priorityExpiresAt: new Date(Date.now() - 60_000),
    });

    await connectWithEos(EOS_PLAIN_CLAN, 4n);
    await connectWithEos(EOS_LAPSED_CLAN, 5n);

    expect(await outboxRowsFor(withoutPriority)).toEqual([]);
    expect(await outboxRowsFor(lapsed)).toEqual([]);
  });

  it('rolls the EOS link back when the sync cannot be queued, and the next connect retries both', async () => {
    const playerId = await seedSteamOnlyPlayer(8n, await seedRole());
    const requestId = `player-eos-link:${playerId}`;
    // Scoped to this player's request id, so concurrent suites sharing the table are unaffected.
    await db.execute(sql`
      CREATE FUNCTION reject_eos_link_outbox_insert() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'outbox unavailable'; END $$`);
    await db.execute(
      sql.raw(`
        CREATE TRIGGER reject_eos_link_outbox_insert BEFORE INSERT ON admins_cfg_sync_outbox
        FOR EACH ROW WHEN (NEW.payload->>'request_id' = '${requestId}')
        EXECUTE FUNCTION reject_eos_link_outbox_insert()`),
    );
    try {
      await expect(connectWithEos(EOS_ROLE_HOLDER, 8n)).rejects.toThrow();
    } finally {
      await db.execute(sql`DROP TRIGGER reject_eos_link_outbox_insert ON admins_cfg_sync_outbox`);
      await db.execute(sql`DROP FUNCTION reject_eos_link_outbox_insert()`);
    }

    const [afterFailure] = await db
      .select({ eosId: players.eosId })
      .from(players)
      .where(eq(players.id, playerId));
    expect(afterFailure?.eosId).toBeNull();
    expect(await outboxRowsFor(playerId)).toEqual([]);

    await connectWithEos(EOS_ROLE_HOLDER, 8n);

    const [afterRetry] = await db
      .select({ eosId: players.eosId })
      .from(players)
      .where(eq(players.id, playerId));
    expect(afterRetry?.eosId).toBe(EOS_ROLE_HOLDER);
    expect((await outboxRowsFor(playerId)).map((row) => row.serverId)).toContain(serverId);
  });

  it('queues the sync only for the connect that links the EOS id', async () => {
    const playerId = await seedSteamOnlyPlayer(6n, await seedRole());
    await connectWithEos(EOS_ROLE_HOLDER, 6n);
    const afterLink = (await outboxRowsFor(playerId)).length;

    await connectWithEos(EOS_ROLE_HOLDER, 6n);

    expect(afterLink).toBeGreaterThan(0);
    expect(await outboxRowsFor(playerId)).toHaveLength(afterLink);
  });
});
