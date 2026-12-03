import { describe, expect, it } from 'vitest';
import { notesListPath, notesPostPath, parseNotes } from './notes';

const note = {
  id: 1,
  player_id: 42,
  body: 'Предупреждён',
  created_by_player_id: 501,
  created_by_service_account_id: null,
  created_at: '2026-07-01T10:00:00Z',
  updated_at: '2026-07-01T10:00:00Z',
};

describe('notes paths', () => {
  it('lists with a limit and posts to the bare path', () => {
    expect(notesListPath('42')).toBe('/api/v1/players/42/notes?limit=100');
    expect(notesPostPath('42')).toBe('/api/v1/players/42/notes');
  });
});

describe('parseNotes', () => {
  it('accepts Page<NoteView> and rejects the old author/total shape', () => {
    expect(parseNotes({ items: [note], next_cursor: null })).toEqual({
      items: [note],
      next_cursor: null,
    });
    expect(
      parseNotes({
        items: [{ id: 'n1', author: { id: 'a', name: 'x' }, body: 'b', created_at: '' }],
        next_cursor: null,
        total: 1,
      }),
    ).toBeNull();
    expect(parseNotes(null)).toBeNull();
  });
});
