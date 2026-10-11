import { and, eq, gt, lt, notExists, sql } from 'drizzle-orm';
import type { DatabaseClient } from '../client.js';
import { playerIpHistory } from '../schema/player-ip-history.js';
import { players } from '../schema/players.js';
import type { GeoFields } from './resolver.js';
import { NULL_GEO } from './resolver.js';

export interface IpObservationInput {
  playerId: string;
  ip: string;
  geo?: GeoFields;
  /**
   * When the IP was observed. Omitted, the observation happens now and is
   * always recorded. Given, it is the time of the log line being processed and
   * the observation is replay-safe: one that is not newer than the stored
   * `last_seen_at` of that (player, IP) pair was already recorded (a replayed
   * line) and changes nothing, so the count does not grow and `last_seen_at`
   * never moves backwards.
   */
  observedAt?: Date;
}

/**
 * Records that `playerId` was seen on `ip`: inserts the pair or advances its
 * `last_seen_at` and `observation_count`, keeps the geo frozen at its first
 * known value, and points `players.last_known_ip` at the IP unless the player
 * was already seen on another IP after `observedAt`.
 */
export async function recordIpObservation(
  db: DatabaseClient,
  input: IpObservationInput,
): Promise<void> {
  const now = input.observedAt ?? new Date();
  const geo = input.geo ?? NULL_GEO;

  const applied = await db
    .insert(playerIpHistory)
    .values({
      playerId: input.playerId,
      ip: input.ip,
      countryCode: geo.countryCode,
      countryName: geo.countryName,
      region: geo.region,
      city: geo.city,
      timezoneOffset: geo.timezoneOffset,
      latitude: geo.latitude,
      longitude: geo.longitude,
      firstSeenAt: now,
      lastSeenAt: now,
      observationCount: 1,
    })
    .onConflictDoUpdate({
      target: [playerIpHistory.playerId, playerIpHistory.ip],
      set: {
        lastSeenAt: now,
        observationCount: sql`${playerIpHistory.observationCount} + 1`,
        // Geo is frozen once known (a later resolve never overwrites it —
        // see the "freezes geo at first observation" test), but a row first
        // recorded before geo lookup was available must still be able to
        // backfill it once it is: COALESCE only replaces a still-NULL field.
        countryCode: sql`COALESCE(${playerIpHistory.countryCode}, ${geo.countryCode})`,
        countryName: sql`COALESCE(${playerIpHistory.countryName}, ${geo.countryName})`,
        region: sql`COALESCE(${playerIpHistory.region}, ${geo.region})`,
        city: sql`COALESCE(${playerIpHistory.city}, ${geo.city})`,
        timezoneOffset: sql`COALESCE(${playerIpHistory.timezoneOffset}, ${geo.timezoneOffset})`,
        latitude: sql`COALESCE(${playerIpHistory.latitude}, ${geo.latitude})`,
        longitude: sql`COALESCE(${playerIpHistory.longitude}, ${geo.longitude})`,
      },
      ...(input.observedAt ? { setWhere: lt(playerIpHistory.lastSeenAt, now) } : {}),
    })
    .returning({ id: playerIpHistory.id });
  if (applied.length === 0) return;

  await db
    .update(players)
    .set({ lastKnownIp: input.ip })
    .where(
      and(
        eq(players.id, input.playerId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(playerIpHistory)
            .where(
              and(
                eq(playerIpHistory.playerId, input.playerId),
                gt(playerIpHistory.lastSeenAt, now),
              ),
            ),
        ),
      ),
    );
}
