import { ALLOWED_CONFIG_FILES, GAME_WRITTEN_FILES } from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import { gameWrittenFileError } from '../src/lib/server-configs/drift.js';

describe('gameWrittenFileError (#200)', () => {
  it.each(ALLOWED_CONFIG_FILES)('answers for %s exactly when the shared list names it', (name) => {
    const expected = (GAME_WRITTEN_FILES as readonly string[]).includes(name)
      ? 'game_written_file'
      : null;
    expect(gameWrittenFileError(name)).toBe(expected);
  });

  it('refuses Bans.cfg', () => {
    expect(gameWrittenFileError('Bans.cfg')).toBe('game_written_file');
  });
});
