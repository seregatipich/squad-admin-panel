import { players, roleSquadPermissions, roles, servers } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { type FakeRconWorker, startFakeRconWorker } from '../helpers/fake-rcon-worker.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
} from './harness.js';

const OWNER_STEAM_ID = testSteamId(187000);
const ALPHA_EOS = 'eos-alpha-000000000000000000000001';
const BRAVO_EOS = 'eos-bravo-000000000000000000000002';
const CREATOR_EOS = 'eos-creator-0000000000000000000003';

let h: IntegrationHarness;
let ownerRoleId: string;
let serverId: string;
let worker: FakeRconWorker | null = null;
const createdRoleIds: string[] = [];

beforeAll(async () => {
  h = await buildIntegrationApp({ seedOwner: { steamId64: OWNER_STEAM_ID }, seedOwnerGuard: true });
  const [ownerRole] = await h.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
    .limit(1);
  if (!ownerRole) throw new Error('Owner role missing');
  ownerRoleId = ownerRole.id;
});

afterAll(async () => {
  await h?.cleanup();
});

beforeEach(async () => {
  await h.db
    .update(players)
    .set({ roleId: ownerRoleId })
    .where(eq(players.steamId64, OWNER_STEAM_ID));
  for (const id of createdRoleIds.splice(0)) {
    await h.db.delete(roles).where(eq(roles.id, id));
  }
  invalidatePermissionCache(h.seed.ownerPlayerId!);
  serverId = uuidv7();
  await h.db.insert(servers).values({
    id: serverId,
    displayName: 'Squad Actions Test Server',
    slug: `squad-actions-${serverId}`,
  });
});

afterEach(async () => {
  await worker?.stop();
  worker = null;
  await h.redis.del(
    `rcon:roster:${serverId}`,
    `rcon:squads:${serverId}`,
    `squad-action:team-change:${serverId}:${ALPHA_EOS}`,
  );
});

/** Starts the fake worker; `reply` defaults to an empty (successful) answer from the game. */
async function startWorker(response: (command: string) => string = () => '') {
  worker = await startFakeRconWorker(h.redis, serverId, (request) => ({
    kind: 'ok',
    response: response(request.command),
  }));
  return worker;
}

async function asRoleWithSquadPermissions(keys: string[]): Promise<string> {
  const roleId = uuidv7();
  createdRoleIds.push(roleId);
  await h.db.transaction(async (tx) => {
    await tx.insert(roles).values({
      id: roleId,
      name: `SquadActions-${keys.join('-') || 'none'}-${roleId}`,
      color: 'blue',
      isSystemRole: false,
      panelAccess: true,
    });
    for (const key of keys) {
      await tx.insert(roleSquadPermissions).values({ roleId, squadPermissionKey: key });
    }
  });
  await h.db.update(players).set({ roleId }).where(eq(players.steamId64, h.seed.ownerSteamId64!));
  invalidatePermissionCache(h.seed.ownerPlayerId!);
  return loginAsOwner(h);
}

function rosterEntry(overrides: Record<string, unknown>) {
  return {
    rcon_id: 7,
    eos_id: ALPHA_EOS,
    steam_id64: '76561198000000001',
    name: 'Alpha',
    team_id: 1,
    squad_id: 3,
    is_leader: false,
    role: null,
    first_seen_at: '2026-07-09T09:55:00.000Z',
    ...overrides,
  };
}

async function seedRoster(entries: Array<Record<string, unknown>>, polledAt = new Date()) {
  await h.redis.set(
    `rcon:roster:${serverId}`,
    JSON.stringify({ server_id: serverId, polled_at: polledAt.toISOString(), players: entries }),
  );
}

function squadRow(overrides: Record<string, unknown> = {}) {
  return {
    team_id: 1,
    team_name: 'United States Army',
    squad_id: 3,
    name: 'Armor',
    size: 2,
    locked: false,
    creator_name: 'Creator',
    creator_eos_id: CREATOR_EOS,
    creator_steam_id64: null,
    is_command_squad: false,
    ...overrides,
  };
}

async function seedSquads(rows: Array<Record<string, unknown>>, polledAt = new Date()) {
  await h.redis.set(
    `rcon:squads:${serverId}`,
    JSON.stringify({ server_id: serverId, polled_at: polledAt.toISOString(), squads: rows }),
  );
}

