import { describe, expect, it } from 'vitest';
import { parseRconPause, RCON_PAUSE_MAX_MINUTES, rconPauseKey } from '../src/rcon-pause.js';

const NOW = 1_800_000_000_000;

function stored(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    until: NOW + 30 * 60_000,
    set_at: NOW,
    by_player_id: 'player-1',
    by_name: 'Operator',
    reason: null,
    ...overrides,
  });
}

describe('rconPauseKey', () => {
  it('namespaces the key by server', () => {
    expect(rconPauseKey('abc')).toBe('rcon:pause:abc');
  });
});

describe('parseRconPause', () => {
  it('returns the pause that is in force', () => {
    expect(parseRconPause(stored(), NOW)).toMatchObject({
      until: NOW + 30 * 60_000,
      by_name: 'Operator',
    });
  });

  it('treats a missing, empty or malformed value as no pause', () => {
    expect(parseRconPause(null, NOW)).toBeNull();
    expect(parseRconPause(undefined, NOW)).toBeNull();
    expect(parseRconPause('', NOW)).toBeNull();
    expect(parseRconPause('not json', NOW)).toBeNull();
    expect(parseRconPause(JSON.stringify({ until: 'soon' }), NOW)).toBeNull();
  });

  it('treats a pause whose deadline has passed as no pause', () => {
    expect(parseRconPause(stored({ until: NOW }), NOW)).toBeNull();
    expect(parseRconPause(stored({ until: NOW - 1 }), NOW)).toBeNull();
  });

  it('clamps a hand-edited deadline to the cap', () => {
    const pause = parseRconPause(stored({ until: NOW + 24 * 3_600_000 }), NOW);
    expect(pause?.until).toBe(NOW + RCON_PAUSE_MAX_MINUTES * 60_000);
  });
});
