import type { SquadCrown } from '@squad/shared-types';
import { describe, expect, it } from 'vitest';
import {
  buildRosterResponse,
  buildSquadMeta,
  collectRosterLookups,
  parseStoredCrowns,
  parseStoredRoster,
  parseStoredSquads,
  type StoredRoster,
  type StoredRosterEntry,
  type StoredSquadEntry,
  type StoredSquads,
} from '../src/lib/roster.js';

const LINKED_EOS = 'aaaa0123456789abcdef0123456789ab';
const EOS_ONLY = 'bbbb0123456789abcdef0123456789ab';
const UNKNOWN_EOS = 'cccc0123456789abcdef0123456789ab';
const LINKED_STEAM = '76561198012345678';

const CROWN: SquadCrown = {
  color: 'grey',
  squads: [
    {
      squad_name: 'INF',
      team_id: 1,
      squad_id: 2,
      created_at: '2026-07-05T09:40:00.000Z',
      handoffs: [{ to_name: 'Stranger', reason: 'passed', at: '2026-07-05T09:50:00.000Z' }],
      disbanded_at: null,
      abandoned_at: null,
    },
  ],
};

function entry(overrides: Partial<StoredRosterEntry>): StoredRosterEntry {
  return {
    rcon_id: 0,
    eos_id: LINKED_EOS,
    steam_id64: LINKED_STEAM,
    name: 'Alpha',
    team_id: 1,
    squad_id: 2,
    is_leader: true,
    role: 'USA_Rifleman_01',
    first_seen_at: '2026-07-05T09:45:00.000Z',
    ...overrides,
  };
}

function storedRoster(entries: StoredRosterEntry[]): StoredRoster {
  return { server_id: 'srv', polled_at: '2026-07-05T10:00:00.000Z', players: entries };
}

function squad(overrides: Partial<StoredSquadEntry>): StoredSquadEntry {
  return {
    team_id: 1,
    team_name: 'United States Army',
    squad_id: 2,
    name: 'INF',
    size: 9,
    locked: false,
    creator_name: 'Alpha',
    creator_eos_id: LINKED_EOS,
    creator_steam_id64: LINKED_STEAM,
    is_command_squad: false,
    ...overrides,
  };
}

function storedSquads(entries: StoredSquadEntry[]): StoredSquads {
  return { server_id: 'srv', polled_at: '2026-07-05T10:00:00.000Z', squads: entries };
}

describe('parseStoredRoster', () => {
  it('returns null for a missing key', () => {
    expect(parseStoredRoster(null)).toBeNull();
  });

  it('returns null for malformed JSON', () => {
    expect(parseStoredRoster('{not json')).toBeNull();
  });

  it('parses a stored roster payload', () => {
    const parsed = parseStoredRoster(JSON.stringify(storedRoster([entry({})])));
    expect(parsed?.players).toHaveLength(1);
  });

  it.each([
    ['an object without players', '{"polled_at":"2026-01-01T00:00:00Z"}'],
    ['a non-array players field', '{"players":{"0":{}}}'],
    ['a JSON null', 'null'],
  ])('returns null for %s instead of a shape that crashes the route (#66)', (_label, raw) => {
    expect(parseStoredRoster(raw)).toBeNull();
  });

  // A bare `JSON.parse(raw) as StoredRoster` accepted any shape: a snapshot missing `players` or with a
  // non-numeric steam_id64 would 500 (the route reads `stored.players.length`, collectRosterLookups calls
  // `BigInt(steam_id64)`) instead of degrading to an empty roster.
  it('returns null when players is missing', () => {
    expect(parseStoredRoster(JSON.stringify({ server_id: 'srv' }))).toBeNull();
  });

  it('returns null when steam_id64 is not a numeric string', () => {
    const parsed = parseStoredRoster(
      JSON.stringify(storedRoster([entry({ steam_id64: 'not-a-steamid' })])),
    );
    expect(parsed).toBeNull();
  });
});