async function post(cookie: string, path: string, payload: unknown) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${serverId}${path}`,
    headers: { cookie },
    payload: payload as object,
  });
}

describeIfDb('POST /api/v1/servers/:serverId/players/:eosId/team-change', () => {
  it('rejects an unauthenticated request', async () => {
    const resp = await h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/players/${ALPHA_EOS}/team-change`,
      payload: { from_team_id: 1 },
    });
    expect(resp.statusCode).toBe(401);
  });

  it('refuses a role without the forceteamchange squad permission', async () => {
    const cookie = await asRoleWithSquadPermissions(['chat', 'kick']);
    await startWorker();
    await seedRoster([rosterEntry({})]);

    const resp = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 });

    expect(resp.statusCode).toBe(403);
    expect(worker?.requests).toEqual([]);
  });

  it('flips the player by their in-game id and audits who they were before', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedRoster([rosterEntry({})]);

    const resp = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 });

    expect(resp.statusCode).toBe(200);
    expect(worker?.requests.map((r) => [r.command, r.args])).toEqual([
      ['AdminForceTeamChangeById', ['7']],
    ]);
    const audit = await assertAuditRow(h, {
      action: 'server.player_team_change',
      resource: 'server',
      targetId: serverId,
    });
    expect(audit.beforeSnapshot).toMatchObject({
      eos_id: ALPHA_EOS,
      name: 'Alpha',
      team_id: 1,
      squad_id: 3,
    });
  });

  it('answers 409 and sends nothing when the roster is older than the freshness window', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedRoster([rosterEntry({})], new Date(Date.now() - 60_000));

    const resp = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 });

    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toMatchObject({ error: 'roster_stale' });
    expect(worker?.requests).toEqual([]);
  });

  it('answers 404 for a player who is not on the roster', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedRoster([rosterEntry({ eos_id: BRAVO_EOS })]);

    const resp = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 });

    expect(resp.statusCode).toBe(404);
    expect(worker?.requests).toEqual([]);
  });

  it('refuses when the player is no longer in the team the operator saw (stale card)', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedRoster([rosterEntry({ team_id: 2 })]);

    const resp = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 });

    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toEqual({ error: 'team_changed', current_team_id: 2 });
    expect(worker?.requests).toEqual([]);
  });

  it('regression: two concurrent requests flip the player once, not back again', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedRoster([rosterEntry({})]);

    const [first, second] = await Promise.all([
      post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 }),
      post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 }),
    ]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    const refused = first.statusCode === 409 ? first : second;
    expect(refused.json()).toMatchObject({ error: 'team_change_in_progress' });
    expect(worker?.requests).toHaveLength(1);
  });

  it('lets the operator retry at once when no worker was connected', async () => {
    const cookie = await loginAsOwner(h);
    await seedRoster([rosterEntry({})]);

    const failed = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 });
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({
      error: 'team_change_failed',
      reason: 'worker_not_connected',
    });

    await startWorker();
    const retried = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 });
    expect(retried.statusCode).toBe(200);
  });

  it('turns the game answer "unable to find player" into 409 game_rejected', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker(() => 'ERROR: Unable to find player with id (7)');
    await seedRoster([rosterEntry({})]);

    const resp = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 1 });

    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toEqual({ error: 'game_rejected', code: 'player_not_found' });
  });

  it('rejects a from_team_id outside the two teams', async () => {
    const cookie = await loginAsOwner(h);
    const resp = await post(cookie, `/players/${ALPHA_EOS}/team-change`, { from_team_id: 3 });
    expect(resp.statusCode).toBe(400);
  });
});

