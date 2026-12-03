import { describe, expect, it } from 'vitest';
import type { ServerStateResponse } from '@/lib/data/servers';

import { loadServerRows, seedingOf } from './server-rows';

const item = (id: string, observed_state: string) => ({
  id,
  name: id,
  observed_state,
  desired_state: 'running',
  slot: 1,
  ports: { game: 1, query: 2, beacon: 3, rcon: 4 },
  seed_live_at: 60,
  memory_max_mb: 8192,
  build_id: null,
});
const state = {
  info: {
    layer: 'L',
    players: 30,
    max_players: 80,
    public_queue: 0,
    reserved_queue: 0,
    play_time_s: 0,
  },
  teams: [],
};

describe('loadServerRows', () => {
  it('reads state only for running servers and survives a failed read', async () => {
    const reads: string[] = [];
    const rows = await loadServerRows(
      { items: [item('a', 'running'), item('b', 'stopped'), item('c', 'running'), { bad: 1 }] },
      async (id) => {
        reads.push(id);
        if (id === 'c') throw new Error('500');
        return state as unknown as ServerStateResponse;
      },
    );
    expect(reads).toEqual(['a', 'c']);
    expect(rows.map((row) => [row.id, row.live?.players ?? null])).toEqual([
      ['a', 30],
      ['b', null],
      ['c', null],
    ]);
  });
});

describe('seedingOf', () => {
  it('reports progress below seed_live_at and nothing once live', () => {
    const live = {
      layer: '',
      next_layer: null,
      players: 30,
      max_players: 80,
      public_queue: 0,
      reserved_queue: 0,
      play_time_s: 0,
      stale: false,
      teams: [],
    };
    expect(seedingOf({ live, seed_live_at: 60 })).toEqual({ current: 30, liveAt: 60, pct: 50 });
    expect(seedingOf({ live: { ...live, players: 60 }, seed_live_at: 60 })).toBeNull();
    expect(seedingOf({ live: null, seed_live_at: 60 })).toBeNull();
  });
});
