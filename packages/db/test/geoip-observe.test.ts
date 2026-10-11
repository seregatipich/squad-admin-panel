import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { DatabaseClient } from '../src/client.js';
import { recordIpObservation } from '../src/geoip/observe.js';
import type { GeoFields } from '../src/geoip/resolver.js';
import * as schema from '../src/schema/index.js';
import { playerIpHistory, players } from '../src/schema/index.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

const PLAYER_ID = '000000c3-0000-4000-8000-000000000000';

const BERLIN_GEO: GeoFields = {
  countryCode: 'DE',
  countryName: 'Germany',
  region: 'Berlin',
  city: 'Berlin',
  timezoneOffset: 'Europe/Berlin',
  latitude: 52.52,
  longitude: 13.405,
};

const PARIS_GEO: GeoFields = {
  countryCode: 'FR',
  countryName: 'France',
  region: 'Île-de-France',
  city: 'Paris',
  timezoneOffset: 'Europe/Paris',
  latitude: 48.85,
  longitude: 2.35,
};

let sql: ReturnType<typeof postgres>;
let db: DatabaseClient;

async function rowFor(ip: string) {
  const rows = await db
    .select()
    .from(playerIpHistory)
    .where(eq(playerIpHistory.playerId, PLAYER_ID));
  return rows.find((r) => String(r.ip) === ip);
}

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  db = drizzle(sql, { schema }) as unknown as DatabaseClient;
});

afterAll(async () => {
  if (!sql) return;
  // `beforeEach` inserts this fixture player, so without this the suite leaves a
  // `geoip-*` row behind in whatever database it ran against. `player_ip_history`
  // cascades on the player delete.
  await sql`DELETE FROM players WHERE id = ${PLAYER_ID}`;
  await sql.end();
});

beforeEach(async () => {
  if (!DATABASE_URL) return;
  const nick = `geoip-${randomBytes(4).toString('hex')}`;
  await sql`DELETE FROM player_ip_history WHERE player_id = ${PLAYER_ID}`;
  await sql`
    INSERT INTO players (id, canonical_name, canonical_name_normalized, eos_id, last_known_ip)
    VALUES (${PLAYER_ID}, ${nick}, ${nick}, ${`eos-${nick}`}, NULL)
    ON CONFLICT (id) DO UPDATE SET last_known_ip = NULL
  `;
});

describeIfDb('recordIpObservation', () => {
  it('inserts a new row with frozen geo and updates players.last_known_ip', async () => {
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.10',
      geo: BERLIN_GEO,
      observedAt: new Date('2026-01-01T00:00:00Z'),
    });

    const row = await rowFor('203.0.113.10');
    expect(row).toBeDefined();
    expect(row?.observationCount).toBe(1);
    expect(row?.countryCode).toBe('DE');
    expect(row?.city).toBe('Berlin');
    expect(Number(row?.latitude)).toBeCloseTo(52.52);

    const [player] = await db
      .select({ ip: players.lastKnownIp })
      .from(players)
      .where(eq(players.id, PLAYER_ID));
    expect(String(player?.ip)).toBe('203.0.113.10');
  });

  it('increments observation_count on repeat IP without creating a duplicate row', async () => {
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.20',
      geo: BERLIN_GEO,
      observedAt: new Date('2026-01-01T00:00:00Z'),
    });
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.20',
      geo: BERLIN_GEO,
      observedAt: new Date('2026-02-01T00:00:00Z'),
    });

    const rows = await db
      .select()
      .from(playerIpHistory)
      .where(eq(playerIpHistory.playerId, PLAYER_ID));
    const forIp = rows.filter((r) => String(r.ip) === '203.0.113.20');
    expect(forIp).toHaveLength(1);
    expect(forIp[0]?.observationCount).toBe(2);
    expect(forIp[0]?.lastSeenAt.toISOString()).toBe('2026-02-01T00:00:00.000Z');
    expect(forIp[0]?.firstSeenAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('freezes geo at first observation even if a later resolve returns different geo', async () => {
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.30',
      geo: BERLIN_GEO,
    });
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.30',
      geo: PARIS_GEO,
    });

    const row = await rowFor('203.0.113.30');
    expect(row?.countryCode).toBe('DE');
    expect(row?.city).toBe('Berlin');
    expect(row?.observationCount).toBe(2);
  });

  it('backfills geo on a later observation when the first observation had none', async () => {
    await recordIpObservation(db, { playerId: PLAYER_ID, ip: '203.0.113.50' });
    let row = await rowFor('203.0.113.50');
    expect(row?.countryCode).toBeNull();

    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.50',
      geo: BERLIN_GEO,
    });
    row = await rowFor('203.0.113.50');
    expect(row?.countryCode).toBe('DE');
    expect(row?.city).toBe('Berlin');
    expect(row?.observationCount).toBe(2);

    // Still frozen once known: a third, different geo must not overwrite it.
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.50',
      geo: PARIS_GEO,
    });
    row = await rowFor('203.0.113.50');
    expect(row?.countryCode).toBe('DE');
    expect(row?.observationCount).toBe(3);
  });

  it('records the observation with null geo when no MaxMind key is configured', async () => {
    await recordIpObservation(db, { playerId: PLAYER_ID, ip: '203.0.113.40' });

    const row = await rowFor('203.0.113.40');
    expect(row).toBeDefined();
    expect(row?.countryCode).toBeNull();
    expect(row?.city).toBeNull();
    expect(row?.latitude).toBeNull();
    expect(row?.observationCount).toBe(1);
  });

  it('ignores a replayed observation: an explicit time that is not newer changes nothing', async () => {
    const first = new Date('2026-03-01T12:00:00Z');
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.60',
      geo: BERLIN_GEO,
      observedAt: first,
    });
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.60',
      geo: BERLIN_GEO,
      observedAt: new Date('2026-03-02T12:00:00Z'),
    });

    // The same line again, then an older one.
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.60',
      geo: BERLIN_GEO,
      observedAt: new Date('2026-03-02T12:00:00Z'),
    });
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.60',
      geo: BERLIN_GEO,
      observedAt: first,
    });

    const row = await rowFor('203.0.113.60');
    expect(row?.observationCount).toBe(2);
    expect(row?.lastSeenAt.toISOString()).toBe('2026-03-02T12:00:00.000Z');
    expect(row?.firstSeenAt.toISOString()).toBe('2026-03-01T12:00:00.000Z');
  });

  it('does not point last_known_ip back at an IP the player left before a newer one', async () => {
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.71',
      observedAt: new Date('2026-04-01T12:00:00Z'),
    });
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.72',
      observedAt: new Date('2026-04-02T12:00:00Z'),
    });

    // The line of the first IP is replayed after the second one was recorded,
    // once as a known pair and once as a pair the table has never seen.
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.71',
      observedAt: new Date('2026-04-01T12:00:00Z'),
    });
    await recordIpObservation(db, {
      playerId: PLAYER_ID,
      ip: '203.0.113.73',
      observedAt: new Date('2026-03-15T12:00:00Z'),
    });

    const [player] = await db
      .select({ ip: players.lastKnownIp })
      .from(players)
      .where(eq(players.id, PLAYER_ID));
    expect(String(player?.ip)).toBe('203.0.113.72');
    expect((await rowFor('203.0.113.73'))?.observationCount).toBe(1);
  });
});
