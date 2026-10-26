import { describe, expect, it } from 'vitest';
import {
  buildChatQuery,
  type ChatFilters,
  EMPTY_CHAT_FILTERS,
  parseChatPage,
  scopeLabel,
} from './chat-history';

const PLAYER = 'b1e2c3d4-0000-0000-0000-000000000001';

function filters(overrides: Partial<ChatFilters> = {}): ChatFilters {
  return { ...EMPTY_CHAT_FILTERS, ...overrides };
}

function parse(qs: string): URLSearchParams {
  return new URLSearchParams(qs.startsWith('?') ? qs.slice(1) : qs);
}

describe('buildChatQuery', () => {
  it('always pins playerId and a default limit with no filters', () => {
    const params = parse(buildChatQuery(PLAYER, filters()));
    expect(params.get('playerId')).toBe(PLAYER);
    expect(params.get('limit')).toBe('50');
    expect(params.has('serverId')).toBe(false);
    expect(params.has('cursor')).toBe(false);
  });

  it('serializes every active filter', () => {
    const params = parse(
      buildChatQuery(
        PLAYER,
        filters({
          serverId: 'srv-2',
          scope: 'admin',
          source: 'panel',
          text: '  flank  ',
          from: '2026-07-01',
          to: '2026-07-02',
        }),
      ),
    );
    expect(params.get('serverId')).toBe('srv-2');
    expect(params.get('scope')).toBe('admin');
    expect(params.get('source')).toBe('panel');
    expect(params.get('text')).toBe('flank');
    expect(params.get('from')).toBe(new Date(2026, 6, 1, 0, 0, 0, 0).toISOString());
    expect(params.get('to')).toBe(new Date(2026, 6, 2, 23, 59, 59, 999).toISOString());
  });

  it('omits whitespace-only text', () => {
    const params = parse(buildChatQuery(PLAYER, filters({ text: '   ' })));
    expect(params.has('text')).toBe(false);
  });

  it('appends the cursor for keyset paging', () => {
    const params = parse(buildChatQuery(PLAYER, filters(), 'CURSOR==', 25));
    expect(params.get('cursor')).toBe('CURSOR==');
    expect(params.get('limit')).toBe('25');
  });
});

describe('labels and formatting', () => {
  it('maps a scope to its Russian label with a passthrough fallback', () => {
    expect(scopeLabel('admin')).toBe('Админ');
    expect(scopeLabel('unknown')).toBe('unknown');
  });
});

describe('response parsers (#438)', () => {
  it('parseChatPage accepts a well-formed page and rejects other shapes', () => {
    expect(parseChatPage({ items: [], next_cursor: null })).toEqual({
      items: [],
      next_cursor: null,
    });
    expect(parseChatPage({ items: [], next_cursor: 'c' })?.next_cursor).toBe('c');
    expect(parseChatPage({ items: {}, next_cursor: null })).toBeNull();
    expect(parseChatPage({ items: [], next_cursor: 4 })).toBeNull();
    expect(parseChatPage(null)).toBeNull();
  });
});