describe('parseStoredSquads', () => {
  it('returns null for a missing key, malformed JSON, or a payload without squads', () => {
    expect(parseStoredSquads(null)).toBeNull();
    expect(parseStoredSquads('{not json')).toBeNull();
    expect(parseStoredSquads(JSON.stringify({ server_id: 'srv' }))).toBeNull();
  });

  it('parses the worker snapshot', () => {
    const parsed = parseStoredSquads(JSON.stringify(storedSquads([squad({})])));
    expect(parsed?.squads).toHaveLength(1);
  });

  it('skips rows without numeric ids instead of failing the whole roster', () => {
    const broken = storedSquads([
      { ...squad({}), team_id: 'x' as unknown as number },
      squad({ squad_id: 3 }),
    ]);
    const parsed = parseStoredSquads(JSON.stringify(broken));
    expect(parsed?.squads.map((row) => row.squad_id)).toEqual([3]);
  });
});

describe('buildSquadMeta', () => {
  it('returns empty lists without a snapshot', () => {
    expect(buildSquadMeta(null)).toEqual({ teams: [], squads: [] });
  });

  it('names each team once, orders teams by id, and keeps only the creator EOS id', () => {
    const meta = buildSquadMeta(
      storedSquads([
        squad({ team_id: 2, team_name: 'Russian Ground Forces', squad_id: 1, name: 'БМП' }),
        squad({ team_id: 1, squad_id: 1, name: 'Command Squad', size: 2, is_command_squad: true }),
        squad({ team_id: 1, squad_id: 2, name: 'INF', locked: true }),
      ]),
    );
    expect(meta.teams).toEqual([
      { team_id: 1, name: 'United States Army' },
      { team_id: 2, name: 'Russian Ground Forces' },
    ]);
    expect(meta.squads).toEqual([
      {
        team_id: 2,
        squad_id: 1,
        name: 'БМП',
        size: 9,
        locked: false,
        is_command_squad: false,
        creator_eos_id: LINKED_EOS,
      },
      {
        team_id: 1,
        squad_id: 1,
        name: 'Command Squad',
        size: 2,
        locked: false,
        is_command_squad: true,
        creator_eos_id: LINKED_EOS,
      },
      {
        team_id: 1,
        squad_id: 2,
        name: 'INF',
        size: 9,
        locked: true,
        is_command_squad: false,
        creator_eos_id: LINKED_EOS,
      },
    ]);
    for (const row of meta.squads) {
      expect(row).not.toHaveProperty('creator_name');
      expect(row).not.toHaveProperty('creator_steam_id64');
    }
  });
});

describe('parseStoredCrowns', () => {
  it('returns an empty map without a hash', () => {
    expect(parseStoredCrowns(null).size).toBe(0);
    expect(parseStoredCrowns({}).size).toBe(0);
  });

  it('keeps valid fields and drops malformed ones', () => {
    const crowns = parseStoredCrowns({
      [LINKED_EOS]: JSON.stringify(CROWN),
      [EOS_ONLY]: '{not json',
      [UNKNOWN_EOS]: JSON.stringify({ color: 'gold', squads: [] }),
    });
    expect([...crowns.keys()]).toEqual([LINKED_EOS]);
    expect(crowns.get(LINKED_EOS)).toEqual(CROWN);
  });
});

describe('collectRosterLookups', () => {
  it('collects EOS ids and only non-null steam ids', () => {
    const { eosIds, steamIds } = collectRosterLookups([
      entry({ eos_id: LINKED_EOS, steam_id64: LINKED_STEAM }),
      entry({ eos_id: EOS_ONLY, steam_id64: null }),
    ]);
    expect(eosIds).toEqual([LINKED_EOS, EOS_ONLY]);
    expect(steamIds).toEqual([BigInt(LINKED_STEAM)]);
  });

  it('skips a malformed steam_id64 instead of throwing from BigInt (#66)', () => {
    const { steamIds } = collectRosterLookups([
      entry({ eos_id: LINKED_EOS, steam_id64: 'not-a-number' }),
      entry({ eos_id: EOS_ONLY, steam_id64: '12' }),
      entry({ eos_id: UNKNOWN_EOS, steam_id64: LINKED_STEAM }),
    ]);
    expect(steamIds).toEqual([BigInt(LINKED_STEAM)]);
  });
});

