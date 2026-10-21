import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { StoredRoster, StoredSquads } from '../src/lib/roster.js';
import {
  awaitSquadActionEffect,
  classifySquadActionReply,
  isSnapshotFresh,
  SQUAD_ACTION_SNAPSHOT_MAX_AGE_MS,
  type SquadActionExpectation,
  settleSquadAction,
  squadActionTookEffect,
} from '../src/lib/squad-actions.js';

interface ReplyFixture {
  case: string;
  expectation: SquadActionExpectation;
  reply: string;
  kind: 'success' | 'rejected';
  code?: string;
}

const fixtures = (
  JSON.parse(
    readFileSync(new URL('./fixtures/squad-action-replies.json', import.meta.url), 'utf8'),
  ) as { replies: ReplyFixture[] }
).replies;

const TEAM_CHANGE: SquadActionExpectation = {
  action: 'team_change',
  rconId: 7,
  eosId: 'eos-alpha',
  fromTeamId: 1,
};
const REMOVE: SquadActionExpectation = {
  action: 'remove_from_squad',
  eosId: 'eos-alpha',
  teamId: 1,
  squadId: 3,
};
const DISBAND: SquadActionExpectation = {
  action: 'disband',
  teamId: 1,
  squadId: 3,
  name: 'Armor',
  creatorEosId: 'eos-creator',
};

describe('classifySquadActionReply: replies captured from game v10.6.2', () => {
  it.each(fixtures)('reads the fixture "$case"', ({ expectation, reply, kind, code }) => {
    const verdict = classifySquadActionReply(expectation, reply);
    expect(verdict.kind).toBe(kind);
    if (kind === 'rejected') expect(verdict).toEqual({ kind, code });
  });

  // Replies captured from game v10.6.2 servers with read-only probes.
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
    expect(classifySquadActionReply(DISBAND, reply)).toEqual({ kind: 'rejected', code });
  });

  // Regression for #172: these used to be accepted (`ok: true`) because anything that was no
  // known rejection counted as success.
  it.each([
    ['an empty reply', ''],
    ['an unknown failure wording', 'Error: something new went wrong'],
    ['a success wording the game never sent', 'Squad disbanded'],
    ['a success line for another player id', 'Forced team change for player 9. [Online IDs= x] A'],
  ])('does not read %s as a success of the team change', (_label, reply) => {
    expect(classifySquadActionReply(TEAM_CHANGE, reply)).toEqual({ kind: 'unrecognised' });
  });

  it('does not read the success line of another squad as a success of this disband', () => {
    expect(
      classifySquadActionReply(DISBAND, 'Remote admin disbanded squad 4 on team 1, named "Armor"'),
    ).toEqual({ kind: 'unrecognised' });
    expect(
      classifySquadActionReply(DISBAND, 'Remote admin disbanded squad 3 on team 2, named "Armor"'),
    ).toEqual({ kind: 'unrecognised' });
  });

  it('does not take a success phrase echoed in the middle of a line for a success', () => {
    expect(
      classifySquadActionReply(REMOVE, 'Broadcast: Player Bob was removed from squad? no'),
    ).toEqual({ kind: 'unrecognised' });
    expect(classifySquadActionReply(REMOVE, 'xx Player Bob was removed from squad')).toEqual({
      kind: 'unrecognised',
    });
  });

  // Regression for the unanchored patterns: a success that echoes a player name containing a
  // rejection phrase must not turn into a 409.
  it('keeps a success whose player name looks like a rejection a success', () => {
    expect(
      classifySquadActionReply(REMOVE, 'Player Could not find player was removed from squad'),
    ).toEqual({ kind: 'success' });
    expect(
      classifySquadActionReply(
        TEAM_CHANGE,
        'Forced team change for player 7. [Online IDs= EOS: e steam: s] Could not find player',
      ),
    ).toEqual({ kind: 'success' });
  });

  it('lets a rejection win over a success line in the same reply', () => {
    expect(
      classifySquadActionReply(
        DISBAND,
        'Remote admin disbanded squad 3 on team 1, named "Armor"\nError: Indexed Squad not found',
      ),
    ).toEqual({ kind: 'rejected', code: 'squad_not_found' });
  });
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

