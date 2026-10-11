import type { PermissionKey } from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import {
  canReceiveLiveEvent,
  LIVE_EVENT_REQUIRED_PERMISSION,
  type LiveViewer,
  redactLiveEventForViewer,
} from '../../src/lib/live-event-access.js';
import { LIVE_EVENT_AUDIENCE, type LiveEvent } from '../../src/plugins/live-bus.js';

const PLAYER_ID = '019dbac8-ceb0-77ab-859b-bfa9a2820001';
const OTHER_PLAYER_ID = '019dbac8-ceb0-77ab-859b-bfa9a2820002';
const TS = '2026-10-11T00:00:00.000Z';

function viewer(
  keys: PermissionKey[],
  flags: { combatView?: boolean; canAssignRoles?: boolean } = {},
): LiveViewer {
  return {
    playerId: PLAYER_ID,
    permissions: {
      permissions: new Set<PermissionKey>(['server:view', ...keys]),
      combatView: flags.combatView ?? false,
      canAssignRoles: flags.canAssignRoles ?? false,
    },
  };
}

/** A frame of `type` whose payload is irrelevant to a permission-key gate. */
function frame(type: LiveEvent['type'], data: Record<string, unknown> = {}): LiveEvent {
  return { type, ts: TS, data } as unknown as LiveEvent;
}

function alert(data: Record<string, unknown>): LiveEvent {
  return frame('alert.triggered', data);
}

/** The REST permission each privileged type must mirror (see the route files named in the table). */
const EXPECTED_GATES: Array<[LiveEvent['type'], PermissionKey]> = [
  ['note.created', 'player:view'],
  ['note.updated', 'player:view'],
  ['note.deleted', 'player:view'],
  ['report.created', 'player:view'],
  ['report.updated', 'player:view'],
  ['mark.changed', 'player:view'],
  ['mark_type.changed', 'player:view'],
  ['issue.created', 'issue:view'],
  ['issue.updated', 'issue:view'],
  ['issue.comment.created', 'issue:view'],
  ['appeal.created', 'mod:unban'],
  ['appeal.updated', 'mod:unban'],
  ['chat.message', 'events:view'],
  ['vote.ended', 'events:view'],
  ['externalban.matched', 'ban_source:view'],
];

describe('LIVE_EVENT_REQUIRED_PERMISSION', () => {
  it('lists every modelled live event type', () => {
    expect(Object.keys(LIVE_EVENT_REQUIRED_PERMISSION).sort()).toEqual(
      Object.keys(LIVE_EVENT_AUDIENCE).sort(),
    );
  });

  it.each(EXPECTED_GATES)('gates %s behind %s', (type, key) => {
    expect(LIVE_EVENT_REQUIRED_PERMISSION[type]).toBe(key);
  });
});

