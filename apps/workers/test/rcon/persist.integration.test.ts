import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseClient } from '@squad/db';
import * as schema from '@squad/db/schema';
import {
  adminsCfgSyncOutbox,
  auditLog,
  clanMembers,
  clans,
  playerNameHistory,
  players,
  roleSquadPermissions,
  roles,
  servers,
} from '@squad/db/schema';
import { and, sql as dsql, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import type { RconPlayer } from '../../src/rcon/parse-list-players.js';
import { PLAYER_LAST_SEEN_REFRESH_MS, upsertPlayers } from '../../src/rcon/persist.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_FOLDER = path.resolve(__dirname, '../../../../packages/db/drizzle');

const HOST_DB_URL = process.env.DATABASE_URL;

function baseDbUrl(url: string): string {
  return url.replace(/\?.*$/, '');
}

async function runMigrations(url: string): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    await sql.unsafe('SET client_min_messages = WARNING');
    // Several trigger functions pin `search_path = pg_catalog, public`, so
    // validating their bodies here would resolve `%ROWTYPE` against the shared
    // public schema instead of this test schema — and fail once a later
    // migration has dropped that table there. The bodies are validated by the
    // real migration run; this replay only needs the objects to exist.
    await sql.unsafe('SET check_function_bodies = off');
    const files = readdirSync(MIGRATIONS_FOLDER)
      .filter((file) => file.endsWith('.sql'))
      .sort();
    for (const file of files) {
      // Strip both spellings of the schema qualifier: a quoted `"public".` left in
      // place would point a foreign key at the shared public schema.
      const contents = readFileSync(path.join(MIGRATIONS_FOLDER, file), 'utf-8').replace(
        /(?:"public"|\bpublic)\./gi,
        '',
      );
      const statements = contents
        .split(/-->\s*statement-breakpoint\s*/i)
        .map((statement) => statement.trim())
        .filter(Boolean);
      for (const statement of statements) {
        await sql.unsafe(statement);
      }
    }
  } finally {
    await sql.end();
  }
}

function makePlayer(overrides: Partial<RconPlayer>): RconPlayer {
  return {
    rcon_id: 1,
    eos_id: 'eos-persist-integration-00000000',
    steam_id64: '76561199000000001',
    name: 'BaseName',
    team_id: 1,
    squad_id: 1,
    is_leader: false,
    role: 'USA_Rifleman_01',
    ...overrides,
  };
}

async function historyFor(db: DatabaseClient, playerId: string) {
  return db.select().from(playerNameHistory).where(eq(playerNameHistory.playerId, playerId));
}

async function playerIdByEos(db: DatabaseClient, eosId: string): Promise<string> {
  const [row] = await db.select({ id: players.id }).from(players).where(eq(players.eosId, eosId));
  if (!row) throw new Error(`no player for eos_id=${eosId}`);
  return row.id;
}

