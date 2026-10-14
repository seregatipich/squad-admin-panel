import { describe, expect, it } from 'vitest';
import { quickAbilities } from './quick-abilities';

describe('quickAbilities', () => {
  it('grants nothing without mod permissions', () => {
    expect(quickAbilities([])).toEqual({ warn: false, kick: false, ban: false });
    expect(quickAbilities(['player:view'])).toEqual({ warn: false, kick: false, ban: false });
  });

  it('maps each mod key to its own action', () => {
    expect(quickAbilities(['mod:warn'])).toEqual({ warn: true, kick: false, ban: false });
    expect(quickAbilities(['mod:kick'])).toEqual({ warn: false, kick: true, ban: false });
  });

  it('allows a ban with either the temporary or the permanent permission', () => {
    expect(quickAbilities(['mod:ban_temp']).ban).toBe(true);
    expect(quickAbilities(['mod:ban_perm']).ban).toBe(true);
  });
});
