import { describe, expect, it } from 'vitest';
import { buildBannedNameKickMessage } from './banned-names.js';

describe('buildBannedNameKickMessage', () => {
  it('embeds the reason in both languages', () => {
    const message = buildBannedNameKickMessage('читер');
    expect(message).toBe('Вы кикнуты: запрещённый ник (читер) / Kicked: banned nickname (читер)');
  });

  it('omits the parentheses without a reason', () => {
    expect(buildBannedNameKickMessage(null)).toBe(
      'Вы кикнуты: запрещённый ник / Kicked: banned nickname',
    );
    expect(buildBannedNameKickMessage('  ')).toBe(
      'Вы кикнуты: запрещённый ник / Kicked: banned nickname',
    );
  });

  it('flattens control characters and caps the reason and the whole message', () => {
    const message = buildBannedNameKickMessage(`a\nb\0c${'x'.repeat(500)}`);
    expect(message).not.toMatch(/[\r\n\0]/);
    expect(message.length).toBeLessThanOrEqual(280);
    expect(message).toContain('a b c');
  });
});
