import { describe, expect, it } from 'vitest';
import { ACTIVITY_FILTERS, HEALTH_LABEL, pluralize } from './shared';

describe('pluralize', () => {
  const word = (n: number) => pluralize(n, 'сервер', 'сервера', 'серверов');

  it.each([
    [1, 'сервер'],
    [21, 'сервер'],
    [101, 'сервер'],
    [2, 'сервера'],
    [4, 'сервера'],
    [22, 'сервера'],
    [0, 'серверов'],
    [5, 'серверов'],
    [11, 'серверов'],
    [12, 'серверов'],
    [14, 'серверов'],
    [111, 'серверов'],
    [112, 'серверов'],
    [25, 'серверов'],
  ])('picks the form for %i', (n, expected) => {
    expect(word(n)).toBe(expected);
  });

  it('uses the absolute value for negative numbers', () => {
    expect(word(-1)).toBe('сервер');
    expect(word(-3)).toBe('сервера');
  });
});

describe('dashboard constants', () => {
  it('labels every health level in Russian', () => {
    expect(Object.keys(HEALTH_LABEL).sort()).toEqual(['critical', 'healthy', 'unknown', 'warning']);
  });

  it('starts the activity filters with «all»', () => {
    expect(ACTIVITY_FILTERS[0]).toBe('all');
  });
});
