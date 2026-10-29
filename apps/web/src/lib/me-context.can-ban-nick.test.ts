import { describe, expect, it } from 'vitest';
import { canBanNick } from './me-context';

describe('canBanNick', () => {
  it('is false before /me answers', () => {
    expect(canBanNick(null)).toBe(false);
  });

  it.each([
    { squad: ['ban'], keys: ['mod:ban_perm'], allowed: true },
    { squad: ['ban'], keys: ['mod:ban_temp'], allowed: false },
    { squad: ['kick'], keys: ['mod:ban_perm'], allowed: false },
    { squad: [], keys: [], allowed: false },
  ])(
    'needs Squad ban and mod:ban_perm: squad $squad, keys $keys -> $allowed',
    ({ squad, keys, allowed }) => {
      expect(canBanNick({ squad_permissions: squad, permissions: keys })).toBe(allowed);
    },
  );

  it('is false for an answer without squad_permissions', () => {
    const me = { permissions: ['mod:ban_perm'] } as unknown as Parameters<typeof canBanNick>[0];

    expect(canBanNick(me)).toBe(false);
  });
});
