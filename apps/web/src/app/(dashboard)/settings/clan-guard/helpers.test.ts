import { describe, expect, it } from 'vitest';
import { validateGracePeriod } from './helpers';

describe('validateGracePeriod', () => {
  it('accepts an in-range integer', () => {
    expect(validateGracePeriod('300')).toEqual({ ok: true, value: 300, error: null });
  });

  it('accepts the boundary values', () => {
    expect(validateGracePeriod('0').ok).toBe(true);
    expect(validateGracePeriod('3600').ok).toBe(true);
  });

  it('rejects a negative value', () => {
    const result = validateGracePeriod('-1');
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  it('rejects a value above the max', () => {
    const result = validateGracePeriod('3601');
    expect(result.ok).toBe(false);
  });

  it('rejects a non-integer', () => {
    expect(validateGracePeriod('12.5').ok).toBe(false);
  });

  it('rejects empty input', () => {
    expect(validateGracePeriod('').ok).toBe(false);
  });

  it('rejects non-numeric input', () => {
    expect(validateGracePeriod('abc').ok).toBe(false);
  });
});
