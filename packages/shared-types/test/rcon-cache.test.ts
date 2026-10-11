import { describe, expect, it } from 'vitest';
import {
  parseRconRosterCache,
  parseRconStatusCache,
  rconRosterKey,
  rconSquadsKey,
  rconStatusKey,
} from '../src/rcon-cache.js';

describe('rcon cache keys', () => {
  it('names the per-server status, roster and squads keys worker-rcon writes', () => {
    expect(rconStatusKey('srv-1')).toBe('rcon:status:srv-1');
    expect(rconRosterKey('srv-1')).toBe('rcon:roster:srv-1');
    expect(rconSquadsKey('srv-1')).toBe('rcon:squads:srv-1');
  });
});

describe('parseRconStatusCache', () => {
  it('reads the fields the writer publishes and keeps the rest', () => {
    const raw = JSON.stringify({
      state: 'connected',
      ts: '2026-10-11T12:00:00.000Z',
      player_count: 62,
      public_queue: 3,
      current_map: 'Gorodok_RAAS_v1',
      tickrate_rt: 40.5,
    });

    expect(parseRconStatusCache(raw)).toEqual({
      state: 'connected',
      ts: '2026-10-11T12:00:00.000Z',
      player_count: 62,
      public_queue: 3,
      current_map: 'Gorodok_RAAS_v1',
      tickrate_rt: 40.5,
    });
  });

  it('accepts a server that is not connected yet, with only a state', () => {
    expect(parseRconStatusCache('{"state":"connecting","backoffMs":2000}')).toMatchObject({
      state: 'connecting',
    });
    expect(parseRconStatusCache('{}')).toEqual({});
  });

  it('accepts a null player count and queue', () => {
    expect(parseRconStatusCache('{"player_count":null,"public_queue":null}')).toEqual({
      player_count: null,
      public_queue: null,
    });
  });

  it.each([
    ['a missing key', null],
    ['an undefined value', undefined],
    ['an empty value', ''],
    ['non-JSON text', '{not json'],
    ['JSON null', 'null'],
    ['a JSON array', '[]'],
    ['a JSON string', '"connected"'],
    ['a numeric state', '{"state":1}'],
    ['a string player count', '{"player_count":"62"}'],
    ['a numeric map', '{"current_map":5}'],
    ['a string queue', '{"public_queue":"3"}'],
  ])('reads %s as no status', (_name, raw) => {
    expect(parseRconStatusCache(raw)).toBeNull();
  });
});

describe('parseRconRosterCache', () => {
  it('reads the player identities of a roster blob', () => {
    const raw = JSON.stringify({
      server_id: 'srv-1',
      polled_at: '2026-10-11T12:00:00.000Z',
      players: [
        { rcon_id: 1, eos_id: 'a'.repeat(32), steam_id64: '76561198000000001', name: 'A' },
        { rcon_id: 2, eos_id: 'b'.repeat(32), steam_id64: null, name: 'B' },
      ],
    });

    const roster = parseRconRosterCache(raw);

    expect(roster?.players?.map((player) => player.steam_id64)).toEqual([
      '76561198000000001',
      null,
    ]);
  });

  it('accepts a blob without players', () => {
    expect(parseRconRosterCache('{}')).toEqual({});
  });

  it.each([
    ['a missing key', null],
    ['non-JSON text', '{not json'],
    ['a JSON array', '[]'],
    ['players that are not a list', '{"players":{}}'],
    ['a player that is not an object', '{"players":[null]}'],
    ['a numeric steam id', '{"players":[{"steam_id64":76561198000000001}]}'],
  ])('reads %s as no roster', (_name, raw) => {
    expect(parseRconRosterCache(raw)).toBeNull();
  });
});
