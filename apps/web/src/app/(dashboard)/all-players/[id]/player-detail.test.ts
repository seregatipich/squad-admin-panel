import { describe, expect, it } from 'vitest';
import { PLAYER_ROLE_TTL_MS, playerRolePath } from './player-detail';

describe('player-detail', () => {
  it('builds the per-player role path', () => {
    expect(playerRolePath('abc-123')).toBe('/api/v1/players/abc-123/role');
  });

  it('keeps the shared role read short-lived, below the read cache default', () => {
    expect(PLAYER_ROLE_TTL_MS).toBeGreaterThan(0);
    expect(PLAYER_ROLE_TTL_MS).toBeLessThan(30_000);
  });
});