describeIfDb('POST /api/v1/servers/:serverId/players/:eosId/remove-from-squad', () => {
  it('removes the player by in-game id', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedRoster([rosterEntry({})]);

    const resp = await post(cookie, `/players/${ALPHA_EOS}/remove-from-squad`, {
      from_team_id: 1,
      from_squad_id: 3,
    });

    expect(resp.statusCode).toBe(200);
    expect(worker?.requests.map((r) => [r.command, r.args])).toEqual([
      ['AdminRemovePlayerFromSquadById', ['7']],
    ]);
    await assertAuditRow(h, {
      action: 'server.player_squad_remove',
      resource: 'server',
      targetId: serverId,
    });
  });

  it('refuses when the player has moved to another squad since the card was drawn', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedRoster([rosterEntry({ squad_id: 5 })]);

    const resp = await post(cookie, `/players/${ALPHA_EOS}/remove-from-squad`, {
      from_team_id: 1,
      from_squad_id: 3,
    });

    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toEqual({
      error: 'squad_changed',
      current_team_id: 1,
      current_squad_id: 5,
    });
    expect(worker?.requests).toEqual([]);
  });
});

describeIfDb('POST /api/v1/servers/:serverId/squads/:teamId/:squadId/disband', () => {
  const disbandPayload = { expected_name: 'Armor', expected_creator_eos_id: CREATOR_EOS };

  it('disbands the squad and audits its name, creator and members', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedSquads([squadRow()]);
    await seedRoster([
      rosterEntry({}),
      rosterEntry({ rcon_id: 8, eos_id: BRAVO_EOS, name: 'Bravo' }),
      rosterEntry({ rcon_id: 9, eos_id: 'eos-other', name: 'Other', squad_id: 4 }),
    ]);

    const resp = await post(cookie, '/squads/1/3/disband', disbandPayload);

    expect(resp.statusCode).toBe(200);
    expect(worker?.requests.map((r) => [r.command, r.args])).toEqual([
      ['AdminDisbandSquad', ['1', '3']],
    ]);
    const audit = await assertAuditRow(h, {
      action: 'server.squad_disband',
      resource: 'server',
      targetId: serverId,
    });
    expect(audit.beforeSnapshot).toMatchObject({
      team_id: 1,
      squad_id: 3,
      name: 'Armor',
      creator_eos_id: CREATOR_EOS,
      members: [
        { eos_id: ALPHA_EOS, name: 'Alpha' },
        { eos_id: BRAVO_EOS, name: 'Bravo' },
      ],
    });
  });

  it('regression: a reused squad number with another creator is not disbanded', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedSquads([squadRow({ name: 'Armor', creator_eos_id: 'eos-new-creator' })]);

    const resp = await post(cookie, '/squads/1/3/disband', disbandPayload);

    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toEqual({
      error: 'squad_changed',
      current_name: 'Armor',
      current_creator_eos_id: 'eos-new-creator',
    });
    expect(worker?.requests).toEqual([]);
  });

  it('refuses a squad renamed since the card was drawn', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedSquads([squadRow({ name: 'Renamed' })]);

    const resp = await post(cookie, '/squads/1/3/disband', disbandPayload);

    expect(resp.statusCode).toBe(409);
    expect(worker?.requests).toEqual([]);
  });

  it('answers 404 when the squad is not in the snapshot and 409 when the snapshot is stale', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    await seedSquads([squadRow({ squad_id: 9 })]);
    expect((await post(cookie, '/squads/1/3/disband', disbandPayload)).statusCode).toBe(404);

    await seedSquads([squadRow()], new Date(Date.now() - 60_000));
    const stale = await post(cookie, '/squads/1/3/disband', disbandPayload);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'squads_stale' });
    expect(worker?.requests).toEqual([]);
  });

  it('reads the game answer "Indexed Squad not found" (sent twice) as 409 game_rejected', async () => {
    const cookie = await loginAsOwner(h);
    await startWorker(() => 'Error: Indexed Squad not found\nError: Indexed Squad not found');
    await seedSquads([squadRow()]);

    const resp = await post(cookie, '/squads/1/3/disband', disbandPayload);

    expect(resp.statusCode).toBe(409);
    expect(resp.json()).toEqual({ error: 'game_rejected', code: 'squad_not_found' });
  });

  it.each([
    ['team 3', '/squads/3/3/disband'],
    ['squad 0', '/squads/1/0/disband'],
  ])('rejects %s before touching the game', async (_label, path) => {
    const cookie = await loginAsOwner(h);
    await startWorker();
    const resp = await post(cookie, path, disbandPayload);
    expect(resp.statusCode).toBe(400);
    expect(worker?.requests).toEqual([]);
  });
});
