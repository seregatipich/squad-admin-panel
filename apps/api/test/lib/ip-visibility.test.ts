import { describe, expect, it } from 'vitest';
import {
  type EventVisibility,
  REDACTED_ID,
  redactActorId,
  redactEventPayload,
  redactPlayerIdFields,
} from '../../src/lib/ip-visibility.js';

const STEAM = '76561198000004444';
const EOS = '0123456789abcdef0123456789abcdef';
const IP = '203.0.113.9';

const NOTHING: EventVisibility = { ips: false, playerIds: false };
const EVERYTHING: EventVisibility = { ips: true, playerIds: true };
const IDS_ONLY: EventVisibility = { ips: false, playerIds: true };
const IPS_ONLY: EventVisibility = { ips: true, playerIds: false };

const ref = (name: string) => ({ eos_id: EOS, steam_id64: STEAM, name });
const redactedRef = (name: string) => ({ eos_id: null, steam_id64: null, name });

/** One payload per id-carrying event shape of `packages/shared-types/src/events.ts`. */
const ID_PAYLOADS: ReadonlyArray<{ type: string; payload: unknown; redacted: unknown }> = [
  {
    type: 'player.connected',
    payload: { steam_id64: STEAM, eos_id: EOS, name: 'Alpha', ip: IP },
    redacted: { steam_id64: null, eos_id: null, name: 'Alpha', ip: null },
  },
  {
    type: 'player.disconnected',
    payload: { steam_id64: STEAM, eos_id: EOS, reason: null },
    redacted: { steam_id64: null, eos_id: null, reason: null },
  },
  {
    type: 'moderation.ban',
    payload: {
      moderation_action_id: 'a',
      action_type: 'ban',
      player_id: 'p',
      steam_id64: STEAM,
      eos_id: EOS,
      name: 'Alpha',
      reason: 'r',
      duration: null,
      actor_name: 'Mod',
      report_id: null,
    },
    redacted: {
      moderation_action_id: 'a',
      action_type: 'ban',
      player_id: 'p',
      steam_id64: null,
      eos_id: null,
      name: 'Alpha',
      reason: 'r',
      duration: null,
      actor_name: 'Mod',
      report_id: null,
    },
  },
  {
    type: 'externalban.matched',
    payload: { player_id: null, steam_id64: STEAM, eos_id: EOS, name: 'Alpha', action: 'kick' },
    redacted: { player_id: null, steam_id64: null, eos_id: null, name: 'Alpha', action: 'kick' },
  },
  {
    type: 'rcon.players_polled',
    payload: {
      players: [{ steam_id64: STEAM, eos_id: EOS, name: 'Alpha', team_id: 1, squad_id: null }],
      polled_at: '2026-10-01T00:00:00.000Z',
      latency_ms: 12,
    },
    redacted: { players: [], polled_at: '2026-10-01T00:00:00.000Z', latency_ms: 12 },
  },
  {
    type: 'squad.created',
    payload: { team_id: 1, team_name: 'A', squad_id: 2, squad_name: 'S', creator: ref('Alpha') },
    redacted: {
      team_id: 1,
      team_name: 'A',
      squad_id: 2,
      squad_name: 'S',
      creator: redactedRef('Alpha'),
    },
  },
  {
    type: 'squad.leader_changed',
    payload: {
      team_id: 1,
      team_name: 'A',
      squad_id: 2,
      squad_name: 'S',
      creator: ref('Alpha'),
      from: ref('Alpha'),
      to: ref('Bravo'),
      reason: 'passed',
    },
    redacted: {
      team_id: 1,
      team_name: 'A',
      squad_id: 2,
      squad_name: 'S',
      creator: redactedRef('Alpha'),
      from: redactedRef('Alpha'),
      to: redactedRef('Bravo'),
      reason: 'passed',
    },
  },
  {
    type: 'squad.disbanded',
    payload: {
      team_id: 1,
      team_name: 'A',
      squad_id: 2,
      squad_name: 'S',
      creator: ref('Alpha'),
      last_leader: ref('Bravo'),
      creator_was_leader: false,
    },
    redacted: {
      team_id: 1,
      team_name: 'A',
      squad_id: 2,
      squad_name: 'S',
      creator: redactedRef('Alpha'),
      last_leader: redactedRef('Bravo'),
      creator_was_leader: false,
    },
  },
  {
    type: 'rcon.admin_command',
    payload: {
      summary: `Kicked player 3. [Online IDs= EOS: ${EOS} steam: ${STEAM}] Alpha`,
      source: 'RCON',
    },
    redacted: {
      summary: `Kicked player 3. [Online IDs= EOS: ${REDACTED_ID} steam: ${REDACTED_ID}] Alpha`,
      source: 'RCON',
    },
  },
];

