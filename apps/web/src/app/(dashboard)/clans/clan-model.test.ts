import { describe, expect, it } from 'vitest';
import {
  fromDateTimeInput,
  memberLabel,
  priorityBadge,
  sourceLabel,
  toDateTimeInput,
} from './clan-model';

describe('clan-model', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');

  it('shows an active, an expired and no priority', () => {
    expect(priorityBadge({ priority_expires_at: '2027-01-01T00:00:00Z' }, now)?.tone).toBe('good');
    expect(priorityBadge({ priority_expires_at: '2026-01-01T00:00:00Z' }, now)).toEqual({
      tone: 'neutral',
      label: 'Приоритет истёк',
    });
    expect(priorityBadge({ priority_expires_at: null }, now)).toBeNull();
  });

  it('round-trips a datetime-local value', () => {
    const iso = fromDateTimeInput('2030-05-06T07:08');
    expect(iso).toBe(new Date('2030-05-06T07:08').toISOString());
    expect(toDateTimeInput(iso ?? null)).toBe('2030-05-06T07:08');
    expect(fromDateTimeInput('')).toBeNull();
    expect(fromDateTimeInput('x')).toBeUndefined();
    expect(toDateTimeInput(null)).toBe('');
  });

  it('labels sources and members', () => {
    expect(sourceLabel('rnsquadjs')).toBe('RNSquadJS');
    expect(sourceLabel('other')).toBe('other');
    expect(memberLabel({ player_id: 3, name: null, steam_id: null, eos_id: 'eos' })).toBe(
      'EOS eos',
    );
    expect(memberLabel({ player_id: 3, name: null, steam_id: null, eos_id: null })).toBe(
      'Игрок #3',
    );
  });
});
