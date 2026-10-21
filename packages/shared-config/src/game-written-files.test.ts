import { describe, expect, it } from 'vitest';
import { ALLOWED_CONFIG_FILES, GAME_WRITTEN_FILES } from './bridge-methods.js';

describe('GAME_WRITTEN_FILES', () => {
  it('lists Bans.cfg, which the game appends to on every AdminBan', () => {
    expect(GAME_WRITTEN_FILES).toEqual(['Bans.cfg']);
  });

  it('only names allowlisted config files', () => {
    for (const name of GAME_WRITTEN_FILES) {
      expect(ALLOWED_CONFIG_FILES).toContain(name);
    }
  });
});
