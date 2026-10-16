import { describe, expect, it } from 'vitest';
import {
  classifySquadActionReply,
  isSnapshotFresh,
  SQUAD_ACTION_SNAPSHOT_MAX_AGE_MS,
} from '../src/lib/squad-actions.js';

describe('classifySquadActionReply', () => {
  // Replies captured from game v10.6.2 servers.
  it.each([
    ['Error: Indexed Squad not found\nError: Indexed Squad not found', 'squad_not_found'],
    ['ERROR: Unable to find player with name or id (zzz)', 'player_not_found'],
    ['ERROR: Unable to find player with id (999999)', 'player_not_found'],
    ['Player Id is incorrect', 'player_not_found'],
    ['Could not find player zzz', 'player_not_found'],
    [
      'Unable to parse argument 1: (SquadIndex). Use "ShowCommandInfo AdminDisbandSquad" to get info on this command.',
      'bad_arguments',
    ],
    [
      'Missing argument 1: (SquadIndex). Use "ShowCommandInfo AdminDisbandSquad" to get info on this command.',
      'bad_arguments',
    ],
    ['ERROR: AdminRemoveFromSquad is not a valid admin command', 'unsupported_command'],
  ])('reads %j as the rejection %s', (reply, code) => {
    expect(classifySquadActionReply(reply)).toEqual({ ok: false, code });
  });

  it.each(['', 'Squad disbanded', 'Player Alpha was moved to team 2'])(
    'treats the unrecognised reply %j as accepted',
    (reply) => {
      expect(classifySquadActionReply(reply)).toEqual({ ok: true });
    },
  );
});

describe('isSnapshotFresh', () => {
  const now = Date.parse('2026-10-16T12:00:00.000Z');

  it('accepts a snapshot inside the window, boundary included', () => {
    expect(isSnapshotFresh(new Date(now - 1_000).toISOString(), now)).toBe(true);
    expect(
      isSnapshotFresh(new Date(now - SQUAD_ACTION_SNAPSHOT_MAX_AGE_MS).toISOString(), now),
    ).toBe(true);
  });

  it('rejects an older snapshot and a malformed timestamp', () => {
    expect(
      isSnapshotFresh(new Date(now - SQUAD_ACTION_SNAPSHOT_MAX_AGE_MS - 1).toISOString(), now),
    ).toBe(false);
    expect(isSnapshotFresh('not a date', now)).toBe(false);
  });
});
