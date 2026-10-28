import { matches, moderationActions, players, servers } from '@squad/db/schema';
import { squadCrownsKey } from '@squad/shared-types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

const OWNER_STEAM_ID = 76561198000000998n;
const LINKED_EOS = 'aaaa0123456789abcdef0123456789ab';
const LINKED_STEAM = '76561198012345678';
const EOS_ONLY = 'bbbb0123456789abcdef0123456789ab';
const UNKNOWN_EOS = 'cccc0123456789abcdef0123456789ab';

let h: IntegrationHarness;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM_ID },
    bridge: makeFakeBridge(),
  });
});

afterAll(async () => {
  await h.cleanup();
});

async function seedRosterPlayers(): Promise<{ linkedId: string; eosOnlyId: string }> {
  const linked = await h.db
    .insert(players)
    .values({
      steamId64: BigInt(LINKED_STEAM),
      eosId: LINKED_EOS,
      canonicalName: 'LinkedPlayer',
      canonicalNameNormalized: 'linkedplayer',
    })
    .returning({ id: players.id });
  const eosOnly = await h.db
    .insert(players)
    .values({
      steamId64: null,
      eosId: EOS_ONLY,
      canonicalName: 'EpicOnly',
      canonicalNameNormalized: 'epiconly',
    })
    .returning({ id: players.id });
  return { linkedId: linked[0]?.id as string, eosOnlyId: eosOnly[0]?.id as string };
}

function storedRoster(serverId: string) {
  return JSON.stringify({
    server_id: serverId,
    polled_at: '2026-07-05T10:00:00.000Z',
    players: [
      {
        rcon_id: 0,
        eos_id: LINKED_EOS,
        steam_id64: LINKED_STEAM,
        name: 'LinkedPlayer',
        team_id: 1,
        squad_id: 2,
        is_leader: true,
        role: 'USA_Rifleman_01',
        first_seen_at: '2026-07-05T09:45:00.000Z',
      },
      {
        rcon_id: 1,
        eos_id: EOS_ONLY,
        steam_id64: null,
        name: 'EpicOnly',
        team_id: 2,
        squad_id: null,
        is_leader: false,
        role: 'RGF_Rifleman_01',
        first_seen_at: '2026-07-05T09:50:00.000Z',
      },
      {
        rcon_id: 2,
        eos_id: UNKNOWN_EOS,
        steam_id64: '76561198099999999',
        name: 'Stranger',
        team_id: 1,
        squad_id: 1,
        is_leader: false,
        role: 'USA_Medic_01',
        first_seen_at: '2026-07-05T09:55:00.000Z',
      },
    ],
  });
}

