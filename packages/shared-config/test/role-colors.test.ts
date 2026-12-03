import { describe, expect, it } from 'vitest';
import { ROLE_COLORS } from '../src/role-colors.js';

describe('ROLE_COLORS', () => {
  it('has exactly 16 colors', () => {
    expect(ROLE_COLORS.length).toBe(16);
  });

  it('all entries are unique', () => {
    expect(new Set(ROLE_COLORS).size).toBe(ROLE_COLORS.length);
  });
});