function rosterOf(
  players: Array<{ eos: string; team: number | null; squad: number | null }>,
  polledAt = '2026-10-21T10:00:05.000Z',
): StoredRoster {
  return {
    server_id: 'srv',
    polled_at: polledAt,
    players: players.map((player, index) => ({
      rcon_id: index,
      eos_id: player.eos,
      steam_id64: null,
      name: player.eos,
      team_id: player.team,
      squad_id: player.squad,
      is_leader: false,
      role: null,
      first_seen_at: '2026-10-21T09:00:00.000Z',
    })),
  };
}

function squadsOf(
  rows: Array<{ team: number; squad: number; name: string; creator: string | null }>,
  polledAt = '2026-10-21T10:00:05.000Z',
): StoredSquads {
  return {
    server_id: 'srv',
    polled_at: polledAt,
    squads: rows.map((row) => ({
      team_id: row.team,
      team_name: 'Team',
      squad_id: row.squad,
      name: row.name,
      size: 2,
      locked: false,
      creator_name: 'Creator',
      creator_eos_id: row.creator,
      creator_steam_id64: null,
      is_command_squad: false,
    })),
  };
}

describe('squadActionTookEffect', () => {
  it('sees a team change when the player is on the roster in the other team', () => {
    const after = rosterOf([{ eos: 'eos-alpha', team: 2, squad: null }]);
    expect(squadActionTookEffect(TEAM_CHANGE, { roster: after, squads: null })).toBe(true);
  });

  it('does not see a team change while the player is still in the old team, or gone', () => {
    const still = rosterOf([{ eos: 'eos-alpha', team: 1, squad: 3 }]);
    const gone = rosterOf([{ eos: 'eos-bravo', team: 2, squad: null }]);
    expect(squadActionTookEffect(TEAM_CHANGE, { roster: still, squads: null })).toBe(false);
    expect(squadActionTookEffect(TEAM_CHANGE, { roster: gone, squads: null })).toBe(false);
    expect(squadActionTookEffect(TEAM_CHANGE, { roster: null, squads: null })).toBe(false);
  });

  it('reads a repeated team change by the team the player was seen in the second time', () => {
    const second: SquadActionExpectation = { ...TEAM_CHANGE, fromTeamId: 2 };
    const flippedBack = rosterOf([{ eos: 'eos-alpha', team: 1, squad: null }]);
    const stayed = rosterOf([{ eos: 'eos-alpha', team: 2, squad: null }]);
    expect(squadActionTookEffect(second, { roster: flippedBack, squads: null })).toBe(true);
    expect(squadActionTookEffect(second, { roster: stayed, squads: null })).toBe(false);
  });

  it('sees a removal when the player keeps the team and has no squad', () => {
    const removed = rosterOf([{ eos: 'eos-alpha', team: 1, squad: null }]);
    const stillIn = rosterOf([{ eos: 'eos-alpha', team: 1, squad: 3 }]);
    const movedTeam = rosterOf([{ eos: 'eos-alpha', team: 2, squad: null }]);
    expect(squadActionTookEffect(REMOVE, { roster: removed, squads: null })).toBe(true);
    expect(squadActionTookEffect(REMOVE, { roster: stillIn, squads: null })).toBe(false);
    expect(squadActionTookEffect(REMOVE, { roster: movedTeam, squads: null })).toBe(false);
  });

  it('sees a disband when no squad with that number, name and creator is left', () => {
    const gone = squadsOf([{ team: 1, squad: 4, name: 'Other', creator: 'eos-x' }]);
    const still = squadsOf([{ team: 1, squad: 3, name: 'Armor', creator: 'eos-creator' }]);
    expect(squadActionTookEffect(DISBAND, { roster: null, squads: gone })).toBe(true);
    expect(squadActionTookEffect(DISBAND, { roster: null, squads: still })).toBe(false);
    expect(squadActionTookEffect(DISBAND, { roster: null, squads: null })).toBe(false);
  });

  it('counts a squad that reused the number under another creator as the old one gone', () => {
    const reused = squadsOf([{ team: 1, squad: 3, name: 'Armor', creator: 'eos-new' }]);
    expect(squadActionTookEffect(DISBAND, { roster: null, squads: reused })).toBe(true);
  });

  it('sees a disband of a locked squad the same way', () => {
    const locked = squadsOf([{ team: 1, squad: 3, name: 'Armor', creator: 'eos-creator' }]);
    locked.squads[0]!.locked = true;
    expect(squadActionTookEffect(DISBAND, { roster: null, squads: locked })).toBe(false);
    expect(squadActionTookEffect(DISBAND, { roster: null, squads: squadsOf([]) })).toBe(true);
  });
});

