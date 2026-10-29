import { randomBytes, randomUUID } from 'node:crypto';
import { createDatabaseClient, type DatabaseClient } from '@squad/db';
import {
  alertEvents,
  alertRules,
  events,
  externalBanSources,
  externalBans,
} from '@squad/db/schema';
import { EXTERNAL_BAN_CACHE_VERSION_KEY } from '@squad/shared-types';
import { and, eq, inArray, sql } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { encrypt, serialize } from '../../../api/src/lib/crypto.js';
import { raiseBanSyncFailureAlert } from '../../src/ban-sync/alerts.js';
import { FetchSourceError } from '../../src/ban-sync/fetch-source.js';
import { createSyncSourceDeps } from '../../src/ban-sync/sync-source.js';
import { type BackoffMap, createTickDeps, runBanSyncTick } from '../../src/ban-sync/tick.js';

/**
 * Real-Postgres/Redis coverage of the failure bookkeeping: the AUTO-3 alert
 * query (`alerts.ts`), the status writes behind `createSyncSourceDeps`
 * (`error` streak, reset on success) and the source listing of `createTickDeps`,
 * driven through `runBanSyncTick` the way the worker's loop does.
 */
describeIfDbAndRedis('ban-sync failure bookkeeping against Postgres and Redis', () => {
  const encryptionKey = randomBytes(32);
  const sourceUrlTag = `https://persist-${randomUUID()}.example.com/bans.cfg`;
  const diag = { emit: vi.fn().mockResolvedValue(undefined) };
  const warn = vi.fn();

  let db: DatabaseClient;
  let redis: Redis;
  const sourceIds: string[] = [];
  const ruleIds: string[] = [];

  beforeAll(() => {
    db = createDatabaseClient(process.env.DATABASE_URL as string);
    redis = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });
  });

  beforeEach(() => {
    diag.emit.mockClear();
    warn.mockClear();
  });

  afterEach(async () => {
    if (sourceIds.length > 0) {
      await db
        .delete(events)
        .where(
          and(
            inArray(events.kind, ['bansync.failed', 'bansync.completed']),
            inArray(sql`${events.payload}->>'source_id'`, sourceIds),
          ),
        );
      await db.delete(externalBanSources).where(inArray(externalBanSources.id, sourceIds));
      sourceIds.length = 0;
    }
    if (ruleIds.length > 0) {
      await db.delete(alertRules).where(inArray(alertRules.id, ruleIds));
      ruleIds.length = 0;
    }
  });

  afterAll(async () => {
    await redis.quit();
  });

  async function createSource(
    values: Partial<typeof externalBanSources.$inferInsert> = {},
  ): Promise<string> {
    const id = randomUUID();
    sourceIds.push(id);
    await db.insert(externalBanSources).values({
      id,
      name: `persist-${id}`,
      url: sourceUrlTag,
      format: 'squad_bans_cfg',
      pollIntervalMinutes: 15,
      ...values,
    });
    return id;
  }

  async function createRule(
    config: Record<string, unknown>,
    overrides: Partial<typeof alertRules.$inferInsert> = {},
  ): Promise<string> {
    const id = randomUUID();
    ruleIds.push(id);
    await db.insert(alertRules).values({
      id,
      name: `persist-rule-${id}`,
      type: 'custom',
      config,
      ...overrides,
    });
    return id;
  }

  async function alertsFor(ruleId: string) {
    return db.select().from(alertEvents).where(eq(alertEvents.ruleId, ruleId));
  }

  async function sourceRow(id: string) {
    const [row] = await db.select().from(externalBanSources).where(eq(externalBanSources.id, id));
    if (!row) throw new Error(`source ${id} vanished`);
    return row;
  }

  describe('raiseBanSyncFailureAlert', () => {
    it('records one alert event per enabled custom bansync.failed rule, naming the source and error', async () => {
      const warning = await createRule({ eventKind: 'bansync.failed' });
      const critical = await createRule({ eventKind: 'bansync.failed', severity: 'critical' });

      const raised = await raiseBanSyncFailureAlert(
        db,
        { id: 'src-1', name: 'RuBans' },
        'HTTP 500',
        3,
      );

      expect(raised).toBeGreaterThanOrEqual(2);
      const [warningEvent] = await alertsFor(warning);
      const [criticalEvent] = await alertsFor(critical);
      expect(warningEvent).toMatchObject({
        severity: 'warning',
        delivered: false,
        payload: {
          source_id: 'src-1',
          source_name: 'RuBans',
          error: 'HTTP 500',
          consecutive_failures: 3,
        },
      });
      expect(criticalEvent?.severity).toBe('critical');
    });

    it('ignores disabled rules, other rule types and other event kinds', async () => {
      const disabled = await createRule({ eventKind: 'bansync.failed' }, { enabled: false });
      const otherKind = await createRule({ eventKind: 'something.else' });
      const noKind = await createRule({});
      const otherType = await createRule(
        { eventKind: 'bansync.failed' },
        { type: 'server_crashed' },
      );

      await raiseBanSyncFailureAlert(db, { id: 'src-2', name: 'X' }, 'boom', 3);

      for (const ruleId of [disabled, otherKind, noKind, otherType]) {
        expect(await alertsFor(ruleId)).toEqual([]);
      }
    });

    it('raises nothing when no matching rule exists beyond the ones other suites may hold', async () => {
      const unrelated = await createRule({ eventKind: 'something.else' });

      await raiseBanSyncFailureAlert(db, { id: 'src-3', name: 'X' }, 'boom', 3);

      expect(await alertsFor(unrelated)).toEqual([]);
    });
  });

  describe('failure streak through runBanSyncTick', () => {
    function buildTick(
      overrides: Partial<ReturnType<typeof createSyncSourceDeps>> = {},
      backoff: BackoffMap = new Map(),
    ) {
      const syncDeps = {
        ...createSyncSourceDeps(db, redis, diag, encryptionKey.toString('base64'), { warn }),
        ...overrides,
      };
      return {
        backoff,
        run: (now: Date) => {
          const real = createTickDeps(db, syncDeps, backoff, new Set(), () => false);
          return runBanSyncTick({
            ...real,
            // The real enabled-sources query, narrowed to this file's rows so other suites'
            // sources in the shared database are never fetched or rewritten.
            listEnabledSources: async () =>
              (await real.listEnabledSources()).filter((source) => sourceIds.includes(source.id)),
            now,
          });
        },
      };
    }

    it('persists the streak, raises the alert exactly on the 3rd failure and resets on success', async () => {
      const ruleId = await createRule({ eventKind: 'bansync.failed' });
      const sourceId = await createSource();
      const fetchBanList = vi
        .fn()
        .mockRejectedValue(new FetchSourceError('http_status', 'unexpected HTTP status 503'));
      const tick = buildTick({ fetchBanList });

      const base = Date.now();
      const failures: Array<{ streak: number; status: string | null; error: string | null }> = [];
      for (let attempt = 1; attempt <= 4; attempt++) {
        // Two hours per step clears both the poll interval and the 1h backoff cap.
        const result = await tick.run(new Date(base + attempt * 2 * 3_600_000));
        const row = await sourceRow(sourceId);
        failures.push({
          streak: row.consecutiveFailures,
          status: row.lastSyncStatus,
          error: row.lastSyncError,
        });
        expect(result.failed).toBeGreaterThanOrEqual(1);
        if (attempt === 2) expect(await alertsFor(ruleId)).toHaveLength(0);
        if (attempt === 3) expect(await alertsFor(ruleId)).toHaveLength(1);
      }

      expect(failures).toEqual([
        { streak: 1, status: 'error', error: 'unexpected HTTP status 503' },
        { streak: 2, status: 'error', error: 'unexpected HTTP status 503' },
        { streak: 3, status: 'error', error: 'unexpected HTTP status 503' },
        { streak: 4, status: 'error', error: 'unexpected HTTP status 503' },
      ]);
      const raisedAlerts = await alertsFor(ruleId);
      expect(raisedAlerts).toHaveLength(1);
      expect(raisedAlerts[0]?.payload).toMatchObject({
        source_id: sourceId,
        consecutive_failures: 3,
        error: 'unexpected HTTP status 503',
      });

      const failedEvents = await db
        .select({ payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.kind, 'bansync.failed'),
            sql`${events.payload}->>'source_id' = ${sourceId}`,
          ),
        );
      expect(
        failedEvents
          .map((e) => (e.payload as { consecutive_failures: number }).consecutive_failures)
          .sort(),
      ).toEqual([1, 2, 3, 4]);

      const versionBefore = Number((await redis.get(EXTERNAL_BAN_CACHE_VERSION_KEY)) ?? 0);
      fetchBanList.mockResolvedValue({
        text: 'Banned:76561198000000077:0',
        bytes: 26,
        durationMs: 3,
      });
      await tick.run(new Date(base + 5 * 2 * 3_600_000));

      const recovered = await sourceRow(sourceId);
      expect(recovered).toMatchObject({
        consecutiveFailures: 0,
        lastSyncStatus: 'ok',
        lastSyncError: null,
        importedCount: 1,
      });
      const inserted = await db
        .select({ steamId64: externalBans.steamId64 })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId));
      expect(inserted).toEqual([{ steamId64: '76561198000000077' }]);
      expect(Number(await redis.get(EXTERNAL_BAN_CACHE_VERSION_KEY))).toBe(versionBefore + 1);
    });

    it('refuses a loopback source URL with the production fetch policy and records the reason', async () => {
      const sourceId = await createSource({ url: 'http://127.0.0.1:9/bans.cfg' });
      const tick = buildTick();

      await tick.run(new Date(Date.now() + 2 * 3_600_000));

      const row = await sourceRow(sourceId);
      expect(row.lastSyncStatus).toBe('error');
      expect(row.consecutiveFailures).toBe(1);
      expect(row.lastSyncError).toMatch(/refused|not allowed/);
      expect(row.importedCount).toBe(0);
    });

    it('decrypts an auth header written by the API and hands it to the fetch', async () => {
      const sourceId = await createSource({
        authHeaderEncrypted: serialize(encrypt(encryptionKey, 'Bearer from-the-api')),
      });
      const fetchBanList = vi.fn().mockResolvedValue({ text: '', bytes: 0, durationMs: 1 });
      const tick = buildTick({ fetchBanList });

      await tick.run(new Date(Date.now() + 2 * 3_600_000));

      expect(fetchBanList).toHaveBeenCalledWith(sourceUrlTag, 'Bearer from-the-api');
      expect((await sourceRow(sourceId)).lastSyncStatus).toBe('ok');
    });

    it('records a source whose auth header cannot be decrypted as a failure without leaking the blob', async () => {
      const foreignKeyBlob = serialize(encrypt(randomBytes(32), 'Bearer should-not-leak'));
      const sourceId = await createSource({ authHeaderEncrypted: foreignKeyBlob });
      const fetchBanList = vi.fn();
      const tick = buildTick({ fetchBanList });

      await tick.run(new Date(Date.now() + 2 * 3_600_000));

      const row = await sourceRow(sourceId);
      expect(fetchBanList).not.toHaveBeenCalled();
      expect(row).toMatchObject({ lastSyncStatus: 'error', consecutiveFailures: 1 });
      expect(row.lastSyncError).toBeTruthy();
      expect(row.lastSyncError).not.toContain('should-not-leak');
    });

    it('syncs a Bans.cfg whose line expires past the year 9999 as a permanent ban next to its other lines', async () => {
      const sourceId = await createSource();
      const text = [
        'Banned:76561198000000001:1893456000 //ordinary temporary ban',
        'Banned:76561198000000002:253402300800 //hand-written far-future expiry',
      ].join('\n');
      const fetchBanList = vi.fn().mockResolvedValue({ text, bytes: text.length, durationMs: 3 });
      const tick = buildTick({ fetchBanList });

      const result = await tick.run(new Date(Date.now() + 2 * 3_600_000));

      expect(result).toMatchObject({ synced: 1, failed: 0 });
      expect(await sourceRow(sourceId)).toMatchObject({
        lastSyncStatus: 'ok',
        consecutiveFailures: 0,
        importedCount: 2,
      });
      const stored = await db
        .select({ steamId64: externalBans.steamId64, expiresAt: externalBans.expiresAt })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId))
        .orderBy(externalBans.steamId64);
      expect(stored).toEqual([
        { steamId64: '76561198000000001', expiresAt: new Date(1_893_456_000 * 1000) },
        { steamId64: '76561198000000002', expiresAt: null },
      ]);
    });

    it('updates a stored temporary ban whose Bans.cfg comment changed and still adds the new bans (#249)', async () => {
      const sourceId = await createSource();
      const expiry = 1_893_456_000;
      const firstText = `Banned:76561198000000001:${expiry} //griefing`;
      const secondText = [
        `Banned:76561198000000001:${expiry} //griefing, appeal denied`,
        'Banned:76561198000000002:0 //cheating',
      ].join('\n');
      const fetchBanList = vi
        .fn()
        .mockResolvedValueOnce({ text: firstText, bytes: firstText.length, durationMs: 3 })
        .mockResolvedValueOnce({ text: secondText, bytes: secondText.length, durationMs: 3 });
      const tick = buildTick({ fetchBanList });
      const base = Date.now();

      await tick.run(new Date(base + 2 * 3_600_000));
      const result = await tick.run(new Date(base + 4 * 3_600_000));

      expect(result).toMatchObject({ synced: 1, failed: 0 });
      expect(await sourceRow(sourceId)).toMatchObject({
        lastSyncStatus: 'ok',
        lastSyncError: null,
        consecutiveFailures: 0,
      });
      const stored = await db
        .select({
          steamId64: externalBans.steamId64,
          reason: externalBans.reason,
          expiresAt: externalBans.expiresAt,
        })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId))
        .orderBy(externalBans.steamId64);
      expect(stored).toEqual([
        {
          steamId64: '76561198000000001',
          reason: 'griefing, appeal denied',
          expiresAt: new Date(expiry * 1000),
        },
        { steamId64: '76561198000000002', reason: 'cheating', expiresAt: null },
      ]);
    });

    it('keeps a stored temporary ban when its JSON expires_at turns into a millisecond epoch', async () => {
      const sourceId = await createSource({ format: 'json_generic' });
      const stableBan = { steam_id64: '76561198000000003', expires_at: 1_893_456_000 };
      const firstBody = JSON.stringify([
        { steam_id64: '76561198000000001', expires_at: 1_893_456_000 },
        stableBan,
      ]);
      const secondBody = JSON.stringify([
        { steam_id64: '76561198000000001', expires_at: 1_893_456_000_000 },
        stableBan,
      ]);
      const fetchBanList = vi
        .fn()
        .mockResolvedValueOnce({ text: firstBody, bytes: firstBody.length, durationMs: 3 })
        .mockResolvedValueOnce({ text: secondBody, bytes: secondBody.length, durationMs: 3 });
      const tick = buildTick({ fetchBanList });
      const base = Date.now();

      await tick.run(new Date(base + 2 * 3_600_000));
      await tick.run(new Date(base + 4 * 3_600_000));

      expect(await sourceRow(sourceId)).toMatchObject({
        lastSyncStatus: 'ok',
        consecutiveFailures: 0,
      });
      const stored = await db
        .select({
          steamId64: externalBans.steamId64,
          expiresAt: externalBans.expiresAt,
          revokedAt: externalBans.revokedAt,
        })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId))
        .orderBy(externalBans.steamId64);
      expect(stored).toEqual([
        {
          steamId64: '76561198000000001',
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        },
        {
          steamId64: '76561198000000003',
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        },
      ]);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId, rejected: 1 }),
        expect.stringContaining('unusable expiry'),
      );
    });

    it('keeps a stored temporary ban when its JSON expires_at turns into a date string nobody can read', async () => {
      const sourceId = await createSource({ format: 'json_generic' });
      const stableBan = { steam_id64: '76561198000000003', expires_at: 1_893_456_000 };
      const firstBody = JSON.stringify([
        { steam_id64: '76561198000000001', expires_at: 1_893_456_000 },
        stableBan,
      ]);
      const secondBody = JSON.stringify([
        { steam_id64: '76561198000000001', expires_at: '31.12.2030' },
        { steam_id64: '76561198000000004', expires_at: 'never' },
        stableBan,
      ]);
      const fetchBanList = vi
        .fn()
        .mockResolvedValueOnce({ text: firstBody, bytes: firstBody.length, durationMs: 3 })
        .mockResolvedValueOnce({ text: secondBody, bytes: secondBody.length, durationMs: 3 });
      const tick = buildTick({ fetchBanList });
      const base = Date.now();

      await tick.run(new Date(base + 2 * 3_600_000));
      await tick.run(new Date(base + 4 * 3_600_000));

      expect(await sourceRow(sourceId)).toMatchObject({
        lastSyncStatus: 'ok',
        consecutiveFailures: 0,
      });
      const stored = await db
        .select({
          steamId64: externalBans.steamId64,
          expiresAt: externalBans.expiresAt,
          revokedAt: externalBans.revokedAt,
        })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId))
        .orderBy(externalBans.steamId64);
      expect(stored).toEqual([
        {
          steamId64: '76561198000000001',
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        },
        {
          steamId64: '76561198000000003',
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        },
      ]);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId, rejected: 2 }),
        expect.stringContaining('unusable expiry'),
      );
    });

    it('keeps every stored temporary ban when its JSON expires_at turns into one of the six unusable values of #242', async () => {
      const sourceId = await createSource({ format: 'json_generic' });
      const unusable = ['never', '2026-13-45', '31.12.2026', '1893456000', true, {}];
      const steamIds = unusable.map((_, index) => `7656119800000010${index}`);
      const stableBan = { steam_id64: '76561198000000199', expires_at: 1_893_456_000 };
      const firstBody = JSON.stringify([
        ...steamIds.map((steam_id64) => ({ steam_id64, expires_at: 1_893_456_000 })),
        stableBan,
      ]);
      const secondBody = JSON.stringify([
        ...steamIds.map((steam_id64, index) => ({ steam_id64, expires_at: unusable[index] })),
        stableBan,
      ]);
      const fetchBanList = vi
        .fn()
        .mockResolvedValueOnce({ text: firstBody, bytes: firstBody.length, durationMs: 3 })
        .mockResolvedValueOnce({ text: secondBody, bytes: secondBody.length, durationMs: 3 });
      const tick = buildTick({ fetchBanList });
      const base = Date.now();

      await tick.run(new Date(base + 2 * 3_600_000));
      await tick.run(new Date(base + 4 * 3_600_000));

      expect(await sourceRow(sourceId)).toMatchObject({
        lastSyncStatus: 'ok',
        consecutiveFailures: 0,
      });
      const stored = await db
        .select({
          steamId64: externalBans.steamId64,
          expiresAt: externalBans.expiresAt,
          revokedAt: externalBans.revokedAt,
        })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId))
        .orderBy(externalBans.steamId64);
      expect(stored).toEqual(
        [...steamIds, stableBan.steam_id64].map((steamId64) => ({
          steamId64,
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        })),
      );
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId, rejected: 6 }),
        expect.stringContaining('unusable expiry'),
      );
    });

    it('keeps a stored temporary ban when its JSON expires_at turns into a status word with a number', async () => {
      const sourceId = await createSource({ format: 'json_generic' });
      const stableBan = { steam_id64: '76561198000000005', expires_at: 1_893_456_000 };
      const firstBody = JSON.stringify([
        { steam_id64: '76561198000000001', expires_at: 1_893_456_000 },
        { steam_id64: '76561198000000003', expires_at: '2030-06-05T12:00:00Z' },
        stableBan,
      ]);
      const secondBody = JSON.stringify([
        { steam_id64: '76561198000000001', expires_at: 'Permanent 1' },
        { steam_id64: '76561198000000003', expires_at: '05.06.2030' },
        { steam_id64: '76561198000000004', expires_at: 0 },
        stableBan,
      ]);
      const fetchBanList = vi
        .fn()
        .mockResolvedValueOnce({ text: firstBody, bytes: firstBody.length, durationMs: 3 })
        .mockResolvedValueOnce({ text: secondBody, bytes: secondBody.length, durationMs: 3 });
      const tick = buildTick({ fetchBanList });
      const base = Date.now();

      await tick.run(new Date(base + 2 * 3_600_000));
      await tick.run(new Date(base + 4 * 3_600_000));

      expect(await sourceRow(sourceId)).toMatchObject({
        lastSyncStatus: 'ok',
        consecutiveFailures: 0,
      });
      const stored = await db
        .select({
          steamId64: externalBans.steamId64,
          expiresAt: externalBans.expiresAt,
          revokedAt: externalBans.revokedAt,
        })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId))
        .orderBy(externalBans.steamId64);
      expect(stored).toEqual([
        {
          steamId64: '76561198000000001',
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        },
        {
          steamId64: '76561198000000003',
          expiresAt: new Date('2030-06-05T12:00:00.000Z'),
          revokedAt: null,
        },
        {
          steamId64: '76561198000000005',
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        },
      ]);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId, rejected: 3 }),
        expect.stringContaining('unusable expiry'),
      );
    });

    it('does not revoke or re-insert a stored ban whose issued_at only the lenient date reader understands', async () => {
      const sourceId = await createSource({ format: 'json_generic' });
      const storedId = randomUUID();
      const record = {
        steam_id64: '76561198000000001',
        issued_at: 'Wed, 05 Jun 2030 12:00:00 EST',
        expires_at: 1_893_456_000,
      };
      // What the release before the strict expires_at formats stored for this source row:
      // issued_at is part of the dedup key, so reading it as null now would not match it.
      await db.insert(externalBans).values({
        id: storedId,
        sourceId,
        steamId64: '76561198000000001',
        issuedAt: new Date('2030-06-05T17:00:00.000Z'),
        expiresAt: new Date(1_893_456_000 * 1000),
        raw: record,
      });
      const body = JSON.stringify([record]);
      const fetchBanList = vi
        .fn()
        .mockResolvedValue({ text: body, bytes: body.length, durationMs: 3 });
      const tick = buildTick({ fetchBanList });

      await tick.run(new Date(Date.now() + 2 * 3_600_000));

      expect(await sourceRow(sourceId)).toMatchObject({
        lastSyncStatus: 'ok',
        consecutiveFailures: 0,
      });
      const stored = await db
        .select({
          id: externalBans.id,
          issuedAt: externalBans.issuedAt,
          expiresAt: externalBans.expiresAt,
          revokedAt: externalBans.revokedAt,
        })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId));
      expect(stored).toEqual([
        {
          id: storedId,
          issuedAt: new Date('2030-06-05T17:00:00.000Z'),
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        },
      ]);
    });

    it('keeps a stored dated ban when its JSON issued_at and expires_at both turn into milliseconds', async () => {
      const sourceId = await createSource({ format: 'json_generic' });
      const firstBody = JSON.stringify([
        { steam_id64: '76561198000000001', issued_at: 1_700_000_000, expires_at: 1_893_456_000 },
        { steam_id64: '76561198000000003' },
      ]);
      const secondBody = JSON.stringify([
        {
          steam_id64: '76561198000000001',
          issued_at: 1_700_000_000_000,
          expires_at: 1_893_456_000_000,
        },
        { steam_id64: '76561198000000003' },
      ]);
      const fetchBanList = vi
        .fn()
        .mockResolvedValueOnce({ text: firstBody, bytes: firstBody.length, durationMs: 3 })
        .mockResolvedValueOnce({ text: secondBody, bytes: secondBody.length, durationMs: 3 });
      const tick = buildTick({ fetchBanList });
      const base = Date.now();

      await tick.run(new Date(base + 2 * 3_600_000));
      await tick.run(new Date(base + 4 * 3_600_000));

      const stored = await db
        .select({
          steamId64: externalBans.steamId64,
          issuedAt: externalBans.issuedAt,
          expiresAt: externalBans.expiresAt,
          revokedAt: externalBans.revokedAt,
        })
        .from(externalBans)
        .where(eq(externalBans.sourceId, sourceId))
        .orderBy(externalBans.steamId64);
      expect(stored).toEqual([
        {
          steamId64: '76561198000000001',
          issuedAt: new Date(1_700_000_000 * 1000),
          expiresAt: new Date(1_893_456_000 * 1000),
          revokedAt: null,
        },
        { steamId64: '76561198000000003', issuedAt: null, expiresAt: null, revokedAt: null },
      ]);
    });

    it('lists only enabled sources and backs a failed one off for the cooldown of its new streak', async () => {
      const enabledId = await createSource({ consecutiveFailures: 2 });
      const disabledId = await createSource({ enabled: false });
      const fetchBanList = vi.fn().mockRejectedValue(new Error('boom'));
      const tick = buildTick({ fetchBanList });
      const now = new Date(Date.now() + 2 * 3_600_000);

      await tick.run(now);

      expect(tick.backoff.has(enabledId)).toBe(true);
      expect(tick.backoff.has(disabledId)).toBe(false);
      expect(tick.backoff.get(enabledId)?.nextAttemptAt).toBe(now.getTime() + 60_000 * 2 ** 3);
      expect((await sourceRow(disabledId)).lastSyncStatus).toBeNull();
      expect((await sourceRow(enabledId)).consecutiveFailures).toBe(3);
    });
  });
});
