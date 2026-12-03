import { describe, expect, it } from 'vitest';
import { isEosId, isPlayerRef, isSteamId, parsePlayerId, playerHref } from './ids';

describe('parsePlayerId', () => {
  it('accepts a positive decimal players.id', () => {
    expect(parsePlayerId('1002')).toBe(1002);
    expect(parsePlayerId('9007199254740991')).toBe(9007199254740991);
  });

  it.each([
    '',
    '0',
    '-1',
    '01',
    '1.5',
    '1e3',
    '..%2F',
    'abc',
    '9007199254740993',
    '76561198000733103',
  ])('refuses %j', (raw) => {
    expect(parsePlayerId(raw)).toBeNull();
  });

  it('treats null and undefined as absent', () => {
    expect(parsePlayerId(null)).toBeNull();
    expect(parsePlayerId(undefined)).toBeNull();
  });
});

describe('player references', () => {
  it('recognises SteamID64 and EOS ID', () => {
    expect(isSteamId('76561198000733103')).toBe(true);
    expect(isSteamId('1002')).toBe(false);
    expect(isEosId('9e3779b19e3779b19e3779b19e3779b1')).toBe(true);
    expect(isEosId('nickname')).toBe(false);
  });

  it('accepts what the backend resolves, refuses nicknames', () => {
    expect(isPlayerRef('1002')).toBe(true);
    expect(isPlayerRef('76561198000733103')).toBe(true);
    expect(isPlayerRef('9e3779b19e3779b19e3779b19e3779b1')).toBe(true);
    expect(isPlayerRef('Медведь')).toBe(false);
  });

  it('links a profile by numeric id', () => {
    expect(playerHref(1002)).toBe('/all-players/1002');
  });
});