describeIfDb('upsertPlayers integration', () => {
  const schemaName = `test_rcon_${randomBytes(6).toString('hex')}`;
  const base = baseDbUrl(HOST_DB_URL ?? '');
  const schemaUrl = `${base}?search_path=${schemaName}%2Cpublic`;
  let admin: postgres.Sql;
  let sql: postgres.Sql;
  let db: DatabaseClient;
  /** Every statement the test connection sent, including BEGIN/COMMIT; see `statementsDuring`. */
  const statements: string[] = [];

  /** Runs `work` and returns the SQL statements it sent. */
  async function statementsDuring(work: () => Promise<unknown>): Promise<string[]> {
    statements.length = 0;
    await work();
    return [...statements];
  }

  beforeAll(async () => {
    admin = postgres(base, { max: 1, onnotice: () => undefined });
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`);
    await runMigrations(schemaUrl);
    sql = postgres(schemaUrl, {
      max: 2,
      onnotice: () => undefined,
      debug: (_connection, query) => statements.push(query),
    });
    db = drizzle(sql, { schema }) as unknown as DatabaseClient;
  }, 60_000);

  afterAll(async () => {
    await sql?.end().catch(() => undefined);
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => undefined);
    await admin?.end().catch(() => undefined);
  }, 30_000);

  it('collapses 50 same-name logins in a day into a single history row', async () => {
    const eosId = 'eos-dedup-000000000000000000000001';
    for (let login = 0; login < 50; login += 1) {
      await upsertPlayers(db, [
        makePlayer({ eos_id: eosId, steam_id64: '76561199000000011', name: 'SteadyGamer' }),
      ]);
    }
    const playerId = await playerIdByEos(db, eosId);
    const rows = await historyFor(db, playerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.nameNormalized).toBe('steadygamer');
    // Polling the same name is not a new observation of it.
    expect(rows[0]?.observationCount).toBe(1);
  });

  it('counts an observation each time a nickname comes into use, including a return to an old one', async () => {
    const eosId = 'eos-return-0000000000000000000007';
    const steam = '76561199000000017';
    for (const name of ['Alias One', 'Alias Two', 'Alias One', 'Alias One']) {
      await upsertPlayers(db, [makePlayer({ eos_id: eosId, steam_id64: steam, name })]);
    }
    const rows = await historyFor(db, await playerIdByEos(db, eosId));
    const counts = Object.fromEntries(
      rows.map((row) => [row.nameNormalized, row.observationCount]),
    );
    expect(counts).toEqual({ 'alias one': 2, 'alias two': 1 });
  });

  it('records a new history row when the nickname changes', async () => {
    const eosId = 'eos-change-00000000000000000000002';
    await upsertPlayers(db, [
      makePlayer({ eos_id: eosId, steam_id64: '76561199000000012', name: 'FirstAlias' }),
    ]);
    await upsertPlayers(db, [
      makePlayer({ eos_id: eosId, steam_id64: '76561199000000012', name: 'SecondAlias' }),
    ]);
    const playerId = await playerIdByEos(db, eosId);
    const rows = await historyFor(db, playerId);
    const normalizedNames = rows.map((row) => row.nameNormalized).sort();
    expect(normalizedNames).toEqual(['firstalias', 'secondalias']);
  });

  it('stores clan-tag-stripped normalized names on both player and history', async () => {
    const eosId = 'eos-clantag-0000000000000000000003';
    await upsertPlayers(db, [
      makePlayer({ eos_id: eosId, steam_id64: '76561199000000013', name: '[MDC] Bob' }),
    ]);
    const playerId = await playerIdByEos(db, eosId);
    const [player] = await db
      .select({ normalized: players.canonicalNameNormalized })
      .from(players)
      .where(eq(players.id, playerId));
    expect(player?.normalized).toBe('bob');
    const [history] = await historyFor(db, playerId);
    expect(history?.nameNormalized).toBe('bob');
    expect(history?.name).toBe('[MDC] Bob');
  });

  it('dedupes a clan-tag change that leaves the base nickname unchanged', async () => {
    const eosId = 'eos-tagswap-0000000000000000000004';
    await upsertPlayers(db, [
      makePlayer({ eos_id: eosId, steam_id64: '76561199000000014', name: '[MDC] Rex' }),
    ]);
    await upsertPlayers(db, [
      makePlayer({ eos_id: eosId, steam_id64: '76561199000000014', name: '[TSF] Rex' }),
    ]);
    const playerId = await playerIdByEos(db, eosId);
    const rows = await historyFor(db, playerId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.nameNormalized).toBe('rex');
    const [player] = await db
      .select({ canonicalName: players.canonicalName })
      .from(players)
      .where(and(eq(players.id, playerId)));
    expect(player?.canonicalName).toBe('[TSF] Rex');
  });

  it('survives a split identity without aborting the poll or writing a false steam link (regression #967)', async () => {
    const eosId = 'eos-split-00000000000000000000005';
    const steamId = '76561199000000015';
    const eosRowId = '01900000-0000-7000-8000-000000000967';
    const steamRowId = '01900000-0000-7000-8000-000000000968';
    await db.insert(players).values([
      {
        id: eosRowId,
        eosId,
        steamId64: null,
        canonicalName: 'EpicSide',
        canonicalNameNormalized: 'epicside',
      },
      {
        id: steamRowId,
        eosId: null,
        steamId64: BigInt(steamId),
        canonicalName: 'SteamSide',
        canonicalNameNormalized: 'steamside',
      },
    ]);
    const bystanderEos = 'eos-split-bystander-0000000000006';

    for (let poll = 0; poll < 2; poll += 1) {
      await upsertPlayers(db, [
        makePlayer({ eos_id: eosId, steam_id64: steamId, name: 'SplitPlayer' }),
        makePlayer({ eos_id: bystanderEos, steam_id64: '76561199000000016', name: 'Bystander' }),
      ]);
    }

    await expect(playerIdByEos(db, bystanderEos)).resolves.toBeTruthy();
    const [eosRow] = await db.select().from(players).where(eq(players.id, eosRowId));
    expect(eosRow?.steamId64).toBeNull();
    expect(eosRow?.steamEosConflict).toBe(true);
    expect(eosRow?.canonicalName).toBe('SplitPlayer');
    const [steamRow] = await db.select().from(players).where(eq(players.id, steamRowId));
    expect(steamRow?.eosId).toBeNull();

    const audits = await db
      .select({ action: auditLog.actionType })
      .from(auditLog)
      .where(eq(auditLog.targetId, eosRowId));
    expect(audits.map((row) => row.action)).toEqual(['player.eos_steam_conflict']);
  });

  describe('Admins.cfg sync when an EOS id is linked (#257)', () => {
    const STEAM_BASE = 76561199000000100n;
    let containerServerId: string;
    let externalServerId: string;
    let seeded = 0n;

    beforeAll(async () => {
      containerServerId = uuidv7();
      externalServerId = uuidv7();
      await db.insert(servers).values([
        { id: containerServerId, displayName: 'eos-link', slug: `eos-link-${containerServerId}` },
        {
          id: externalServerId,
          displayName: 'eos-link-external',
          slug: `eos-link-ext-${externalServerId}`,
          runtime: 'external',
        },
      ]);
    });

    /** A player the way a Steam login creates it: a SteamID64 and no EOS id. */
    async function seedSteamOnlyPlayer(opts: {
      role?: boolean;
      roleWithoutPermissions?: boolean;
      priority?: 'live' | 'lapsed' | 'off';
    }) {
      seeded += 1n;
      const playerId = uuidv7();
      let roleId: string | undefined;
      if (opts.role) {
        roleId = uuidv7();
        await db.insert(roles).values({ id: roleId, name: `eos-link-${roleId}` });
        if (!opts.roleWithoutPermissions) {
          await db.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: 'kick' });
        }
      }
      await db.insert(players).values({
        id: playerId,
        steamId64: STEAM_BASE + seeded,
        canonicalName: `Steam Only ${seeded}`,
        canonicalNameNormalized: `steam only ${seeded}`,
        roleId,
      });
      if (opts.priority) {
        const clanId = uuidv7();
        const leaderId = uuidv7();
        await db.insert(clans).values({
          id: clanId,
          name: `eos-${clanId.slice(-12)}`,
          priorityExpiresAt: opts.priority === 'lapsed' ? new Date(Date.now() - 60_000) : null,
        });
        await db.insert(players).values({
          id: leaderId,
          steamId64: STEAM_BASE + 500n + seeded,
          canonicalName: `Leader ${seeded}`,
          canonicalNameNormalized: `leader ${seeded}`,
        });
        await db.insert(clanMembers).values([
          { clanId, playerId: leaderId, memberRole: 'leader' },
          { clanId, playerId, memberRole: 'member', hasPriority: opts.priority !== 'off' },
        ]);
      }
      return { playerId, steamId64: String(STEAM_BASE + seeded) };
    }

    async function outboxRowsFor(playerId: string) {
      return db
        .select({ serverId: adminsCfgSyncOutbox.serverId, payload: adminsCfgSyncOutbox.payload })
        .from(adminsCfgSyncOutbox)
        .where(
          dsql`${adminsCfgSyncOutbox.payload}->>'request_id' = ${`player-eos-link:${playerId}`}`,
        );
    }

    it('queues one sync per container server when a role holder gets its EOS id', async () => {
      const { playerId, steamId64 } = await seedSteamOnlyPlayer({ role: true });

      await upsertPlayers(db, [
        makePlayer({ eos_id: 'eos-link-role-000000000000000001', steam_id64: steamId64 }),
      ]);

      const rows = await outboxRowsFor(playerId);
      expect(rows.map((row) => row.serverId)).toEqual([containerServerId]);
      expect(rows[0]?.payload).toMatchObject({
        reason: 'player.eos_linked',
        actor_player_id: null,
        request_id: `player-eos-link:${playerId}`,
      });
    });

    it('queues a sync when a clan-priority member gets its EOS id', async () => {
      const { playerId, steamId64 } = await seedSteamOnlyPlayer({ priority: 'live' });

      await upsertPlayers(db, [
        makePlayer({ eos_id: 'eos-link-clan-000000000000000002', steam_id64: steamId64 }),
      ]);

      expect((await outboxRowsFor(playerId)).map((row) => row.serverId)).toEqual([
        containerServerId,
      ]);
    });

    it.each([
      ['has no role and no clan', {}],
      ['has a role without any Squad permission', { role: true, roleWithoutPermissions: true }],
      ['is in a clan without priority', { priority: 'off' as const }],
      ['has a lapsed clan priority', { priority: 'lapsed' as const }],
    ])('queues no sync for a player who %s', async (_label, opts) => {
      const { playerId, steamId64 } = await seedSteamOnlyPlayer(opts);

      await upsertPlayers(db, [
        makePlayer({ eos_id: `eos-link-none-${playerId.slice(-18)}`, steam_id64: steamId64 }),
      ]);

      expect(await outboxRowsFor(playerId)).toEqual([]);
    });

    it('queues the sync only for the poll that links the EOS id', async () => {
      const { playerId, steamId64 } = await seedSteamOnlyPlayer({ role: true });
      const poll = [
        makePlayer({ eos_id: 'eos-link-once-0000000000000003', steam_id64: steamId64 }),
      ];
      await upsertPlayers(db, poll);
      const afterLink = (await outboxRowsFor(playerId)).length;

      await upsertPlayers(db, poll);

      expect(afterLink).toBe(1);
      expect(await outboxRowsFor(playerId)).toHaveLength(1);
    });

    it('rolls the EOS link back when the sync cannot be queued, so the next poll retries both', async () => {
      const { playerId, steamId64 } = await seedSteamOnlyPlayer({ role: true });
      await sql.unsafe(`
          CREATE FUNCTION "${schemaName}".reject_outbox_insert() RETURNS trigger
          LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'outbox unavailable'; END $$;
          CREATE TRIGGER reject_outbox_insert BEFORE INSERT ON "${schemaName}".admins_cfg_sync_outbox
          FOR EACH ROW EXECUTE FUNCTION "${schemaName}".reject_outbox_insert();
        `);
      const failed: string[] = [];
      try {
        await upsertPlayers(
          db,
          [makePlayer({ eos_id: 'eos-link-fail-0000000000000004', steam_id64: steamId64 })],
          (p) => failed.push(p.eos_id),
        );
      } finally {
        await sql.unsafe(`
            DROP TRIGGER reject_outbox_insert ON "${schemaName}".admins_cfg_sync_outbox;
            DROP FUNCTION "${schemaName}".reject_outbox_insert();
          `);
      }

      expect(failed).toEqual(['eos-link-fail-0000000000000004']);
      const [row] = await db
        .select({ eosId: players.eosId })
        .from(players)
        .where(eq(players.id, playerId));
      expect(row?.eosId).toBeNull();
    });
  });

  describe('write volume of an 80-player roster', () => {
    const roster = Array.from({ length: 80 }, (_, index) =>
      makePlayer({
        rcon_id: index,
        eos_id: `eos-volume-${String(index).padStart(20, '0')}`,
        steam_id64: String(76561199100000000n + BigInt(index)),
        name: `Volume ${index}`,
      }),
    );
    const rosterEos = roster.map((p) => p.eos_id);

    async function ageLastSeen(milliseconds: number): Promise<void> {
      await db
        .update(players)
        .set({ lastSeenAt: dsql`now() - ${`${milliseconds} milliseconds`}::interval` })
        .where(inArray(players.eosId, rosterEos));
    }

    it('reads an unchanged roster with one statement, and rewrites nothing while last_seen_at is fresh', async () => {
      await upsertPlayers(db, roster);
      const before = await db
        .select({ eosId: players.eosId, lastSeenAt: players.lastSeenAt })
        .from(players)
        .where(inArray(players.eosId, rosterEos));

      const sent = await statementsDuring(() => upsertPlayers(db, roster));

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatch(/^select /i);
      const after = await db
        .select({ eosId: players.eosId, lastSeenAt: players.lastSeenAt })
        .from(players)
        .where(inArray(players.eosId, rosterEos));
      expect(after.map((r) => r.lastSeenAt.getTime()).sort()).toEqual(
        before.map((r) => r.lastSeenAt.getTime()).sort(),
      );
    });

    it('refreshes the whole roster once last_seen_at is stale in a fixed handful of statements', async () => {
      await upsertPlayers(db, roster);
      await ageLastSeen(PLAYER_LAST_SEEN_REFRESH_MS + 1000);
      const startedAt = Date.now();

      const sent = await statementsDuring(() => upsertPlayers(db, roster));

      // SELECT roster, BEGIN, UPDATE players ... FROM (VALUES), history upsert, COMMIT.
      expect(sent).toHaveLength(5);
      const rows = await db
        .select({ lastSeenAt: players.lastSeenAt })
        .from(players)
        .where(inArray(players.eosId, rosterEos));
      expect(rows).toHaveLength(80);
      for (const row of rows) {
        expect(row.lastSeenAt.getTime()).toBeGreaterThanOrEqual(startedAt - 1000);
      }
      const history = await db
        .select({
          lastSeenAt: playerNameHistory.lastSeenAt,
          count: playerNameHistory.observationCount,
        })
        .from(playerNameHistory)
        .innerJoin(players, eq(players.id, playerNameHistory.playerId))
        .where(inArray(players.eosId, rosterEos));
      expect(history).toHaveLength(80);
      for (const row of history) {
        expect(row.lastSeenAt.getTime()).toBeGreaterThanOrEqual(startedAt - 1000);
        expect(row.count).toBe(1);
      }
    });

    it('leaves a player who was seen within the refresh window stale-free while refreshing the others', async () => {
      await upsertPlayers(db, roster);
      await ageLastSeen(PLAYER_LAST_SEEN_REFRESH_MS + 1000);
      const freshEos = rosterEos[0] as string;
      const freshSeenAt = new Date(Date.now() - 60_000);
      await db.update(players).set({ lastSeenAt: freshSeenAt }).where(eq(players.eosId, freshEos));

      await upsertPlayers(db, roster);

      const [fresh] = await db
        .select({ lastSeenAt: players.lastSeenAt })
        .from(players)
        .where(eq(players.eosId, freshEos));
      expect(fresh?.lastSeenAt.getTime()).toBe(freshSeenAt.getTime());
      const [stale] = await db
        .select({ lastSeenAt: players.lastSeenAt })
        .from(players)
        .where(eq(players.eosId, rosterEos[1] as string));
      expect(Date.now() - (stale?.lastSeenAt.getTime() ?? 0)).toBeLessThan(
        PLAYER_LAST_SEEN_REFRESH_MS,
      );
    });

    it('writes a renamed player at once, even while last_seen_at is fresh, and counts the new name', async () => {
      await upsertPlayers(db, roster);
      const renamed = roster.map((p, index) =>
        index === 3 ? { ...p, name: 'Renamed Volume 3' } : p,
      );

      const sent = await statementsDuring(() => upsertPlayers(db, renamed));

      expect(sent).toHaveLength(5);
      const [row] = await db
        .select({ id: players.id, name: players.canonicalName })
        .from(players)
        .where(eq(players.eosId, rosterEos[3] as string));
      expect(row?.name).toBe('Renamed Volume 3');
      const history = await historyFor(db, row?.id as string);
      expect(history.map((h) => [h.nameNormalized, h.observationCount]).sort()).toEqual([
        ['renamed volume 3', 1],
        ['volume 3', 1],
      ]);
    });

    it('returns the player id of every resolved player, new and existing', async () => {
      const ids = await upsertPlayers(db, roster);
      const rows = await db
        .select({ id: players.id, eosId: players.eosId })
        .from(players)
        .where(inArray(players.eosId, rosterEos));
      expect(ids.size).toBe(80);
      for (const row of rows) expect(ids.get(row.eosId as string)).toBe(row.id);
    });
  });
});