/** A Redis double whose snapshots change on every read, so a test can script what the poll sees. */
function scriptedRedis(snapshots: { roster?: () => StoredRoster; squads?: () => StoredSquads }) {
  return {
    async get(key: string) {
      if (key.startsWith('rcon:roster:')) {
        return snapshots.roster ? JSON.stringify(snapshots.roster()) : null;
      }
      return snapshots.squads ? JSON.stringify(snapshots.squads()) : null;
    },
  };
}

describe('awaitSquadActionEffect', () => {
  const SENT_AT = Date.parse('2026-10-21T10:00:00.000Z');

  it('ignores a snapshot taken before the command was sent', async () => {
    const redis = scriptedRedis({
      roster: () =>
        rosterOf([{ eos: 'eos-alpha', team: 2, squad: null }], '2026-10-21T09:59:59.000Z'),
    });
    expect(await awaitSquadActionEffect(redis, 'srv', TEAM_CHANGE, SENT_AT, 300)).toBe(false);
  });

  it('confirms once a later snapshot shows the effect', async () => {
    let reads = 0;
    const redis = scriptedRedis({
      roster: () => {
        reads += 1;
        return reads < 3
          ? rosterOf([{ eos: 'eos-alpha', team: 1, squad: 3 }], '2026-10-21T10:00:01.000Z')
          : rosterOf([{ eos: 'eos-alpha', team: 2, squad: null }], '2026-10-21T10:00:02.000Z');
      },
    });
    expect(await awaitSquadActionEffect(redis, 'srv', TEAM_CHANGE, SENT_AT, 3_000)).toBe(true);
    expect(reads).toBe(3);
  });

  it('gives up after the timeout when the effect never shows', async () => {
    const redis = scriptedRedis({
      roster: () => rosterOf([{ eos: 'eos-alpha', team: 1, squad: 3 }], '2026-10-21T10:00:01.000Z'),
    });
    const started = Date.now();
    expect(await awaitSquadActionEffect(redis, 'srv', TEAM_CHANGE, SENT_AT, 400)).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(390);
  });

  it('treats a Redis fault as "not there yet"', async () => {
    const failing = {
      get: () => Promise.reject(new Error('redis down')),
    };
    expect(await awaitSquadActionEffect(failing, 'srv', TEAM_CHANGE, SENT_AT, 200)).toBe(false);
  });
});

describe('settleSquadAction', () => {
  const SENT_AT = Date.parse('2026-10-21T10:00:00.000Z');
  const idle = scriptedRedis({});

  it('confirms at once on the game success wording, without reading the roster', async () => {
    const neverRead = {
      get: () => Promise.reject(new Error('the roster must not be read')),
    };
    expect(
      await settleSquadAction(neverRead, 'srv', TEAM_CHANGE, { kind: 'success' }, SENT_AT, 100),
    ).toEqual({ outcome: 'confirmed', confirmedBy: 'reply' });
  });

  it('confirms an unrecognised reply from the roster', async () => {
    const redis = scriptedRedis({
      roster: () =>
        rosterOf([{ eos: 'eos-alpha', team: 2, squad: null }], '2026-10-21T10:00:01.000Z'),
    });
    expect(
      await settleSquadAction(redis, 'srv', TEAM_CHANGE, { kind: 'unrecognised' }, SENT_AT, 300),
    ).toEqual({ outcome: 'confirmed', confirmedBy: 'roster' });
  });

  it('leaves an unrecognised reply with no observed effect unconfirmed', async () => {
    expect(
      await settleSquadAction(idle, 'srv', REMOVE, { kind: 'unrecognised' }, SENT_AT, 200),
    ).toEqual({ outcome: 'unconfirmed', confirmedBy: null });
  });
});