describe('redactEventPayload', () => {
  it.each(ID_PAYLOADS)(
    'withholds every player id of $type without player:view',
    ({ type, payload, redacted }) => {
      const out = redactEventPayload(type, payload, NOTHING);
      expect(out).toEqual(redacted);
      expect(JSON.stringify(out)).not.toContain(STEAM);
      expect(JSON.stringify(out)).not.toContain(EOS);
    },
  );

  it.each(ID_PAYLOADS)(
    'returns $type untouched to a caller who may see everything',
    ({ type, payload }) => {
      expect(redactEventPayload(type, payload, EVERYTHING)).toBe(payload);
    },
  );

  it('never mutates the stored payload', () => {
    const payload = { steam_id64: STEAM, eos_id: EOS, name: 'Alpha', ip: IP };
    const snapshot = structuredClone(payload);
    redactEventPayload('player.connected', payload, NOTHING);
    expect(payload).toEqual(snapshot);
  });

  it('keeps the ids but nulls the IP for player:view without player:view_ips', () => {
    expect(
      redactEventPayload(
        'player.connected',
        { steam_id64: STEAM, eos_id: EOS, name: 'Alpha', ip: IP },
        IDS_ONLY,
      ),
    ).toEqual({ steam_id64: STEAM, eos_id: EOS, name: 'Alpha', ip: null });
  });

  it('keeps the IP but nulls the ids for player:view_ips without player:view', () => {
    expect(
      redactEventPayload(
        'banip.matched',
        { player_id: null, rule_id: 'r', ip: IP, kick_enqueued: true },
        IPS_ONLY,
      ),
    ).toEqual({ player_id: null, rule_id: 'r', ip: IP, kick_enqueued: true });
  });

  it('passes through payloads that are not objects', () => {
    expect(redactEventPayload('server.ready', null, NOTHING)).toBeNull();
    expect(redactEventPayload('server.ready', 7, NOTHING)).toBe(7);
    expect(redactEventPayload('server.ready', undefined, NOTHING)).toBeUndefined();
  });

  it('leaves a payload without player ids equal to the original', () => {
    const payload = { from_state: 'a', to_state: 'b', layer: 'Gorodok', game_mode: null };
    expect(redactEventPayload('match.started', payload, NOTHING)).toEqual(payload);
  });
});

describe('redactActorId', () => {
  it('withholds a player actor (an EOS id) without player:view', () => {
    expect(redactActorId('player', EOS, NOTHING)).toBeNull();
    expect(redactActorId('player', EOS, IDS_ONLY)).toBe(EOS);
  });

  it('keeps panel-user and system actor ids', () => {
    expect(redactActorId('user', 'uuid-1', NOTHING)).toBe('uuid-1');
    expect(redactActorId('system', 'worker-rcon', NOTHING)).toBe('worker-rcon');
    expect(redactActorId(null, null, NOTHING)).toBeNull();
  });
});

describe('redactPlayerIdFields', () => {
  const row = {
    id: 'm1',
    player_name: 'Alpha',
    steam_id64: STEAM,
    eos_id: EOS,
    message: `my id is ${STEAM}`,
  };

  it('nulls the top-level ids without player:view and leaves free text alone', () => {
    expect(redactPlayerIdFields(row, false)).toEqual({
      ...row,
      steam_id64: null,
      eos_id: null,
    });
  });

  it('returns the row itself with player:view', () => {
    expect(redactPlayerIdFields(row, true)).toBe(row);
  });

  it('never mutates the row and adds no keys the row lacks', () => {
    const withoutEos = { id: 'm2', steam_id64: STEAM };
    expect(redactPlayerIdFields(withoutEos, false)).toEqual({ id: 'm2', steam_id64: null });
    expect(redactPlayerIdFields(row, false)).not.toBe(row);
    expect(row.steam_id64).toBe(STEAM);
  });
});
