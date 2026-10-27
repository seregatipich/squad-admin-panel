import { bannedIpRules, moderationActions, players, roles } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness } from './harness.js';

/**
 * IP rule patterns and the IPs stored in ip_ban / ip_kick ledger rows are
 * player IPs: without `player:view_ips` they are withheld, like the player
 * card's IP history.
 */

const RULE_PATTERN = '203.0.113.88';
const KICK_IP = '198.51.100.23';

let h: IntegrationHarness;
let withIpsCookie: string;
let withoutIpsCookie: string;
let subjectPlayerId: string;

async function cookieForRole(steamSeed: number, canViewIps: boolean): Promise<string> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({
    id: roleId,
    name: `IpRulesRole-${canViewIps ? 'ips' : 'plain'}-${roleId}`,
    color: 'neutral',
    panelAccess: true,
    canViewIps,
  });
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64: testSteamId(steamSeed),
      canonicalName: `IpRules ${canViewIps ? 'Viewer' : 'Plain'}`,
      canonicalNameNormalized: `iprules ${canViewIps ? 'viewer' : 'plain'}`,
      roleId,
    })
    .returning({ id: players.id });
  if (!player) throw new Error('player seed failed');
  invalidatePermissionCache(player.id);
  const { token } = await createSession(h.db, h.redis, {
    playerId: player.id,
    ip: null,
    userAgent: 'ip-rules-view-ips-test',
    ttlMs: 21_600_000,
  });
  return `__Host-sid=${token}`;
}

describeIfDb('IP rules and ip_* ledger rows need player:view_ips', () => {
  beforeAll(async () => {
    h = await buildIntegrationApp({ seedOwner: { steamId64: testSteamId(188500) } });
    await h.db.insert(bannedIpRules).values({ pattern: RULE_PATTERN, reason: 'seeded' });
    withIpsCookie = await cookieForRole(188501, true);
    withoutIpsCookie = await cookieForRole(188502, false);
    const [subject] = await h.db
      .insert(players)
      .values({
        steamId64: testSteamId(188503),
        canonicalName: 'IpRules Subject',
        canonicalNameNormalized: 'iprules subject',
      })
      .returning({ id: players.id });
    if (!subject) throw new Error('subject seed failed');
    subjectPlayerId = subject.id;
    await h.db.insert(moderationActions).values([
      {
        playerId: subjectPlayerId,
        actionType: 'ip_ban',
        authorSystemLabel: 'test',
        context: { ban_subject: 'ip', pattern: RULE_PATTERN },
      },
      {
        playerId: subjectPlayerId,
        actionType: 'ip_kick',
        authorSystemLabel: 'test',
        context: { pattern: RULE_PATTERN, ip: KICK_IP },
      },
    ]);
  });

  afterAll(async () => {
    await h.db.delete(moderationActions).where(eq(moderationActions.playerId, subjectPlayerId));
    await h?.cleanup();
  });

  const listRules = (cookie: string, query = '') =>
    h.app.inject({ method: 'GET', url: `/api/v1/banned-ips${query}`, headers: { cookie } });

  const listActions = (cookie: string) =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${subjectPlayerId}/moderation-actions`,
      headers: { cookie },
    });

  it('shows rule patterns to a role with view_ips', async () => {
    const res = await listRules(withIpsCookie, `?search=${RULE_PATTERN}`);
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: Array<{ pattern: string | null }> }>();
    expect(body.items.map((item) => item.pattern)).toEqual([RULE_PATTERN]);
  });

  it('withholds rule patterns from a role without view_ips and ignores the pattern search', async () => {
    const res = await listRules(withoutIpsCookie, `?search=${RULE_PATTERN}`);
    expect(res.statusCode).toBe(200);
    const body = res.json<{ items: Array<{ pattern: string | null }> }>();
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.every((item) => item.pattern === null)).toBe(true);
    expect(res.body).not.toContain(RULE_PATTERN);
  });

  it('shows ip_ban and ip_kick context to a role with view_ips', async () => {
    const res = await listActions(withIpsCookie);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(RULE_PATTERN);
    expect(res.body).toContain(KICK_IP);
  });

  it('withholds the pattern and ip of ip_ban and ip_kick rows from a role without view_ips', async () => {
    const res = await listActions(withoutIpsCookie);
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(RULE_PATTERN);
    expect(res.body).not.toContain(KICK_IP);
    const body = res.json<{ actions: Array<{ action_type: string }> }>();
    expect(body.actions.map((action) => action.action_type).sort()).toEqual(['ip_ban', 'ip_kick']);
  });
});
