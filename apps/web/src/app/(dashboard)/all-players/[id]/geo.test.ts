import { describe, expect, it } from 'vitest';
import { countryCodeLabel } from './geo';

describe('countryCodeLabel', () => {
  it('upper-cases a valid alpha-2 code', () => {
    expect(countryCodeLabel('ru')).toBe('RU');
    expect(countryCodeLabel('Us')).toBe('US');
  });

  it.each([null, '', 'r', 'rus', '1a', 'я1', 'r '])('returns null for %j', (value) => {
    expect(countryCodeLabel(value)).toBeNull();
  });
});
