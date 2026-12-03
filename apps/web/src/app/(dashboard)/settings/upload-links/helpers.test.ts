import { describe, expect, it } from 'vitest';
import { ENTITY_OPTIONS, uploadTokenBody } from './helpers';

describe('uploadTokenBody', () => {
  it('sends only entity_type and entity_id', () => {
    expect(uploadTokenBody({ entityType: 'player', entityId: ' 42 ' })).toEqual({
      ok: true,
      body: { entity_type: 'player', entity_id: 42 },
    });
  });

  it('refuses an empty, zero or non-numeric number with a Russian reason', () => {
    for (const entityId of ['', '0', '-3', '1.5', 'abc']) {
      const result = uploadTokenBody({ entityType: 'ban', entityId });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/Номер/);
    }
  });

  it('offers exactly the five entity types of the backend', () => {
    expect(ENTITY_OPTIONS.map((option) => option.value)).toEqual([
      'report',
      'ban',
      'note',
      'player',
      'moderation_action',
    ]);
  });
});
