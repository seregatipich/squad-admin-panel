import { describe, expect, it } from 'vitest';
import { nameOrIdentity, playerLabel } from './players';

describe('player name fallback', () => {
  it('uses the nickname, then the labelled SteamID64, then the labelled EOS ID, then the fallback', () => {
    expect(nameOrIdentity('Alex', '7656', 'e0e0', '—')).toBe('Alex');
    expect(nameOrIdentity(null, '76561198174742861', 'e0e0', '—')).toBe('Steam 76561198174742861');
    expect(nameOrIdentity(null, null, '00022c739dd6', '—')).toBe('EOS 00022c739dd6');
    expect(nameOrIdentity('', null, null, '—')).toBe('—');
  });

  it('gives the list the same fallback for both rows of a conflicting pair', () => {
    const base = { id: 7, last_name: null };
    expect(playerLabel({ ...base, steam_id: '76561198174742861', eos_id: null })).toBe(
      'Steam 76561198174742861',
    );
    expect(playerLabel({ ...base, steam_id: null, eos_id: '00022c739dd6' })).toBe(
      'EOS 00022c739dd6',
    );
    expect(playerLabel({ ...base, steam_id: null, eos_id: null })).toBe('#7');
  });
});
