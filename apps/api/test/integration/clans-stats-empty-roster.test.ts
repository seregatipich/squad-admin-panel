import { clanMembers, clans, playerDailyPresence, players, servers } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, loginAsOwner } from './harness.js';

/**
 * Clan stats are computed for the clan's current roster. A clan with no
 * members answers a zeroed payload with `roster_size: 0` (one chart point per
 * day of the window), and presence rows left behind by players who have since
 * left the clan must not leak into it.
 */

const WINDOW = { from: '2026-06-01', to: '2026-06-03' };

let h: IntegrationHarness;

async function stats(clanId: string) {
  return h.app.inject({
    method: 'GET',
    url: `/api/v1/clans/${clanId}/stats?from=${WINDOW.from}&to=${WINDOW.to}`,
    headers: { cookie: await loginAsOwner(h) },
  });
}

describeIfDb('GET /api/v1/clans/:id/stats for a clan without members', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(189500) } });
  });

  afterAll(async () => {
    await h?.cleanup();
  });

  it('answers a zeroed payload with roster_size 0 for a clan that never had members', async () => {
    const clanId = uuidv7();
    await h.db.insert(clans).values({ id: clanId, name: 'Clan Without Members', tags: ['NOM'] });

    const res = await stats(clanId);

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      clan_id: clanId,
      from: WINDOW.from,
      to: WINDOW.to,
      roster_size: 0,
      chart: ['2026-06-01', '2026-06-02', '2026-06-03'].map((day) => ({
        day,
        online_seconds: 0,
        boost_seconds: 0,
      })),
      totals: { online_seconds: 0, boost_seconds: 0, primary_server: null },
      primetime: {
        total_seconds: 0,
        histogram: new Array(24).fill(0),
        rolling_average: new Array(24).fill(0),
        range: null,
      },
      combat: { kills: 0, deaths: 0, revives: 0, kd: 0, top: [] },
    });
  });

  it('ignores presence of players who left the clan once the roster is empty', async () => {
    const clanId = uuidv7();
    const serverId = uuidv7();
    await h.db.insert(clans).values({ id: clanId, name: 'Clan Emptied', tags: ['EMT'] });
    await h.db
      .insert(servers)
      .values({ id: serverId, displayName: 'Emptied Server', slug: `emptied-${serverId}` });
    const [member] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(189501),
        canonicalName: 'Emptied Member',
        canonicalNameNormalized: 'emptied member',
      })
      .returning({ id: players.id });
    if (!member) throw new Error('member seed failed');
    await h.db
      .insert(clanMembers)
      .values({ clanId, playerId: member.id, memberRole: 'leader', hasPriority: false });
    await h.db.insert(playerDailyPresence).values({
      playerId: member.id,
      serverId,
      day: WINDOW.from,
      onlineSeconds: 5000,
      boostSeconds: 100,
    });

    const withMember = await stats(clanId);
    expect(withMember.json().totals.online_seconds).toBe(5000);

    await h.db.delete(clanMembers).where(eq(clanMembers.clanId, clanId));
    const afterLeaving = await stats(clanId);

    expect(afterLeaving.statusCode).toBe(200);
    expect(afterLeaving.json()).toMatchObject({
      roster_size: 0,
      totals: { online_seconds: 0, boost_seconds: 0, primary_server: null },
    });
  });
});