describe('buildRosterResponse', () => {
  it('passes the open match factions through on every branch', () => {
    const factions = [{ team_id: 1, faction: 'Russian Ground Forces' }];
    expect(buildRosterResponse(null, [], null, new Map(), factions).team_factions).toEqual(
      factions,
    );
    expect(
      buildRosterResponse(storedRoster([]), [], null, new Map(), factions).team_factions,
    ).toEqual(factions);
    expect(
      buildRosterResponse(storedRoster([entry({})]), [], null, new Map(), factions).team_factions,
    ).toEqual(factions);
  });

  it('returns an empty roster for a null store', () => {
    expect(buildRosterResponse(null, [])).toEqual({
      polled_at: null,
      players: [],
      teams: [],
      squads: [],
      team_factions: [],
    });
  });

  it('returns polled_at with an empty player list', () => {
    expect(buildRosterResponse(storedRoster([]), [])).toEqual({
      polled_at: '2026-07-05T10:00:00.000Z',
      players: [],
      teams: [],
      squads: [],
      team_factions: [],
    });
  });

  it('attaches team and squad metadata from the squads snapshot', () => {
    const response = buildRosterResponse(
      storedRoster([entry({})]),
      [],
      storedSquads([squad({ locked: true })]),
    );
    expect(response.teams).toEqual([{ team_id: 1, name: 'United States Army' }]);
    expect(response.squads).toEqual([
      {
        team_id: 1,
        squad_id: 2,
        name: 'INF',
        size: 9,
        locked: true,
        is_command_squad: false,
        creator_eos_id: LINKED_EOS,
      },
    ]);
    expect(response.players).toHaveLength(1);
  });

  it('keeps the squad metadata even when the player snapshot is gone', () => {
    // The two keys expire independently; a stale players key must not hide
    // the squads that are still known, and vice versa.
    const response = buildRosterResponse(null, [], storedSquads([squad({})]));
    expect(response.players).toEqual([]);
    expect(response.squads).toHaveLength(1);
  });

  it('resolves player_id by EOS and preserves EOS-only entries', () => {
    const stored = storedRoster([
      entry({ eos_id: LINKED_EOS, steam_id64: LINKED_STEAM, name: 'Linked' }),
      entry({ eos_id: EOS_ONLY, steam_id64: null, name: 'EpicOnly', squad_id: null }),
      entry({ eos_id: UNKNOWN_EOS, steam_id64: '76561198099999999', name: 'Stranger' }),
    ]);
    const response = buildRosterResponse(stored, [
      { id: 'player-linked', eosId: LINKED_EOS, steamId64: BigInt(LINKED_STEAM) },
      { id: 'player-eos-only', eosId: EOS_ONLY, steamId64: null },
    ]);

    expect(response.players[0]?.player_id).toBe('player-linked');
    expect(response.players[1]?.player_id).toBe('player-eos-only');
    expect(response.players[1]?.steam_id64).toBeNull();
    expect(response.players[1]?.squad_id).toBeNull();
    expect(response.players[2]?.player_id).toBeNull();
  });

  it('falls back to a steam match when EOS is not linked', () => {
    const stored = storedRoster([entry({ eos_id: UNKNOWN_EOS, steam_id64: LINKED_STEAM })]);
    const response = buildRosterResponse(stored, [
      {
        id: 'by-steam',
        eosId: 'someothereosffffffffffffffffffff',
        steamId64: BigInt(LINKED_STEAM),
      },
    ]);
    expect(response.players[0]?.player_id).toBe('by-steam');
  });

  it("attaches each player's crown by EOS id and null to everyone else", () => {
    const stored = storedRoster([
      entry({ eos_id: LINKED_EOS }),
      entry({ eos_id: EOS_ONLY, steam_id64: null }),
    ]);
    const response = buildRosterResponse(stored, [], null, new Map([[LINKED_EOS, CROWN]]));
    expect(response.players[0]?.squad_crown).toEqual(CROWN);
    expect(response.players[1]?.squad_crown).toBeNull();
  });

  it('defaults every crown to null', () => {
    expect(buildRosterResponse(storedRoster([entry({})]), []).players[0]?.squad_crown).toBeNull();
  });

  it('carries played seconds from the matched identity and null for unmatched players', () => {
    const stored = storedRoster([
      entry({ eos_id: LINKED_EOS }),
      entry({ eos_id: EOS_ONLY, steam_id64: null }),
    ]);
    const response = buildRosterResponse(stored, [
      { id: 'linked', eosId: LINKED_EOS, steamId64: null, playedSeconds: 7200 },
    ]);
    expect(response.players[0]?.played_seconds).toBe(7200);
    expect(response.players[1]?.played_seconds).toBeNull();
  });
});
