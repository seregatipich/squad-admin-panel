import { describe, expect, it } from 'vitest';
import { initials, roleKindLabel, roleScope } from './profile-model';

describe('initials', () => {
  it.each([
    ['[ГРН] Krovlin', 'K'],
    ['Сергей Кровлин', 'СК'],
    ['ivan petrov sidorov', 'IP'],
    ['76561198000000042', '#'],
    ['#42', '#'],
    ['', '#'],
  ])('%s → %s', (name, expected) => {
    expect(initials(name)).toBe(expected);
  });
});

describe('roles', () => {
  it('names the scope and the kind', () => {
    expect(roleScope({ server_id: null })).toBe('Все серверы');
    expect(roleScope({ server_id: '0193f1a2-0000-7000-8000-00000000000a' })).toBe(
      'Сервер 0193f1a2…',
    );
    expect(roleKindLabel({ role_kind: 'special' })).toBe('Особая роль');
    expect(roleKindLabel({ role_kind: 'staff' })).toBe('Состав');
  });
});
