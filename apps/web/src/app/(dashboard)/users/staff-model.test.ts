import { describe, expect, it } from 'vitest';
import type { RoleView } from '@/lib/data/roles';
import { assigneeLabel, expiryFromInput, roleLabel, sortRoles } from './staff-model';

const role = (over: Partial<RoleView>): RoleView =>
  ({ id: 1, name: 'R', kind: 'staff', rank: 10, ...over }) as RoleView;

describe('staff-model', () => {
  it('labels an assignee by nickname, then ids', () => {
    expect(assigneeLabel({ player_id: 7, player_name: 'Ник', steam_id: '765', eos_id: null })).toBe(
      'Ник',
    );
    expect(assigneeLabel({ player_id: 7, player_name: null, steam_id: '765', eos_id: null })).toBe(
      'Steam 765',
    );
    expect(assigneeLabel({ player_id: 7, player_name: null, steam_id: null, eos_id: '0002' })).toBe(
      'EOS 0002',
    );
    expect(assigneeLabel({ player_id: 7, player_name: null, steam_id: null, eos_id: null })).toBe(
      'Игрок #7',
    );
  });

  it('labels staff roles with their rank and special roles as special', () => {
    expect(roleLabel(role({ name: 'Модератор', rank: 40 }))).toBe('Модератор · ранг 40');
    expect(roleLabel(role({ name: 'VIP', kind: 'special', rank: null }))).toBe('VIP · особая роль');
  });

  it('sorts staff by rank descending, then special roles by name', () => {
    const sorted = sortRoles([
      role({ id: 1, name: 'Б', kind: 'special', rank: null }),
      role({ id: 2, name: 'Модер', rank: 40 }),
      role({ id: 3, name: 'А', kind: 'special', rank: null }),
      role({ id: 4, name: 'Владелец', rank: 100 }),
    ]);
    expect(sorted.map((r) => r.id)).toEqual([4, 2, 3, 1]);
  });

  it('turns an empty expiry into null and a bad one into undefined', () => {
    expect(expiryFromInput('')).toBeNull();
    expect(expiryFromInput('nope')).toBeUndefined();
    expect(expiryFromInput('2030-01-02T03:04')).toBe(new Date('2030-01-02T03:04').toISOString());
  });
});
