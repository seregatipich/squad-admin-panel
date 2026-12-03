import { describe, expect, it } from 'vitest';
import { fromDateTimeInput, isExpired, playerLabel, serverLabel } from './whitelist-model';

const row = { player_id: 7, player_name: null as string | null, steam_id: null as string | null };

describe('whitelist model', () => {
  it('labels a player by nickname, then SteamID, then number', () => {
    expect(playerLabel({ ...row, player_name: 'Ivan', steam_id: '765' } as never)).toBe('Ivan');
    expect(playerLabel({ ...row, steam_id: '765' } as never)).toBe('Steam 765');
    expect(playerLabel({ ...row, eos_id: '0002' } as never)).toBe('EOS 0002');
    expect(playerLabel(row as never)).toBe('Игрок #7');
  });

  it('labels global rows and unknown servers', () => {
    const names = new Map([['s-1', 'Север']]);
    expect(serverLabel(null, names)).toBe('Все серверы');
    expect(serverLabel('s-1', names)).toBe('Север');
    expect(serverLabel('s-2', names)).toBe('s-2');
  });

  it('reads datetime-local values', () => {
    expect(fromDateTimeInput('')).toBeNull();
    expect(fromDateTimeInput('nope')).toBeUndefined();
    expect(fromDateTimeInput('2099-01-02T03:04')).toBe(new Date('2099-01-02T03:04').toISOString());
  });

  it('tells an expired grant', () => {
    expect(isExpired(null, 0)).toBe(false);
    expect(isExpired('2000-01-01T00:00:00Z', Date.now())).toBe(true);
    expect(isExpired('2999-01-01T00:00:00Z', Date.now())).toBe(false);
  });
});
