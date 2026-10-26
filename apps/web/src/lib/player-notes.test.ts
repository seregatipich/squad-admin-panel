import { describe, expect, it } from 'vitest';
import type { PlayerNote } from './live-bus';
import { parseNotesPage } from './player-notes';

function note(id: string, body = 'x'): PlayerNote {
  return {
    id,
    player_id: 'p1',
    author: { id: 'a1', name: 'Admin', role_color: 'sky' },
    body,
    created_at: '2026-07-04T10:00:00.000Z',
    updated_at: null,
    edited: false,
  };
}

describe('parseNotesPage', () => {
  it('accepts a well-formed page', () => {
    const body = { items: [note('n1')], next_cursor: null, total: 1 };
    expect(parseNotesPage(body)).toEqual(body);
  });

  // Regression (#456): the page was cast with `as`.
  it('rejects a page with malformed notes, cursor or total', () => {
    expect(parseNotesPage({ items: [{ id: 'n1' }], next_cursor: null, total: 1 })).toBeNull();
    expect(parseNotesPage({ items: [], next_cursor: 5, total: 0 })).toBeNull();
    expect(parseNotesPage({ items: [], next_cursor: null, total: '0' })).toBeNull();
    expect(parseNotesPage(null)).toBeNull();
  });
});
