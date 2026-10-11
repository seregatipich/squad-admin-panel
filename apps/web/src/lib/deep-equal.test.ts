import { describe, expect, it } from 'vitest';
import { isDeepEqual, shareEqualParts } from './deep-equal';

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

describe('shareEqualParts', () => {
  it('returns the previous value itself when nothing differs', () => {
    const previous = { items: [{ id: 1, tags: ['a'] }], total: 1 };
    expect(shareEqualParts(previous, structuredClone(previous))).toBe(previous);
  });

  it('keeps the identity of unchanged entries when one is prepended', () => {
    const previous = [
      { id: 'b', name: 'second' },
      { id: 'c', name: 'third' },
    ];
    const next = [{ id: 'a', name: 'first' }, ...structuredClone(previous)];

    const shared = shareEqualParts(previous, next);

    expect(shared).toHaveLength(3);
    expect(shared[0]).toBe(next[0]);
    expect(shared[1]).toBe(previous[0]);
    expect(shared[2]).toBe(previous[1]);
  });

  it('keeps unchanged entries and replaces only the one whose content changed', () => {
    const previous = {
      items: [
        { id: 1, status: 'running' },
        { id: 2, status: 'stopped' },
      ],
      total: 2,
    };
    const next = structuredClone(previous);
    next.items[1] = { id: 2, status: 'running' };

    const shared = shareEqualParts(previous, next);

    expect(shared).not.toBe(previous);
    expect(shared.items[0]).toBe(previous.items[0]);
    expect(shared.items[1]).toEqual({ id: 2, status: 'running' });
    expect(shared.items[1]).not.toBe(previous.items[1]);
  });

  it('shares nested parts of objects without an id by position', () => {
    const previous = { meta: { page: 1 }, rows: [[1, 2], [3]] };
    const next = {
      meta: { page: 1 },
      rows: [
        [1, 2],
        [3, 4],
      ],
    };

    const shared = shareEqualParts(previous, next);

    expect(shared.meta).toBe(previous.meta);
    expect(shared.rows[0]).toBe(previous.rows[0]);
    expect(shared.rows[1]).toEqual([3, 4]);
  });

  it('returns the new value for different shapes and primitives', () => {
    expect(shareEqualParts({ a: 1 }, [1])).toEqual([1]);
    expect(shareEqualParts(undefined, { a: 1 })).toEqual({ a: 1 });
    expect(shareEqualParts('x', 'y')).toBe('y');
    expect(shareEqualParts({ a: 1 }, { b: 1 })).toEqual({ b: 1 });
  });

  it('does not mutate its inputs', () => {
    const previous = [{ id: 1, v: 1 }];
    const next = [{ id: 1, v: 2 }];
    shareEqualParts(previous, next);
    expect(previous).toEqual([{ id: 1, v: 1 }]);
    expect(next).toEqual([{ id: 1, v: 2 }]);
  });
});
