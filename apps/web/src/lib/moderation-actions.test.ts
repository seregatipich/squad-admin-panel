import { describe, expect, it } from 'vitest';

import {
  actionAuthor,
  actionAuthorText,
  actionResultNote,
  moderationActionLabel,
  moderationActionTone,
} from './moderation-actions';

describe('moderationActionLabel', () => {
  it('translates the journal kinds', () => {
    expect(moderationActionLabel('warn')).toBe('Предупреждение');
    expect(moderationActionLabel('kick')).toBe('Кик');
    expect(moderationActionLabel('ban')).toBe('Бан');
    expect(moderationActionLabel('unban')).toBe('Разбан');
    expect(moderationActionLabel('remove_from_squad')).toBe('Удаление из сквада');
  });

  it('falls back to the raw kind for an unknown value', () => {
    expect(moderationActionLabel('teleport_abuse')).toBe('teleport_abuse');
  });
});

describe('moderationActionTone', () => {
  it('colours bans, kicks, warnings and unbans; the rest is neutral', () => {
    expect(moderationActionTone('ban')).toBe('crit');
    expect(moderationActionTone('kick')).toBe('warn');
    expect(moderationActionTone('unban')).toBe('good');
    expect(moderationActionTone('broadcast')).toBe('neutral');
  });
});

describe('actionResultNote', () => {
  it('notes only the commands that did not go through', () => {
    expect(actionResultNote('ok')).toBeNull();
    expect(actionResultNote('failed')).toBe('не выполнено');
    expect(actionResultNote('timeout')).toBe('сервер не ответил');
  });
});

describe('actionAuthor', () => {
  it('prefers the player, then a service account, then the system', () => {
    const none = { created_by_player_id: null, created_by_service_account_id: null };
    expect(actionAuthor({ ...none, created_by_player_id: 7 })).toEqual({ kind: 'player', id: 7 });
    expect(actionAuthor({ ...none, created_by_service_account_id: 'sa' })).toEqual({
      kind: 'service',
    });
    expect(actionAuthor(none)).toEqual({ kind: 'system' });
  });

  it('shows «игрок #id» until the name is known', () => {
    expect(actionAuthorText({ kind: 'player', id: 7 })).toBe('игрок #7');
    expect(actionAuthorText({ kind: 'player', id: 7 }, 'Kot')).toBe('Kot');
    expect(actionAuthorText({ kind: 'service' })).toBe('Сервис');
  });
});