describeIfDb('GET /api/v1/servers/:id/roster', () => {
  it('returns an empty roster when no RCON poll has run', async () => {
    const cookie = await loginAsOwner(h);
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${uuidv7()}/roster`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json()).toEqual({
      polled_at: null,
      players: [],
      teams: [],
      squads: [],
      team_factions: [],
    });
  });

  it('returns team names and squad metadata from the squads snapshot next to the players', async () => {
    const cookie = await loginAsOwner(h);
    const serverId = uuidv7();
    await h.redis.set(`rcon:roster:${serverId}`, storedRoster(serverId));
    await h.redis.set(
      `rcon:squads:${serverId}`,
      JSON.stringify({
        server_id: serverId,
        polled_at: '2026-07-05T10:00:00.000Z',
        squads: [
          {
            team_id: 1,
            team_name: 'United States Army',
            squad_id: 2,
            name: 'INF',
            size: 2,
            locked: true,
            creator_name: 'LinkedPlayer',
            creator_eos_id: LINKED_EOS,
            creator_steam_id64: LINKED_STEAM,
            is_command_squad: false,
          },
          {
            team_id: 2,
            team_name: 'Russian Ground Forces',
            squad_id: 1,
            name: 'Command Squad',
            size: 1,
            locked: false,
            creator_name: 'Someone',
            creator_eos_id: null,
            creator_steam_id64: null,
            is_command_squad: true,
          },
        ],
      }),
    );

    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/roster`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      players: unknown[];
      teams: Array<{ team_id: number; name: string }>;
      squads: Array<Record<string, unknown>>;
    }>();
    expect(body.players).toHaveLength(3);
    expect(body.teams).toEqual([
      { team_id: 1, name: 'United States Army' },
      { team_id: 2, name: 'Russian Ground Forces' },
    ]);
    expect(body.squads).toEqual([
      {
        team_id: 1,
        squad_id: 2,
        name: 'INF',
        size: 2,
        locked: true,
        is_command_squad: false,
        creator_eos_id: LINKED_EOS,
      },
      {
        team_id: 2,
        squad_id: 1,
        name: 'Command Squad',
        size: 1,
        locked: false,
        is_command_squad: true,
        creator_eos_id: null,
      },
    ]);
    // Only the creator's EOS id (already on the roster rows) leaves Redis, not their name or SteamID.
    expect(JSON.stringify(body.squads)).not.toContain(LINKED_STEAM);
    expect(JSON.stringify(body.squads)).not.toContain('LinkedPlayer');
  });

  it('resolves player_id for known players and keeps EOS-only entries', async () => {
    const cookie = await loginAsOwner(h);
    const { linkedId, eosOnlyId } = await seedRosterPlayers();
    const serverId = uuidv7();
    await h.redis.set(`rcon:roster:${serverId}`, storedRoster(serverId));

    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/roster`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{
      polled_at: string;
      players: Array<{
        player_id: string | null;
        eos_id: string;
        steam_id64: string | null;
        name: string;
      }>;
      teams: unknown[];
      squads: unknown[];
    }>();

    expect(body.polled_at).toBe('2026-07-05T10:00:00.000Z');
    expect(body.players).toHaveLength(3);
    // No squads snapshot yet: the roster still comes back, metadata is just empty.
    expect(body.teams).toEqual([]);
    expect(body.squads).toEqual([]);

    const linked = body.players[0];
    expect(linked?.player_id).toBe(linkedId);
    expect(linked?.steam_id64).toBe(LINKED_STEAM);

    const eosOnly = body.players[1];
    expect(eosOnly?.player_id).toBe(eosOnlyId);
    expect(eosOnly?.steam_id64).toBeNull();
    expect(eosOnly?.name).toBe('EpicOnly');

    const stranger = body.players[2];
    expect(stranger?.player_id).toBeNull();
  });

  it('counts the unreverted moderation actions of a rostered player as violation_count', async () => {
    const cookie = await loginAsOwner(h);
    const eosId = 'dddd0123456789abcdef0123456789ab';
    const [offender] = await h.db
      .insert(players)
      .values({
        steamId64: null,
        eosId,
        canonicalName: 'Offender',
        canonicalNameNormalized: 'offender',
      })
      .returning({ id: players.id });
    await h.db.insert(moderationActions).values({
      playerId: offender?.id as string,
      actionType: 'warn',
      authorSystemLabel: 'server-roster-test',
    });
    const serverId = uuidv7();
    await h.redis.set(
      `rcon:roster:${serverId}`,
      JSON.stringify({
        server_id: serverId,
        polled_at: '2026-07-05T10:00:00.000Z',
        players: [
          {
            rcon_id: 0,
            eos_id: eosId,
            steam_id64: null,
            name: 'Offender',
            team_id: 1,
            squad_id: null,
            is_leader: false,
            role: 'USA_Rifleman_01',
            first_seen_at: '2026-07-05T09:45:00.000Z',
          },
        ],
      }),
    );

    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/roster`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{ players: Array<{ violation_count?: number }> }>();
    expect(body.players[0]?.violation_count).toBe(1);
  });

  it('attaches the creator crown from rcon:squad-crowns to the matching player', async () => {
    const cookie = await loginAsOwner(h);
    const serverId = uuidv7();
    const crown = {
      color: 'red',
      squads: [
        {
          squad_name: 'INF',
          team_id: 1,
          squad_id: 2,
          created_at: '2026-07-05T09:40:00.000Z',
          handoffs: [
            { to_name: 'Stranger', reason: 'disconnected', at: '2026-07-05T09:50:00.000Z' },
          ],
          disbanded_at: null,
          abandoned_at: '2026-07-05T09:50:00.000Z',
        },
      ],
    };
    await h.redis.set(`rcon:roster:${serverId}`, storedRoster(serverId));
    await h.redis.hset(squadCrownsKey(serverId), {
      [LINKED_EOS]: JSON.stringify(crown),
      [EOS_ONLY]: '{not json',
    });

    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/roster`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    const body = resp.json<{ players: Array<{ eos_id: string; squad_crown: unknown }> }>();
    const byEos = new Map(body.players.map((player) => [player.eos_id, player.squad_crown]));
    expect(byEos.get(LINKED_EOS)).toEqual(crown);
    expect(byEos.get(EOS_ONLY)).toBeNull();
    expect(byEos.get(UNKNOWN_EOS)).toBeNull();
  });

  it('returns squad_crown null for every player when no crowns are stored', async () => {
    const cookie = await loginAsOwner(h);
    const serverId = uuidv7();
    await h.redis.set(`rcon:roster:${serverId}`, storedRoster(serverId));
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/roster`,
      headers: { cookie },
    });
    const body = resp.json<{ players: Array<{ squad_crown: unknown }> }>();
    expect(body.players.map((player) => player.squad_crown)).toEqual([null, null, null]);
  });

  it('returns the factions of the open match, not of finished ones', async () => {
    const cookie = await loginAsOwner(h);
    const serverId = uuidv7();
    await h.db.insert(servers).values({
      id: serverId,
      displayName: 'Roster Faction Server',
      slug: `roster-faction-${serverId}`,
    });
    await h.db.insert(matches).values([
      {
        serverId,
        startedAt: new Date('2026-07-05T08:00:00.000Z'),
        endedAt: new Date('2026-07-05T09:00:00.000Z'),
        team1Faction: 'Old Faction A',
        team2Faction: 'Old Faction B',
      },
      {
        serverId,
        startedAt: new Date('2026-07-05T09:30:00.000Z'),
        team1Faction: 'Russian Ground Forces',
        team2Faction: null,
      },
    ]);
    await h.redis.set(`rcon:roster:${serverId}`, storedRoster(serverId));

    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/roster`,
      headers: { cookie },
    });
    expect(resp.statusCode).toBe(200);
    expect(resp.json<{ team_factions: unknown }>().team_factions).toEqual([
      { team_id: 1, faction: 'Russian Ground Forces' },
    ]);
  });

  it('returns no factions when every match of the server has ended', async () => {
    const cookie = await loginAsOwner(h);
    const serverId = uuidv7();
    await h.db.insert(servers).values({
      id: serverId,
      displayName: 'Roster Ended Server',
      slug: `roster-ended-${serverId}`,
    });
    await h.db.insert(matches).values({
      serverId,
      startedAt: new Date('2026-07-05T08:00:00.000Z'),
      endedAt: new Date('2026-07-05T09:00:00.000Z'),
      team1Faction: 'Old Faction A',
      team2Faction: 'Old Faction B',
    });
    await h.redis.set(`rcon:roster:${serverId}`, storedRoster(serverId));

    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${serverId}/roster`,
      headers: { cookie },
    });
    expect(resp.json<{ team_factions: unknown }>().team_factions).toEqual([]);
  });

  it('rejects an unauthenticated request', async () => {
    const resp = await h.app.inject({
      method: 'GET',
      url: `/api/v1/servers/${uuidv7()}/roster`,
    });
    expect(resp.statusCode).toBe(401);
  });
});
