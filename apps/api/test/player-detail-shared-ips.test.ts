import { playerIpHistory, players } from '@squad/db/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testSteamId } from './helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './integration/harness.js';

const OWNER_STEAM_ID = testSteamId(271001);

interface IpRow {
  ip: string;
  other_accounts: number;
  other_player_id: string | null;
}

/**
 * `GET /api/v1/players/:id` tells, for each IP of the player, how many other players were seen
 * on it and which of them most recently: the profile's «ещё N аккаунт» badge.
 */
describe('GET /api/v1/players/:id — other accounts per IP', () => {
  let h: IntegrationHarness;
  let ownerCookie: string;
  let subjectId = '';
  let olderAltId = '';
  let newerAltId = '';

  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID } });
    ownerCookie = await loginAsOwner(h);
    const rows = await h.db
      .insert(players)
      .values(
        [271002, 271003, 271004].map((suffix, index) => ({
          steamId64: testSteamId(suffix),
          canonicalName: `SharedIp${index}`,
          canonicalNameNormalized: `sharedip${index}`,
        })),
      )
      .returning({ id: players.id });
    [subjectId, olderAltId, newerAltId] = rows.map((row) => row.id) as [string, string, string];
    const now = Date.now();
    await h.db.insert(playerIpHistory).values([
      { playerId: subjectId, ip: '203.0.113.7', lastSeenAt: new Date(now) },
      { playerId: subjectId, ip: '203.0.113.8', lastSeenAt: new Date(now - 1000) },
      { playerId: olderAltId, ip: '203.0.113.7', lastSeenAt: new Date(now - 60_000) },
      { playerId: newerAltId, ip: '203.0.113.7', lastSeenAt: new Date(now - 10_000) },
    ]);
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('counts the other players on a shared IP and names the latest one', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${subjectId}`,
      headers: { cookie: ownerCookie },
    });
    expect(res.statusCode).toBe(200);
    const ips = (res.json() as { ips: IpRow[] }).ips;
    expect(ips.find((row) => row.ip === '203.0.113.7')).toMatchObject({
      other_accounts: 2,
      other_player_id: newerAltId,
    });
    expect(ips.find((row) => row.ip === '203.0.113.8')).toMatchObject({
      other_accounts: 0,
      other_player_id: null,
    });
  });
});
