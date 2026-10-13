import { randomUUID } from 'node:crypto';
import {
  auditLog,
  createDatabaseClient,
  type DatabaseClient,
  layers,
  mapVoteCandidates,
  mapVotePicks,
  matches,
  serverSettings,
  servers,
} from '@squad/db';
import { rconCommandStream } from '@squad/shared-types';
import { and, eq, inArray } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { createMapVoteDeps } from '../../src/scheduler/deps.js';
import {
  MAP_VOTE_MAX_ENQUEUE_ATTEMPTS,
  runMapVoteTick,
} from '../../src/scheduler/map-vote-tick.js';

/**
 * GAME-1 persistence layer against real Postgres and Redis: the SQL behind
 * `createMapVoteDeps` (idempotent pick claim, failure/retry bookkeeping) and the
 * tick driving it through a real RCON command stream.
 */

describeIfDbAndRedis('map-vote deps against Postgres and Redis', () => {
  const tag = randomUUID().slice(0, 8);
  const serverIds: string[] = [];
  const layerNames: string[] = [];
  let db: DatabaseClient;
  let redis: Redis;

  beforeAll(() => {
    db = createDatabaseClient(process.env.DATABASE_URL as string);
    redis = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });
  });

  afterAll(async () => {
    await redis.del(...serverIds.map(rconCommandStream));
    await db.delete(servers).where(inArray(servers.id, serverIds));
    await db.delete(layers).where(inArray(layers.name, layerNames));
    await redis.quit();
    await db.$client.end();
  });

  async function createServer(
    settings: Partial<typeof serverSettings.$inferInsert> = {},
    overrides: Partial<typeof servers.$inferInsert> = {},
  ): Promise<string> {
    const id = randomUUID();
    serverIds.push(id);
    await db.insert(servers).values({
      id,
      displayName: `map-vote ${tag}`,
      slug: `map-vote-${tag}-${id}`,
      ...overrides,
    });
    await db.insert(serverSettings).values({
      serverId: id,
      installPath: `/srv/${id}`,
      gamePort: 7787,
      queryPort: 27165,
      beaconPort: 15000,
      rconPort: 21114,
      mapVoteEnabled: true,
      ...settings,
    });
    return id;
  }

  async function createLayer(map: string, suffix: string, deprecated = false): Promise<string> {
    const name = `${map}_${suffix}_${tag}_${layerNames.length}`;
    layerNames.push(name);
    await db
      .insert(layers)
      .values({ id: randomUUID(), name, map, gamemode: 'RAAS', version: 'v1', deprecated });
    return name;
  }

  async function createCandidate(
    serverId: string,
    layer: string,
    values: Partial<typeof mapVoteCandidates.$inferInsert> = {},
  ): Promise<void> {
    await db.insert(mapVoteCandidates).values({ serverId, layer, ...values });
  }

  async function createMatch(
    serverId: string,
    startedAt: string,
    values: Partial<typeof matches.$inferInsert> = {},
  ): Promise<string> {
    const id = randomUUID();
    await db.insert(matches).values({ id, serverId, startedAt: new Date(startedAt), ...values });
    return id;
  }

  async function pickRows(matchId: string) {
    return db.select().from(mapVotePicks).where(eq(mapVotePicks.matchId, matchId));
  }

  async function auditActions(serverId: string): Promise<string[]> {
    const rows = await db
      .select({ actionType: auditLog.actionType })
      .from(auditLog)
      .where(
        and(eq(auditLog.targetId, serverId), eq(auditLog.actorSystemLabel, 'map-vote-scheduler')),
      );
    return rows.map((row) => row.actionType).sort();
  }

  async function streamEntries(serverId: string) {
    const entries = await redis.xrange(rconCommandStream(serverId), '-', '+');
    return entries.map(([, fields]) => JSON.parse(fields[1] as string) as Record<string, unknown>);
  }

  /** Redis whose XADD can be made to fail, to simulate the RCON enqueue failing. */
  function flakyRedis() {
    const control = { failXadd: false, xaddCalls: 0, depotUpdating: false };
    const wrapper = {
      // The depot marker is a key shared by every suite on this Redis database, so it is
      // simulated here instead of written for real.
      get: async (key: string) =>
        key === 'depot:updating' ? (control.depotUpdating ? '1' : null) : redis.get(key),
      xadd: async (...args: Parameters<Redis['xadd']>) => {
        control.xaddCalls += 1;
        if (control.failXadd) throw new Error('redis unavailable');
        return redis.xadd(...args);
      },
    } as Pick<Redis, 'get' | 'xadd'>;
    return { control, wrapper };
  }

  function tickDeps(wrapper: Pick<Redis, 'get' | 'xadd'>, serverId: string) {
    const base = createMapVoteDeps(db, wrapper);
    return {
      ...base,
      diag: { emit: vi.fn().mockResolvedValue(undefined) },
      // The tick walks every enabled server in the shared database; confine it to this test's server.
      loadEnabledServers: async () =>
        (await base.loadEnabledServers()).filter((entry) => entry.serverId === serverId),
    };
  }

  describe('loaders', () => {
    it('lists only enabled, non-deleted servers with their selection settings', async () => {
      const enabled = await createServer({
        mapVoteSelection: 'least_recently_played',
        mapVoteLayerCooldown: 7,
        mapVoteMapCooldown: 4,
      });
      const disabled = await createServer({ mapVoteEnabled: false });
      const deleted = await createServer({}, { deletedAt: new Date() });
      const deps = createMapVoteDeps(db, redis);

      const listed = (await deps.loadEnabledServers()).filter((entry) =>
        [enabled, disabled, deleted].includes(entry.serverId),
      );

      expect(listed).toEqual([
        {
          serverId: enabled,
          selection: 'least_recently_played',
          layerCooldown: 7,
          mapCooldown: 4,
        },
      ]);
    });

    it('returns the newest match, open or finished, and null for a server without one', async () => {
      const serverId = await createServer();
      const empty = await createServer();
      await createMatch(serverId, '2026-01-01T10:00:00Z', {
        endedAt: new Date('2026-01-01T11:00:00Z'),
      });
      const newest = await createMatch(serverId, '2026-01-01T12:00:00Z');
      const deps = createMapVoteDeps(db, redis);

      expect(await deps.getLatestMatch(serverId)).toEqual({ id: newest });
      expect(await deps.getLatestMatch(empty)).toBeNull();
    });

    it('loads recent matches newest first, dropping rows without a layer and defaulting a missing map', async () => {
      const serverId = await createServer();
      await createMatch(serverId, '2026-02-01T10:00:00Z', { layer: 'Old_RAAS_v1', map: 'Old' });
      await createMatch(serverId, '2026-02-01T11:00:00Z', { layer: null, map: 'Ghost' });
      await createMatch(serverId, '2026-02-01T12:00:00Z', {
        layer: 'Seed_Seed_v1',
        map: null,
        isSeed: true,
      });
      const deps = createMapVoteDeps(db, redis);

      expect(await deps.loadRecentMatches(serverId)).toEqual([
        { layer: 'Seed_Seed_v1', map: '', isSeed: true },
        { layer: 'Old_RAAS_v1', map: 'Old', isSeed: false },
      ]);
    });

    it('caps the recent-match history at 50 rows', async () => {
      const serverId = await createServer();
      const rows = Array.from({ length: 55 }, (_, index) => ({
        id: randomUUID(),
        serverId,
        layer: `L${index}`,
        map: 'M',
        startedAt: new Date(Date.UTC(2026, 2, 1, 0, index)),
      }));
      await db.insert(matches).values(rows);
      const deps = createMapVoteDeps(db, redis);

      const recent = await deps.loadRecentMatches(serverId);

      expect(recent).toHaveLength(50);
      expect(recent[0]?.layer).toBe('L54');
    });

    it('joins candidates with the layer catalog and drops layers that left it', async () => {
      const serverId = await createServer();
      const live = await createLayer('Gorodok', 'RAAS');
      const deprecated = await createLayer('Narva', 'AAS', true);
      await createCandidate(serverId, live, { weight: 30 });
      await createCandidate(serverId, deprecated, { enabled: false });
      await createCandidate(serverId, `Removed_RAAS_${tag}`);
      const deps = createMapVoteDeps(db, redis);

      const candidates = await deps.loadCandidates(serverId);

      expect(candidates).toHaveLength(2);
      expect(candidates).toEqual(
        expect.arrayContaining([
          { layer: live, map: 'Gorodok', weight: 30, enabled: true, deprecated: false },
          { layer: deprecated, map: 'Narva', weight: 1, enabled: false, deprecated: true },
        ]),
      );
    });
  });

  describe('pick bookkeeping', () => {
    async function pickFixture() {
      const serverId = await createServer();
      const matchId = await createMatch(serverId, '2026-03-01T10:00:00Z');
      const deps = createMapVoteDeps(db, redis);
      const pick = (layer: string) => ({
        serverId,
        matchId,
        layer,
        selection: 'weighted_random' as const,
        candidateSnapshot: [],
        rngSeed: matchId,
      });
      return { serverId, matchId, deps, pick };
    }

    it('claims a match once: a second insert returns null and leaves the first row untouched', async () => {
      const { matchId, deps, pick } = await pickFixture();

      const first = await deps.insertPick(pick('First_RAAS_v1'));
      const second = await deps.insertPick(pick('Second_RAAS_v1'));

      expect(first).toEqual(expect.any(String));
      expect(second).toBeNull();
      const rows = await pickRows(matchId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: first,
        layer: 'First_RAAS_v1',
        applied: false,
        failureReason: null,
      });
    });

    it('lets exactly one of several concurrent ticks claim the match', async () => {
      const { matchId, deps, pick } = await pickFixture();

      const results = await Promise.all(
        Array.from({ length: 6 }, (_, index) => deps.insertPick(pick(`Racer${index}_RAAS_v1`))),
      );

      expect(results.filter((id) => id !== null)).toHaveLength(1);
      expect(await pickRows(matchId)).toHaveLength(1);
    });

    it('reports a pick as having been made for its match, and not for another', async () => {
      const { serverId, matchId, deps, pick } = await pickFixture();
      const otherMatch = await createMatch(serverId, '2026-03-01T12:00:00Z');

      await deps.insertPick(pick('Any_RAAS_v1'));

      expect(await deps.hasPickForMatch(matchId)).toBe(true);
      expect(await deps.hasPickForMatch(otherMatch)).toBe(false);
    });

    it('offers only an unapplied rcon_enqueue_failed pick for retry', async () => {
      const { matchId, deps, pick } = await pickFixture();
      const pickId = (await deps.insertPick(pick('Retry_RAAS_v1'))) as string;

      expect(await deps.loadEnqueueFailedPick?.(matchId)).toBeNull();

      await deps.setPickFailure(pickId, 'depot_update');
      expect(await deps.loadEnqueueFailedPick?.(matchId)).toBeNull();

      await deps.setPickFailure(pickId, 'rcon_enqueue_failed');
      expect(await deps.loadEnqueueFailedPick?.(matchId)).toEqual({
        id: pickId,
        layer: 'Retry_RAAS_v1',
      });
    });

    it('marking a pick applied clears the failure the earlier attempt recorded', async () => {
      const { matchId, deps, pick } = await pickFixture();
      const pickId = (await deps.insertPick(pick('Applied_RAAS_v1'))) as string;
      await deps.setPickFailure(pickId, 'rcon_enqueue_failed');

      await deps.markPickApplied(pickId);

      expect((await pickRows(matchId))[0]).toMatchObject({ applied: true, failureReason: null });
      expect(await deps.loadEnqueueFailedPick?.(matchId)).toBeNull();
    });
  });

  describe('tick against the real stream', () => {
    async function tickFixture(candidateLayer = 'Gorodok') {
      const serverId = await createServer();
      const layer = await createLayer(candidateLayer, 'RAAS');
      await createCandidate(serverId, layer);
      const matchId = await createMatch(serverId, '2026-04-01T10:00:00Z');
      return { serverId, layer, matchId };
    }

    it('enqueues one AdminSetNextLayer under the deterministic request id and applies the pick', async () => {
      const { serverId, layer, matchId } = await tickFixture();
      const { wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, serverId);

      expect(await runMapVoteTick(deps)).toMatchObject({ applied: 1 });
      expect(await runMapVoteTick(deps)).toMatchObject({ applied: 0 });

      const entries = await streamEntries(serverId);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        request_id: `map-vote:${matchId}`,
        command: 'AdminSetNextLayer',
        args: [layer],
      });
      expect((await pickRows(matchId))[0]).toMatchObject({
        layer,
        applied: true,
        failureReason: null,
      });
      expect(await auditActions(serverId)).toEqual(['server.map_vote.applied']);
    });

    it('records a failed enqueue and applies the same pick on the next tick', async () => {
      const { serverId, layer, matchId } = await tickFixture();
      const { control, wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, serverId);

      control.failXadd = true;
      expect(await runMapVoteTick(deps)).toMatchObject({ applied: 0 });
      expect((await pickRows(matchId))[0]).toMatchObject({
        applied: false,
        failureReason: 'rcon_enqueue_failed',
      });
      expect(await streamEntries(serverId)).toEqual([]);
      expect(await auditActions(serverId)).toEqual([]);

      control.failXadd = false;
      expect(await runMapVoteTick(deps)).toMatchObject({ applied: 1 });

      expect((await pickRows(matchId))[0]).toMatchObject({
        layer,
        applied: true,
        failureReason: null,
      });
      const entries = await streamEntries(serverId);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ request_id: `map-vote:${matchId}`, args: [layer] });
      const [audit] = await db
        .select({ context: auditLog.context })
        .from(auditLog)
        .where(
          and(eq(auditLog.targetId, serverId), eq(auditLog.actionType, 'server.map_vote.applied')),
        );
      expect(audit?.context).toMatchObject({ match_id: matchId, attempt: 2 });
    });

    it('gives up after the attempt cap and leaves the pick failed', async () => {
      const { serverId, matchId } = await tickFixture();
      const { control, wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, serverId);
      control.failXadd = true;

      for (let tick = 0; tick < MAP_VOTE_MAX_ENQUEUE_ATTEMPTS + 2; tick++) {
        await runMapVoteTick(deps);
      }

      expect(control.xaddCalls).toBe(MAP_VOTE_MAX_ENQUEUE_ATTEMPTS);
      expect((await pickRows(matchId))[0]).toMatchObject({
        applied: false,
        failureReason: 'rcon_enqueue_failed',
      });
    });

    it('does not enqueue during a depot update and marks the pick failed for that reason', async () => {
      const { serverId, matchId } = await tickFixture();
      const { control, wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, serverId);
      control.depotUpdating = true;

      expect(await runMapVoteTick(deps)).toMatchObject({ skippedDepotUpdate: 1, applied: 0 });
      control.depotUpdating = false;
      // The depot-update pick is final for this match: it applies at the next match's start.
      expect(await runMapVoteTick(deps)).toMatchObject({ applied: 0, skippedDepotUpdate: 0 });

      expect(await streamEntries(serverId)).toEqual([]);
      expect((await pickRows(matchId))[0]).toMatchObject({
        applied: false,
        failureReason: 'depot_update',
      });
      expect(await auditActions(serverId)).toEqual(['server.map_vote.skip_depot_update']);
    });

    it('audits an empty candidate pool once per match, not once per tick', async () => {
      const serverId = await createServer();
      await createMatch(serverId, '2026-05-01T10:00:00Z');
      const { wrapper } = flakyRedis();
      const deps = tickDeps(wrapper, serverId);

      expect(await runMapVoteTick(deps)).toMatchObject({ noCandidates: 1 });
      expect(await runMapVoteTick(deps)).toMatchObject({ noCandidates: 1 });

      expect(await auditActions(serverId)).toEqual(['server.map_vote.no_candidates']);
      expect(await streamEntries(serverId)).toEqual([]);
    });

    it('does nothing for a server whose first match has not been recorded yet', async () => {
      const serverId = await createServer();
      const { wrapper } = flakyRedis();

      expect(await runMapVoteTick(tickDeps(wrapper, serverId))).toEqual({
        applied: 0,
        skippedDepotUpdate: 0,
        noCandidates: 0,
      });
      expect(await auditActions(serverId)).toEqual([]);
    });

    it('applies exactly once when two ticks run at the same moment', async () => {
      const { serverId, matchId } = await tickFixture();
      const { wrapper } = flakyRedis();

      await Promise.all([
        runMapVoteTick(tickDeps(wrapper, serverId)),
        runMapVoteTick(tickDeps(wrapper, serverId)),
      ]);

      expect(await pickRows(matchId)).toHaveLength(1);
      expect(await streamEntries(serverId)).toHaveLength(1);
    });
  });
});
