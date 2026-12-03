import { describe, expect, it } from 'vitest';
import { collectPages, isPage, type Page } from '../src/page.js';

const isString = (v: unknown): v is string => typeof v === 'string';

describe('isPage', () => {
  it('checks items and next_cursor', () => {
    expect(isPage({ items: ['a'], next_cursor: null }, isString)).toBe(true);
    expect(isPage({ items: ['a'], next_cursor: 'c' }, isString)).toBe(true);
    expect(isPage({ items: [1], next_cursor: null }, isString)).toBe(false);
    expect(isPage({ items: [] }, isString)).toBe(false);
    expect(isPage({ items: [], next_cursor: null, total: 3 }, isString)).toBe(true);
    expect(isPage(null, isString)).toBe(false);
  });
});

describe('collectPages', () => {
  it('follows next_cursor until null', async () => {
    const pages: Record<string, Page<number>> = {
      start: { items: [1, 2], next_cursor: 'p2' },
      p2: { items: [3], next_cursor: null },
    };
    const seen: Array<string | undefined> = [];
    const all = await collectPages({
      fetchPage: async (cursor) => {
        seen.push(cursor);
        const page = pages[cursor ?? 'start'];
        if (!page) throw new Error('unexpected cursor');
        return page;
      },
    });
    expect(all).toEqual([1, 2, 3]);
    expect(seen).toEqual([undefined, 'p2']);
  });

  it('stops at maxPages', async () => {
    let calls = 0;
    await collectPages({
      fetchPage: async () => {
        calls += 1;
        return { items: [calls], next_cursor: 'again' };
      },
      maxPages: 3,
    });
    expect(calls).toBe(3);
  });
});
