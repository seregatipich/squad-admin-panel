import { describe, expect, it } from 'vitest';
import { isDeepEqual } from './deep-equal';

describe('isDeepEqual', () => {
  it('compares primitives, treating NaN as equal to itself', () => {
    expect(isDeepEqual(1, 1)).toBe(true);
    expect(isDeepEqual('a', 'a')).toBe(true);
    expect(isDeepEqual(Number.NaN, Number.NaN)).toBe(true);
    expect(isDeepEqual(1, '1')).toBe(false);
    expect(isDeepEqual(null, undefined)).toBe(false);
    expect(isDeepEqual(null, {})).toBe(false);
    expect(isDeepEqual({}, null)).toBe(false);
  });

  it('compares nested objects and arrays structurally', () => {
    const body = () => ({ items: [{ id: 1, tags: ['a', 'b'] }], total: 1, next: null });
    expect(isDeepEqual(body(), body())).toBe(true);
    expect(isDeepEqual(body(), { ...body(), total: 2 })).toBe(false);
    expect(isDeepEqual(body(), { ...body(), items: [{ id: 1, tags: ['a'] }] })).toBe(false);
  });

  it('tells arrays from objects and honours length and key sets', () => {
    expect(isDeepEqual([], {})).toBe(false);
    expect(isDeepEqual({}, [])).toBe(false);
    expect(isDeepEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(isDeepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(isDeepEqual({ a: undefined }, { b: undefined })).toBe(false);
  });

  it('treats non-plain objects as equal only to themselves', () => {
    const date = new Date(0);
    expect(isDeepEqual(date, date)).toBe(true);
    expect(isDeepEqual(new Date(0), new Date(0))).toBe(false);
    expect(isDeepEqual(new Map(), new Map())).toBe(false);
    expect(isDeepEqual(Object.create(null), {})).toBe(true);
  });
});
