import { buildManagedSegmentBody } from '@squad/shared-config/admins-config';
import { getTableColumns, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ADMINS_CFG_SYNC_STREAM_MAX_LEN,
  enqueueAdminsCfgSyncForAllServers,
  enqueueAdminsCfgSyncForLinkedPlayer,
  getAdminsCfgSyncOutboxState,
  markAdminsCfgSyncApplied,
  markAdminsCfgSyncFailed,
  type OutboxRelayRedis,
  relayAdminsCfgSyncOutbox,
} from '../src/admins-cfg-outbox.js';
import { snapshotRolesAndAdmins } from '../src/admins-cfg-sync.js';
import * as schema from '../src/schema/index.js';
import {
  ADMINS_CFG_RELOAD_OUTCOMES,
  adminsCfgSyncOutbox,
  clanMembers,
  clans,
  players,
  roleSquadPermissions,
  roles,
  servers,
} from '../src/schema/index.js';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  MIGRATIONS_FOLDER,
} from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

let pgsql: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;
let serverId: string;

beforeAll(() => {
  if (!DATABASE_URL) return;
  pgsql = postgres(DATABASE_URL);
  db = drizzle(pgsql, { schema });
});

beforeEach(async () => {
  if (!DATABASE_URL) return;
  await db.delete(adminsCfgSyncOutbox);
  serverId = uuidv7();
  await db.insert(servers).values({
    id: serverId,
    displayName: `outbox-apply-${serverId}`,
    slug: `outbox-apply-${serverId}`,
  });
});

afterAll(async () => {
  if (pgsql) await pgsql.end({ timeout: 5 });
});

describe('admins_cfg_sync_outbox schema', () => {
  it('allowlists terminal and retryable reload outcomes including removed servers', () => {
    expect(ADMINS_CFG_RELOAD_OUTCOMES).toEqual([
      'confirmed',
      'file_ready_for_restart',
      'server_removed',
      'unavailable',
      'rejected',
      'timeout',
      'invalid_result',
    ]);
  });

  it('exposes delivery correlation and application-result fields', () => {
    expect(Object.keys(getTableColumns(adminsCfgSyncOutbox)).sort()).toEqual([
      'appliedAt',
      'correlationId',
      'createdAt',
      'id',
      'lastError',
      'payload',
      'relayedAt',
      'reloadOutcome',
      'serverId',
      'streamId',
    ]);
  });
});

