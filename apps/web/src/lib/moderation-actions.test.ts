import { describe, expect, it } from 'vitest';

import { moderationActionLabel } from './moderation-actions';

describe('moderationActionLabel', () => {
  it('translates the panel-issued action types', () => {
    expect(moderationActionLabel('warn')).toBe('Предупреждение');
    expect(moderationActionLabel('kick')).toBe('Кик');
    expect(moderationActionLabel('ban')).toBe('Бан');
    expect(moderationActionLabel('unban')).toBe('Разбан');
  });

  it('translates the worker-issued action types', () => {
    expect(moderationActionLabel('name_kick')).toBe('Кик за ник');
    expect(moderationActionLabel('external_ban_kick')).toBe('Кик по внешнему бану');
    expect(moderationActionLabel('external_ban.local_ban')).toBe('Локальный бан по внешнему');
    expect(moderationActionLabel('clan_tag_protection')).toBe('Защита клан-тега');
  });

  it('translates the rule-ban types (BANIP-1)', () => {
    expect(moderationActionLabel('name_ban')).toBe('Бан ника');
    expect(moderationActionLabel('ip_ban')).toBe('Бан IP');
    expect(moderationActionLabel('ip_kick')).toBe('Кик по IP');
  });

  it('falls back to the raw action type for an unknown value', () => {
    expect(moderationActionLabel('teleport_abuse')).toBe('teleport_abuse');
  });
});
