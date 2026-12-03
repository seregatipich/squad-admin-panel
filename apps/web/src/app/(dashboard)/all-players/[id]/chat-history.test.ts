import { describe, expect, it } from 'vitest';
import { channelLabel, parseChatPage, playerChatHistoryPath } from './chat-history';

const message = {
  at: '2026-07-01T10:00:00Z',
  server_id: 'srv-1',
  event_id: 5,
  player_id: 42,
  channel: 'team',
  team_id: 1,
  squad_id: null,
  message: 'привет',
  is_flagged: false,
  flag_rule_ids: [],
};

describe('playerChatHistoryPath', () => {
  it('asks GET /players/{id}/chat with from and limit only', () => {
    expect(playerChatHistoryPath('42', '2026-06-01T00:00:00.000Z', 25)).toBe(
      '/api/v1/players/42/chat?from=2026-06-01T00%3A00%3A00.000Z&limit=25',
    );
  });
});

describe('parseChatPage', () => {
  it('accepts a Page<ChatDto> and rejects the old camelCase rows', () => {
    expect(parseChatPage({ items: [message], next_cursor: 'c' })).toEqual({
      items: [message],
      next_cursor: 'c',
    });
    expect(
      parseChatPage({
        items: [{ id: 1, scope: 'all', message: 'x', sentAt: '' }],
        next_cursor: null,
      }),
    ).toBeNull();
    expect(parseChatPage({ items: [], next_cursor: 4 })).toBeNull();
    expect(parseChatPage(null)).toBeNull();
  });
});

describe('channelLabel', () => {
  it('maps the backend channels and passes unknown ones through', () => {
    expect(channelLabel('admin')).toBe('Админ');
    expect(channelLabel('all')).toBe('Все');
    expect(channelLabel('broadcast')).toBe('broadcast');
  });
});
