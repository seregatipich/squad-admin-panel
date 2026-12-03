import { describe, expect, it } from 'vitest';
import { toBlame, toDriftItems, toFileItem, toVersion } from './config-api';

const STATE = {
  file: 'Server.cfg',
  sha256: 'disk',
  size: 10,
  version: 3,
  version_sha256: 'v3',
  drifted: true,
};

describe('config-api adapters (garnison-backend DTOs)', () => {
  it('maps a FileState to a list row; a file without a disk hash is not on disk', () => {
    expect(toFileItem(STATE)).toEqual({
      name: 'Server.cfg',
      size: 10,
      sha256: 'disk',
      behavior: 'requires_restart',
      exists: true,
    });
    expect(toFileItem({ ...STATE, sha256: null, size: null }).exists).toBe(false);
  });

  it('derives drift from the list and skips files with no stored version', () => {
    expect(
      toDriftItems([STATE, { ...STATE, file: 'MOTD.cfg', version: null, version_sha256: null }]),
    ).toEqual([
      {
        name: 'Server.cfg',
        state: 'drift',
        disk_sha256: 'disk',
        version_sha256: 'v3',
        tip_version_id: '3',
      },
    ]);
  });

  it('labels authors as player:<id> or the panel', () => {
    const base = {
      file: 'Server.cfg',
      version: 2,
      sha256: 's',
      author_service_account_id: null,
      created_at: '2026-12-03T00:00:00Z',
    };
    expect(toVersion({ ...base, author_player_id: 5 }).author_canonical_name).toBe('player:5');
    expect(toVersion({ ...base, author_player_id: null }).author_canonical_name).toBe('system');
    expect(toBlame({ lines: [{ ...base, line: 1, text: 'a', author_player_id: 5 }] })).toEqual({
      lines: [
        { text: 'a', version_id: '2', author_player_id: '5', created_at: '2026-12-03T00:00:00Z' },
      ],
      authors: { '5': 'player:5' },
    });
  });
});
