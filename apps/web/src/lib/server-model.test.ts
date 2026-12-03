import { describe, expect, it } from 'vitest';
import type { ServerStateResponse } from './data/servers';

import { aliasServerBody, statusOfObservedState, toServerLive } from './server-model';

const ROW = {
  id: '0b6c0d8e-0000-4000-8000-000000000001',
  name: 'Narva #1',
  observed_state: 'crashed',
};

describe('aliasServerBody', () => {
  it('adds display_name and status to the rows of GET /servers', () => {
    const body = aliasServerBody('/api/v1/servers?limit=50', {
      items: [ROW],
      next_cursor: null,
    }) as {
      items: Record<string, unknown>[];
    };
    expect(body.items[0]).toMatchObject({
      name: 'Narva #1',
      display_name: 'Narva #1',
      status: 'failed',
    });
  });

  it('aliases one server row, not its sub-resources, and leaves other paths alone', () => {
    expect(aliasServerBody(`/api/v1/servers/${ROW.id}`, ROW)).toMatchObject({
      display_name: 'Narva #1',
    });
    const state = { server_id: ROW.id, info: null };
    expect(aliasServerBody(`/api/v1/servers/${ROW.id}/state`, state)).toBe(state);
    const other = { items: [ROW] };
    expect(aliasServerBody('/api/v1/clans', other)).toBe(other);
  });

  it('keeps an existing display_name', () => {
    const body = aliasServerBody('/api/v1/servers', { items: [{ ...ROW, display_name: 'X' }] }) as {
      items: { display_name: string }[];
    };
    expect(body.items[0]?.display_name).toBe('X');
  });
});

describe('toServerLive', () => {
  it('reads the info and teams of a state snapshot', () => {
    const state: ServerStateResponse = {
      server_id: 's',
      at: null,
      stale: true,
      last_event_id: null,
      match_id: null,
      info: {
        name: 'Garnison',
        layer: 'Narva_RAAS_v1',
        players: 3,
        max_players: 80,
        public_queue: 1,
        reserved_queue: 0,
        play_time_s: 9,
      },
      teams: [{ team_id: 1, faction: 'USA', tickets: 100 }],
      squads: [],
      players: [],
    };
    expect(toServerLive(state)).toMatchObject({
      layer: 'Narva_RAAS_v1',
      players: 3,
      stale: true,
      teams: [{ team_id: 1, faction: 'USA' }],
    });
    expect(toServerLive({ ...state, info: null })).toBeNull();
  });

  it('maps observed states onto the badge vocabulary', () => {
    expect(statusOfObservedState('crashed')).toBe('failed');
    expect(statusOfObservedState('running')).toBe('running');
  });
});
