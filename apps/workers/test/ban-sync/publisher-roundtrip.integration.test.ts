import { randomBytes, randomUUID } from 'node:crypto';
import { createDatabaseClient, type DatabaseClient } from '@squad/db';
import {
  events,
  externalBanSources,
  externalBans,
  moderationActions,
  players,
  servers,
} from '@squad/db/schema';
import type { EventEnvelope } from '@squad/shared-types';
import { and, eq, inArray } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  buildBanlistEntries,
  formatSquadBansCfg,
  type ModerationBanRow,
} from '../../../api/src/lib/banlist-publish.js';
import {
  createSyncSourceDeps,
  type SyncReport,
  syncSource,
} from '../../src/ban-sync/sync-source.js';
import { ExternalBanCache } from '../../src/log-ingest/external-ban/cache.js';
import { handleExternalBanConnect } from '../../src/log-ingest/external-ban/store.js';

/**
 * Issue #198: the panel's own `squad_cfg` feed consumed by another panel, end to end against real
 * Postgres and Redis. Active `ban` rows of three player shapes become feed entries
 * (`buildBanlistEntries`), are formatted by `formatSquadBansCfg`, synced by `syncSource` as a
 * `squad_bans_cfg` source and matched by `handleExternalBanConnect` for a `player.connected`
 * event. Each piece is covered alone elsewhere; this pins that they agree: one published line and
 * one `external_bans` row per player, and exactly one kick for a player who has both ids.
 */
