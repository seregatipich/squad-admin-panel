import { describe, expect, it } from 'vitest';
import { parseWholeNumber } from './form-numbers';

describe('parseWholeNumber', () => {
  it('parses a whole number inside the range', () => {
    expect(parseWholeNumber('7787', 'Игровой порт', 1024, 65535)).toEqual({
      ok: true,
      value: 7787,
    });
    expect(parseWholeNumber(' 100 ', 'Максимум игроков', 1, 100)).toEqual({
      ok: true,
      value: 100,
    });
  });

  it('refuses an empty field instead of sending 0', () => {
    expect(parseWholeNumber('', 'Игровой порт', 1024, 65535)).toEqual({
      ok: false,
      message: '«Игровой порт»: поле не заполнено.',
    });
    expect(parseWholeNumber('   ', 'Игровой порт', 1024, 65535).ok).toBe(false);
  });

  it('refuses out-of-range and non-integer input with a Russian message', () => {
    for (const raw of ['0', '1023', '65536', '12.5', '-1', '1e3', 'abc']) {
      expect(parseWholeNumber(raw, 'Порт', 1024, 65535)).toEqual({
        ok: false,
        message: '«Порт»: введите целое число от 1024 до 65535.',
      });
    }
  });
});