describe('canReceiveLiveEvent', () => {
  it.each(EXPECTED_GATES)('withholds %s from a server:view-only socket', (type) => {
    expect(canReceiveLiveEvent(frame(type), viewer([]))).toBe(false);
  });

  it.each(EXPECTED_GATES)('delivers %s to a socket holding %s', (type, key) => {
    expect(canReceiveLiveEvent(frame(type), viewer([key]))).toBe(true);
  });

  it('withholds a privileged frame from a connection with no user', () => {
    expect(canReceiveLiveEvent(frame('note.created'), { playerId: null, permissions: null })).toBe(
      false,
    );
  });

  it.each([
    'server.status',
    'server.deleted',
    'server.restored',
    'server.seeding',
    'server.map.changed',
    'server.events.appended',
    'rcon.status',
    'rcon.roster',
    'bridge.connection',
  ] as const)('keeps %s visible with server:view alone', (type) => {
    expect(canReceiveLiveEvent(frame(type), viewer([]))).toBe(true);
  });

  it('delivers session.revoked only to the revoked player', () => {
    const event = frame('session.revoked', { player_id: PLAYER_ID, session_id: 's' });
    expect(canReceiveLiveEvent(event, viewer([]))).toBe(true);
    expect(canReceiveLiveEvent(event, { ...viewer([]), playerId: OTHER_PLAYER_ID })).toBe(false);
  });

  it('delivers media.uploaded only to the minting admin, never for a null owner', () => {
    expect(canReceiveLiveEvent(frame('media.uploaded', { player_id: PLAYER_ID }), viewer([]))).toBe(
      true,
    );
    expect(
      canReceiveLiveEvent(frame('media.uploaded', { player_id: OTHER_PLAYER_ID }), viewer([])),
    ).toBe(false);
    expect(
      canReceiveLiveEvent(frame('media.uploaded', { player_id: null }), {
        playerId: null,
        permissions: null,
      }),
    ).toBe(false);
  });

  it('gates every combat frame, modelled or not, on combat:view', () => {
    for (const type of ['combat.event', 'combat.vehicle', 'combat.unmodelled']) {
      const event = { type, ts: TS, data: {} } as unknown as LiveEvent;
      expect(canReceiveLiveEvent(event, viewer([]))).toBe(false);
      expect(canReceiveLiveEvent(event, viewer([], { combatView: true }))).toBe(true);
    }
  });

  it('passes an unmodelled in-process type through to the subscription check', () => {
    const event = { type: 'banname.matched', ts: TS, data: {} } as unknown as LiveEvent;
    expect(canReceiveLiveEvent(event, viewer([]))).toBe(true);
  });

  describe('alert.triggered', () => {
    it('needs trigger:view for a rule alert, like GET /api/v1/alerts', () => {
      const event = alert({ event_kind: 'admin_login_new_ip', rule_id: 'r' });
      expect(canReceiveLiveEvent(event, viewer([]))).toBe(false);
      expect(canReceiveLiveEvent(event, viewer(['trigger:view']))).toBe(true);
    });

    it('needs trigger:view for an external-ban alert carrying the matched identity', () => {
      const event = alert({ event_kind: 'externalban.matched', steam_id64: '7656119' });
      expect(canReceiveLiveEvent(event, viewer(['ban_source:view']))).toBe(false);
      expect(canReceiveLiveEvent(event, viewer(['trigger:view']))).toBe(true);
    });

    it.each(['seed.call_sent', 'server.seeding_started'])(
      'delivers a %s notification only to its recipient, without trigger:view',
      (kind) => {
        expect(
          canReceiveLiveEvent(alert({ event_kind: kind, player_id: PLAYER_ID }), viewer([])),
        ).toBe(true);
        expect(
          canReceiveLiveEvent(
            alert({ event_kind: kind, player_id: OTHER_PLAYER_ID }),
            viewer(['trigger:view']),
          ),
        ).toBe(false);
      },
    );

    it.each(['role_expiring', 'subscription_expired'])(
      'delivers %s only with can_assign_roles',
      (kind) => {
        const event = alert({ event_kind: kind, player_id: OTHER_PLAYER_ID });
        expect(canReceiveLiveEvent(event, viewer(['trigger:view']))).toBe(false);
        expect(canReceiveLiveEvent(event, viewer([], { canAssignRoles: true }))).toBe(true);
      },
    );
  });
});

describe('redactLiveEventForViewer', () => {
  const STEAM = '76561198012345678';
  const EOS = '0123456789abcdef0123456789abcdef';
  const chat = frame('chat.message', {
    id: 'c1',
    player_name: 'Alpha',
    steam_id64: STEAM,
    eos_id: EOS,
    message: 'hello',
  });

  it('nulls the speaker ids of a chat line without player:view, keeping the rest', () => {
    const out = redactLiveEventForViewer(chat, viewer(['events:view']));
    expect(out).toEqual({
      ...chat,
      data: { id: 'c1', player_name: 'Alpha', steam_id64: null, eos_id: null, message: 'hello' },
    });
  });

  it('does not mutate the shared (buffered) frame', () => {
    redactLiveEventForViewer(chat, viewer(['events:view']));
    expect((chat.data as { steam_id64: string }).steam_id64).toBe(STEAM);
  });

  it('keeps the ids for a viewer holding player:view', () => {
    expect(redactLiveEventForViewer(chat, viewer(['events:view', 'player:view']))).toBe(chat);
  });

  it('redacts for a connection without a permission set', () => {
    const out = redactLiveEventForViewer(chat, { playerId: null, permissions: null });
    expect((out.data as { steam_id64: string | null }).steam_id64).toBeNull();
  });

  it('leaves every other event type untouched', () => {
    const vote = frame('vote.ended', { steam_id64: STEAM });
    expect(redactLiveEventForViewer(vote, viewer(['events:view']))).toBe(vote);
  });
});