describeIfDbAndRedis('publisher -> ban-sync -> external_bans -> player.connected', () => {
  const run = randomBytes(4).toString('hex');
  const serverId = randomUUID();
  const sourceId = randomUUID();
  const hex32 = () => randomBytes(16).toString('hex');
  const steamId = () => `7656119${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;

  const steamOnly = { id: randomUUID(), steam: steamId(), eos: null, ban: '0' };
  const eosOnly = { id: randomUUID(), steam: null, eos: hex32(), ban: '7d' };
  const both = { id: randomUUID(), steam: steamId(), eos: hex32(), ban: '30d' };
  const shapes = [steamOnly, eosOnly, both];
  /** The Steam id an EOS-only player connects with; the panel has no row for it before the connect. */
  const eosOnlyConnectSteam = steamId();

  let db: DatabaseClient;
  let redis: Redis;
  let cache: ExternalBanCache;
  let publishedBody: string;
  let report: SyncReport;

  async function connect(steam64: string, eosId: string | null) {
    const event: EventEnvelope = {
      event_id: randomUUID(),
      version: 1,
      type: 'player.connected',
      server_id: serverId,
      ts: new Date().toISOString(),
      actor: null,
      correlation_id: null,
      payload: { steam_id64: steam64, eos_id: eosId, name: `rt-${run}`, ip: null },
    };
    return handleExternalBanConnect(db, redis, cache, { serverId, event });
  }

  async function importedRows() {
    return db.select().from(externalBans).where(eq(externalBans.sourceId, sourceId));
  }

  async function kickRows() {
    return db
      .select()
      .from(moderationActions)
      .where(
        and(
          eq(moderationActions.serverId, serverId),
          eq(moderationActions.actionType, 'external_ban_kick'),
        ),
      );
  }

  beforeAll(async () => {
    db = createDatabaseClient(process.env.DATABASE_URL as string);
    redis = new Redis(process.env.REDIS_URL as string, { maxRetriesPerRequest: null });
    cache = new ExternalBanCache(db, redis);

    await db.insert(servers).values({
      id: serverId,
      displayName: `roundtrip ${run}`,
      slug: `roundtrip-${run}`,
    });
    await db.insert(players).values(
      shapes.map((shape, index) => ({
        id: shape.id,
        steamId64: shape.steam === null ? null : BigInt(shape.steam),
        eosId: shape.eos,
        canonicalName: `rt-${run}-${index}`,
        canonicalNameNormalized: `rt-${run}-${index}`,
      })),
    );
    const bans = await db
      .insert(moderationActions)
      .values(
        shapes.map((shape, index) => ({
          playerId: shape.id,
          actionType: 'ban' as const,
          authorSystemLabel: 'roundtrip-test',
          reason: `rt reason ${index}`,
          context: { ban_length: shape.ban },
        })),
      )
      .returning({ playerId: moderationActions.playerId, createdAt: moderationActions.createdAt });

    const now = new Date();
    const rows: ModerationBanRow[] = shapes.map((shape, index) => ({
      playerId: shape.id,
      steamId64: shape.steam,
      eosId: shape.eos,
      nickname: `rt-${run}-${index}`,
      reason: `rt reason ${index}`,
      context: { ban_length: shape.ban },
      issuedAt: bans.find((ban) => ban.playerId === shape.id)?.createdAt ?? now,
      revertedAt: null,
      admin: 'roundtrip-test',
    }));
    publishedBody = formatSquadBansCfg(buildBanlistEntries(rows, 'all_active', now));

    await db.insert(externalBanSources).values({
      id: sourceId,
      name: `roundtrip-${run}`,
      url: `https://roundtrip-${run}.example.com/bans.cfg`,
      format: 'squad_bans_cfg',
      trustLevel: 'trusted',
      onMatch: 'kick',
      pollIntervalMinutes: 15,
    });
    const deps = createSyncSourceDeps(
      db,
      redis,
      { emit: vi.fn().mockResolvedValue(undefined) },
      randomBytes(32).toString('base64'),
    );
    report = await syncSource(
      {
        ...deps,
        fetchBanList: async () => ({
          text: publishedBody,
          bytes: Buffer.byteLength(publishedBody),
          durationMs: 1,
        }),
      },
      {
        id: sourceId,
        name: `roundtrip-${run}`,
        url: `https://roundtrip-${run}.example.com/bans.cfg`,
        format: 'squad_bans_cfg',
        authHeaderEncrypted: null,
        parserConfig: {},
        consecutiveFailures: 0,
      },
    );
  });

  afterAll(async () => {
    await db.delete(events).where(eq(events.serverId, serverId));
    await db.delete(moderationActions).where(
      inArray(
        moderationActions.playerId,
        shapes.map((shape) => shape.id),
      ),
    );
    await db.delete(moderationActions).where(eq(moderationActions.serverId, serverId));
    await db.delete(externalBanSources).where(eq(externalBanSources.id, sourceId));
    await db.delete(players).where(
      inArray(
        players.canonicalNameNormalized,
        shapes.map((_, index) => `rt-${run}-${index}`),
      ),
    );
    await db.delete(players).where(eq(players.steamId64, BigInt(eosOnlyConnectSteam)));
    await db.delete(servers).where(eq(servers.id, serverId));
    const stale = await redis.keys(`externalban:cooldown:*`);
    const mineKeys = stale.filter((key) =>
      shapes.some((shape) => [shape.steam, shape.eos].some((id) => id && key.includes(id))),
    );
    if (mineKeys.length > 0) await redis.del(...mineKeys);
    await redis.del(`rcon:commands:${serverId}`);
    await redis.quit();
    await db.$client.end();
  });

  describe('publisher and adapter', () => {
    it('publishes exactly one line per player, the SteamID64 when there is one', () => {
      const lines = publishedBody.split('\n').filter((line) => line.length > 0);

      expect(lines).toHaveLength(3);
      expect(lines.filter((line) => line.includes(String(steamOnly.steam)))).toHaveLength(1);
      expect(lines.filter((line) => line.includes(String(eosOnly.eos)))).toHaveLength(1);
      expect(lines.filter((line) => line.includes(String(both.steam)))).toHaveLength(1);
      expect(publishedBody).not.toContain(String(both.eos));
    });

    it('imports every line without skipping any', () => {
      expect(report).toMatchObject({ ok: true, added: 3, skipped: 0 });
    });

    it('stores exactly one external_bans row per player with the id kind that was published', async () => {
      const rows = await importedRows();

      expect(rows).toHaveLength(3);
      expect(rows.filter((row) => row.steamId64 === steamOnly.steam)).toMatchObject([
        { eosId: null, expiresAt: null },
      ]);
      expect(rows.filter((row) => row.eosId === eosOnly.eos)).toMatchObject([{ steamId64: null }]);
      expect(rows.filter((row) => row.steamId64 === both.steam)).toMatchObject([{ eosId: null }]);
      expect(rows.find((row) => row.eosId === eosOnly.eos)?.expiresAt).toBeInstanceOf(Date);
      expect(rows.find((row) => row.steamId64 === both.steam)?.expiresAt).toBeInstanceOf(Date);
    });
  });

  describe('player.connected', () => {
    it('kicks a player who has both ids exactly once and records one ledger row', async () => {
      const result = await connect(String(both.steam), both.eos);

      expect(result).toMatchObject({ outcome: 'handled', matches: 1, kicked: 1 });
      const kicks = await kickRows();
      expect(kicks.filter((row) => row.playerId === both.id)).toHaveLength(1);
      expect(kicks.find((row) => row.playerId === both.id)?.context).toMatchObject({
        source_id: sourceId,
      });
    });

    it('kicks a Steam-only player who connects without an EOS id', async () => {
      const result = await connect(String(steamOnly.steam), null);

      expect(result).toMatchObject({ outcome: 'handled', matches: 1, kicked: 1 });
    });

    it('kicks an EOS-only player through the EOS id even when it arrives in upper case', async () => {
      const result = await connect(eosOnlyConnectSteam, (eosOnly.eos as string).toUpperCase());

      expect(result).toMatchObject({ outcome: 'handled', matches: 1, kicked: 1 });
    });

    it('does not match a player nobody banned', async () => {
      const result = await connect(steamId(), hex32());

      expect(result).toEqual({ outcome: 'no_match' });
    });
  });
});