describeIfDb('migration 0109 admins_cfg_sync_outbox delivery contract', () => {
  it('adds nullable delivery correlation and application-result columns', async () => {
    const rows = (await db.execute(sql`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'admins_cfg_sync_outbox'
        AND column_name IN ('correlation_id', 'applied_at', 'last_error', 'reload_outcome')
      ORDER BY column_name
    `)) as unknown as Array<{
      column_name: string;
      data_type: string;
      is_nullable: string;
    }>;

    expect(rows).toEqual([
      { column_name: 'applied_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
      { column_name: 'correlation_id', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'last_error', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'reload_outcome', data_type: 'text', is_nullable: 'YES' },
    ]);
  });

  it('indexes only correlated rows', async () => {
    const rows = (await db.execute(sql`
      SELECT indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'admins_cfg_sync_outbox'
        AND indexname = 'admins_cfg_sync_outbox_correlation_idx'
    `)) as unknown as Array<{ indexdef: string }>;

    expect(rows).toHaveLength(1);
    expect(rows[0]?.indexdef).toContain('(correlation_id)');
    expect(rows[0]?.indexdef).toContain('WHERE (correlation_id IS NOT NULL)');
  });

  it('upgrades a database whose recorded migration chain ends at the original 0108', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_outbox_upgrade', {
      throughMigration: '0108_vip_delivery_status',
    });
    const upgradeSql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await migrate(drizzle(upgradeSql), { migrationsFolder: MIGRATIONS_FOLDER });

      const [result] = await upgradeSql<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'admins_cfg_sync_outbox'
          AND column_name IN ('correlation_id', 'applied_at', 'last_error', 'reload_outcome')`;
      expect(result?.count).toBe(4);
    } finally {
      await upgradeSql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});

describeIfDb('admins_cfg_sync_outbox application state', () => {
  async function insertOutbox(): Promise<string> {
    const [row] = await db
      .insert(adminsCfgSyncOutbox)
      .values({ serverId, payload: { reason: 'test' } })
      .returning({ id: adminsCfgSyncOutbox.id });
    if (!row) throw new Error('outbox fixture was not inserted');
    return row.id;
  }

  it('atomically marks a pending row applied and keeps the first terminal outcome', async () => {
    const id = await insertOutbox();

    const [first, second] = await Promise.all([
      markAdminsCfgSyncApplied(db, id, 'confirmed'),
      markAdminsCfgSyncApplied(db, id, 'file_ready_for_restart'),
    ]);
    const stored = await getAdminsCfgSyncOutboxState(db, id);

    expect(first?.appliedAt ?? second?.appliedAt).toBeInstanceOf(Date);
    expect(stored?.appliedAt).toBeInstanceOf(Date);
    expect(['confirmed', 'file_ready_for_restart']).toContain(stored?.reloadOutcome);
    expect(first?.reloadOutcome).toBe(stored?.reloadOutcome);
    expect(second?.reloadOutcome).toBe(stored?.reloadOutcome);
    expect(stored?.lastError).toBeNull();
  });

  it('stores only an allowlisted failure and never clears an already applied row', async () => {
    const id = await insertOutbox();

    await expect(markAdminsCfgSyncFailed(db, id, 'raw bridge secret')).rejects.toThrow(
      'invalid admins cfg sync failure code',
    );
    expect(await markAdminsCfgSyncFailed(db, id, 'timeout')).toMatchObject({
      appliedAt: null,
      lastError: 'timeout',
      reloadOutcome: 'timeout',
    });

    const applied = await markAdminsCfgSyncApplied(db, id, 'confirmed');
    expect(applied).toMatchObject({ lastError: null, reloadOutcome: 'confirmed' });
    expect(await markAdminsCfgSyncFailed(db, id, 'rejected')).toMatchObject({
      lastError: null,
      reloadOutcome: 'confirmed',
    });
  });

  it('rejects retry-only outcomes on the terminal helper', async () => {
    const id = await insertOutbox();
    await expect(markAdminsCfgSyncApplied(db, id, 'timeout')).rejects.toThrow(
      'invalid admins cfg sync applied outcome',
    );
  });
});

describeIfDb('relayAdminsCfgSyncOutbox stream bound', () => {
  it('publishes with an approximate MAXLEN so a stalled consumer cannot grow the stream without limit', async () => {
    await db
      .insert(adminsCfgSyncOutbox)
      .values({ serverId, payload: { type: 'role.updated', server_id: serverId } });
    const calls: (string | number)[][] = [];
    const redis: OutboxRelayRedis = {
      xadd: async (key, ...args) => {
        calls.push([key, ...args]);
        return '1-0';
      },
    };

    await relayAdminsCfgSyncOutbox(db, redis, { streamPrefix: 'events:admins-cfg-sync:' });

    const call = calls.find(([key]) => key === `events:admins-cfg-sync:${serverId}`);
    expect(call?.slice(1, 5)).toEqual(['MAXLEN', '~', ADMINS_CFG_SYNC_STREAM_MAX_LEN, '*']);
    expect(call?.[5]).toBe('event');
  });
});

describeIfDb('enqueueAdminsCfgSyncForAllServers and external servers', () => {
  it('fans out only to panel-hosted (container) servers', async () => {
    const externalId = uuidv7();
    await db.insert(servers).values({
      id: externalId,
      displayName: `outbox-external-${externalId}`,
      slug: `outbox-external-${externalId}`,
      status: 'running',
      runtime: 'external',
    });
    try {
      const { enqueued } = await db.transaction((tx) =>
        enqueueAdminsCfgSyncForAllServers(tx, { reason: 'test.external-skip' }),
      );
      const rows = await db
        .select({ serverId: adminsCfgSyncOutbox.serverId })
        .from(adminsCfgSyncOutbox);
      const targets = new Set(rows.map((r) => r.serverId));
      expect(enqueued).toBe(rows.length);
      expect(targets.has(serverId)).toBe(true);
      expect(targets.has(externalId)).toBe(false);
    } finally {
      await db.delete(adminsCfgSyncOutbox);
      await db.delete(servers).where(sql`id = ${externalId}::uuid`);
    }
  });
});

type ClanState = 'live' | 'lapsed' | 'deleted' | 'no_priority';

interface LinkScenario {
  label: string;
  /** Squad permissions of the player's role; `undefined` means the player has no role. */
  rolePermissions?: string[];
  clan?: ClanState;
  /** Whether the player's new EOS id lands in the managed segment, so a sync is needed. */
  listed: boolean;
}

const LINK_SCENARIOS: LinkScenario[] = [
  { label: 'a role with a Squad permission', rolePermissions: ['kick'], listed: true },
  { label: 'a reserve-only role', rolePermissions: ['reserve'], listed: true },
  { label: 'a role without any Squad permission', rolePermissions: [], listed: false },
  { label: 'neither a role nor a clan', listed: false },
  { label: 'live clan priority', clan: 'live', listed: true },
  {
    label: 'a role without permissions and live clan priority',
    rolePermissions: [],
    clan: 'live',
    listed: true,
  },
  {
    label: 'a reserve-only role and live clan priority',
    rolePermissions: ['reserve'],
    clan: 'live',
    listed: true,
  },
  { label: 'priority in a deleted clan', clan: 'deleted', listed: false },
  { label: 'a lapsed clan priority', clan: 'lapsed', listed: false },
  { label: 'a clan membership without priority', clan: 'no_priority', listed: false },
];

describeIfDb('enqueueAdminsCfgSyncForLinkedPlayer matches the Admins.cfg segment', () => {
  let seeded = 0;

  /** Seeds a Steam-only player, links an EOS id the way the workers do and returns both ids. */
  async function seedLinkedPlayer(scenario: LinkScenario) {
    seeded += 1;
    const playerId = uuidv7();
    const eosId = `ee${String(seeded).padStart(2, '0')}${playerId.replaceAll('-', '').slice(-28)}`;
    let roleId: string | undefined;
    if (scenario.rolePermissions) {
      roleId = uuidv7();
      await db.insert(roles).values({ id: roleId, name: `link-role-${roleId}` });
      if (scenario.rolePermissions.length > 0) {
        await db.insert(roleSquadPermissions).values(
          scenario.rolePermissions.map((key) => ({
            roleId: roleId as string,
            squadPermissionKey: key,
          })),
        );
      }
    }
    await db.insert(players).values({
      id: playerId,
      steamId64: BigInt(76561199300000000n) + BigInt(seeded),
      canonicalName: `Link ${seeded}`,
      canonicalNameNormalized: `link ${seeded}`,
      roleId,
    });
    if (scenario.clan) {
      const clanId = uuidv7();
      const leaderId = uuidv7();
      await db.insert(clans).values({
        id: clanId,
        name: `link-${clanId.slice(-12)}`,
        priorityExpiresAt: scenario.clan === 'lapsed' ? new Date(Date.now() - 60_000) : null,
        deletedAt: scenario.clan === 'deleted' ? new Date() : null,
      });
      await db.insert(players).values({
        id: leaderId,
        steamId64: BigInt(76561199400000000n) + BigInt(seeded),
        canonicalName: `Link leader ${seeded}`,
        canonicalNameNormalized: `link leader ${seeded}`,
      });
      await db.insert(clanMembers).values([
        { clanId, playerId: leaderId, memberRole: 'leader' },
        { clanId, playerId, memberRole: 'member', hasPriority: scenario.clan !== 'no_priority' },
      ]);
    }
    await db.update(players).set({ eosId }).where(sql`id = ${playerId}::uuid`);
    return { playerId, eosId };
  }

  it.each(LINK_SCENARIOS)(
    'queues a sync exactly when the player is listed: $label',
    async (scenario) => {
      const { playerId, eosId } = await seedLinkedPlayer(scenario);

      const { enqueued } = await db.transaction((tx) =>
        enqueueAdminsCfgSyncForLinkedPlayer(tx, playerId, { reason: 'player.eos_linked' }),
      );

      const segment = buildManagedSegmentBody(await snapshotRolesAndAdmins(db));
      expect(segment.body.includes(eosId)).toBe(scenario.listed);
      expect(enqueued > 0).toBe(scenario.listed);
    },
  );
});
