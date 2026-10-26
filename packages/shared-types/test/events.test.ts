import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  altBanEvasionSuspectedPayload,
  banJoinRefusedPayload,
  bannameMatchedPayload,
  banObservedPayload,
  bansCfgChangedPayload,
  bansCfgCheckpointPayload,
  EVENT_TYPES,
  eventEnvelope,
  externalBanMatchedPayload,
  matchStateChangedPayload,
  moderationActionPayload,
  type PlayerConnectedPayload,
  playerConnectedPayload,
  playerDisconnectedPayload,
  playerReportPayload,
  rconPlayersPolledPayload,
  seedingTransitionPayload,
  serverLifecyclePayload,
  squadCreatedPayload,
  squadDisbandedPayload,
  squadLeaderChangedPayload,
  squadPlayerRef,
  validatePayload,
} from '../src/events.js';

const baseEnvelope = {
  event_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c4',
  version: 1,
  type: 'player.connected' as const,
  server_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c5',
  ts: '2026-04-23T11:20:00.000Z',
  actor: { kind: 'system' as const, id: null },
  correlation_id: null,
  payload: {
    steam_id64: '76561198012345678',
    eos_id: 'abcdef0123456789abcdef0123456789',
    name: 'PlayerOne',
    ip: '203.0.113.10',
  },
};

describe('event envelope schema', () => {
  it('accepts a well-formed envelope', () => {
    expect(eventEnvelope.safeParse(baseEnvelope).success).toBe(true);
  });

  it('rejects envelope missing event_id', () => {
    const { event_id: _omit, ...rest } = baseEnvelope;
    void _omit;
    expect(eventEnvelope.safeParse(rest).success).toBe(false);
  });

  it('rejects envelope with unknown event type', () => {
    expect(eventEnvelope.safeParse({ ...baseEnvelope, type: 'player.teleported' }).success).toBe(
      false,
    );
  });

  it('rejects version=0 (must be positive int)', () => {
    expect(eventEnvelope.safeParse({ ...baseEnvelope, version: 0 }).success).toBe(false);
  });

  it('rejects strict additional properties', () => {
    const withExtra = { ...baseEnvelope, extra: 'nope' };
    expect(eventEnvelope.safeParse(withExtra).success).toBe(false);
  });
});

describe('player.connected payload schema', () => {
  it('requires 17-digit steam_id64', () => {
    const bad = { ...baseEnvelope.payload, steam_id64: '123' };
    expect(playerConnectedPayload.safeParse(bad).success).toBe(false);
  });

  it('allows eos_id=null (Steam-only join)', () => {
    const ok = { ...baseEnvelope.payload, eos_id: null };
    expect(playerConnectedPayload.safeParse(ok).success).toBe(true);
  });
});

describe('externalban.matched payload schema', () => {
  it('accepts a complete match payload and rejects unknown keys', () => {
    const payload = {
      player_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c6',
      source_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c7',
      external_ban_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c8',
      steam_id64: '76561198012345678',
      eos_id: null,
      name: 'PlayerOne',
      source_name: 'Trusted list',
      reason: 'reason',
      action: 'kick',
    };
    expect(externalBanMatchedPayload.safeParse(payload).success).toBe(true);
    expect(externalBanMatchedPayload.safeParse({ ...payload, extra: true }).success).toBe(false);
  });
});

describe('ban.observed payload schema', () => {
  const payload = {
    steam_id64: '76561198012345678',
    eos_id: '0002aaaa0002aaaa0002aaaa0002aaaa',
    name: 'PlayerOne',
    admin_label: 'N/A',
    source: 'RCON',
    interval: '4m',
    expires_at: '2026-10-17T09:18:08.502Z',
  };

  it('accepts a complete payload, a permanent ban and rejects unknown keys', () => {
    expect(banObservedPayload.safeParse(payload).success).toBe(true);
    expect(banObservedPayload.safeParse({ ...payload, expires_at: null }).success).toBe(true);
    expect(banObservedPayload.safeParse({ ...payload, extra: true }).success).toBe(false);
  });

  it('rejects a malformed platform id', () => {
    expect(banObservedPayload.safeParse({ ...payload, steam_id64: '123' }).success).toBe(false);
    expect(banObservedPayload.safeParse({ ...payload, eos_id: 'XYZ' }).success).toBe(false);
  });

  it('is validated by validatePayload for the registered event type', () => {
    expect(validatePayload('ban.observed', payload).ok).toBe(true);
    expect(validatePayload('ban.observed', { ...payload, interval: '' }).ok).toBe(false);
  });
});

describe('ban.join_refused payload schema', () => {
  it('accepts an EOS id and rejects anything else', () => {
    const eosId = '0002aaaa0002aaaa0002aaaa0002aaaa';
    expect(banJoinRefusedPayload.safeParse({ eos_id: eosId }).success).toBe(true);
    expect(banJoinRefusedPayload.safeParse({ eos_id: eosId, extra: 1 }).success).toBe(false);
    expect(banJoinRefusedPayload.safeParse({ eos_id: '76561198012345678' }).success).toBe(false);
    expect(validatePayload('ban.join_refused', { eos_id: 'nope' }).ok).toBe(false);
  });
});

describe('bans_cfg.changed payload schema', () => {
  const steamLine = { id: '76561198012345678', expiry_unix: 0 };
  const eosLine = { id: '0002aaaa0002aaaa0002aaaa0002aaaa', expiry_unix: 1900000000 };

  it('accepts a baseline and a diff, and is registered for validatePayload', () => {
    const baseline = { baseline: true, added: [steamLine, eosLine], removed: [], lines_total: 2 };
    const diff = { baseline: false, added: [], removed: [eosLine], lines_total: 1 };

    expect(bansCfgChangedPayload.safeParse(baseline).success).toBe(true);
    expect(validatePayload('bans_cfg.changed', diff).ok).toBe(true);
  });

  it('rejects an upper-case EOS id, a negative expiry, a missing key and unknown keys', () => {
    const base = { baseline: false, added: [], removed: [], lines_total: 0 };

    expect(
      bansCfgChangedPayload.safeParse({
        ...base,
        added: [{ ...eosLine, id: eosLine.id.toUpperCase() }],
      }).success,
    ).toBe(false);
    expect(
      bansCfgChangedPayload.safeParse({ ...base, added: [{ ...steamLine, expiry_unix: -1 }] })
        .success,
    ).toBe(false);
    expect(bansCfgChangedPayload.safeParse({ baseline: false, added: [] }).success).toBe(false);
    expect(bansCfgChangedPayload.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});

describe('bans_cfg.checkpoint payload schema', () => {
  const steamLine = { id: '76561198012345678', expiry_unix: 0 };
  const seenAt = '2026-10-21T10:00:00.000Z';
  const goneAt = '2026-10-21T10:07:00.000Z';
  const checkpoint = {
    baseline_at: seenAt,
    present: [{ ...steamLine, seen_at: seenAt }],
    gone: [{ ...steamLine, expiry_unix: 5, seen_at: seenAt, gone_at: goneAt }],
  };

  it('accepts a whole observation and is registered for validatePayload', () => {
    expect(bansCfgCheckpointPayload.safeParse(checkpoint).success).toBe(true);
    expect(validatePayload('bans_cfg.checkpoint', checkpoint).ok).toBe(true);
    expect(
      bansCfgCheckpointPayload.safeParse({ ...checkpoint, present: [], gone: [] }).success,
    ).toBe(true);
  });

  it('rejects a line without seen_at, a gone line without gone_at and unknown keys', () => {
    expect(
      bansCfgCheckpointPayload.safeParse({ ...checkpoint, present: [steamLine] }).success,
    ).toBe(false);
    expect(
      bansCfgCheckpointPayload.safeParse({
        ...checkpoint,
        gone: [{ ...steamLine, seen_at: seenAt }],
      }).success,
    ).toBe(false);
    expect(bansCfgCheckpointPayload.safeParse({ ...checkpoint, extra: 1 }).success).toBe(false);
    expect(
      bansCfgCheckpointPayload.safeParse({ present: checkpoint.present, gone: [] }).success,
    ).toBe(false);
  });
});

describe('moderation action payload schema', () => {
  const payload = {
    moderation_action_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c6',
    action_type: 'ban' as const,
    player_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c7',
    steam_id64: '76561198012345678',
    eos_id: null,
    name: 'PlayerOne',
    reason: 'Cheating',
    duration: '7d',
    actor_name: 'AdminOne',
    report_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c8',
  };

  it('accepts a complete moderation action and rejects an unknown action type', () => {
    expect(moderationActionPayload.safeParse(payload).success).toBe(true);
    expect(moderationActionPayload.safeParse({ ...payload, action_type: 'mute' }).success).toBe(
      false,
    );
  });

  it('allows EOS-only targets and action-specific nullable fields', () => {
    expect(
      moderationActionPayload.safeParse({
        ...payload,
        action_type: 'warn',
        steam_id64: null,
        eos_id: 'eos-player-one',
        duration: null,
        report_id: null,
      }).success,
    ).toBe(true);
  });
});

describe('player report payload schema', () => {
  it('accepts the event written by the in-game report pipeline', () => {
    expect(
      playerReportPayload.safeParse({
        report_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c6',
        reporter_player_id: null,
        reporter_name: 'Reporter',
        target_player_id: null,
        target_raw: 'UnknownPlayer',
        body: 'Team killing',
        channel: 'ChatAll',
        source: 'ingame',
      }).success,
    ).toBe(true);
  });
});

describe('alt.ban_evasion_suspected payload schema', () => {
  it('accepts a connect signal with at least one actively banned linked account', () => {
    const payload = {
      target_player_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c6',
      confirmed_alt_ids: ['01903f7d-6a15-7c81-aa91-1e4fa9f9b7c7'],
      candidate_ids: [],
      trigger: 'player_connected',
      server_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c5',
      connection_event_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c8',
    };

    expect(altBanEvasionSuspectedPayload.safeParse(payload).success).toBe(true);
    expect(
      altBanEvasionSuspectedPayload.safeParse({ ...payload, confirmed_alt_ids: [] }).success,
    ).toBe(false);
  });
});

describe('rcon.players_polled payload schema', () => {
  it('accepts empty player list (server running but no one connected)', () => {
    const parsed = rconPlayersPolledPayload.safeParse({
      players: [],
      polled_at: '2026-04-23T11:20:00.000Z',
      latency_ms: 12,
    });
    expect(parsed.success).toBe(true);
  });

  it('accepts the count-only shape current producers send', () => {
    expect(
      rconPlayersPolledPayload.safeParse({
        player_count: 80,
        polled_at: '2026-04-23T11:20:00.000Z',
        latency_ms: 12,
      }).success,
    ).toBe(true);
  });

  it('rejects a payload with neither player_count nor players', () => {
    expect(
      rconPlayersPolledPayload.safeParse({
        polled_at: '2026-04-23T11:20:00.000Z',
        latency_ms: 12,
      }).success,
    ).toBe(false);
  });

  it('rejects a negative or fractional player_count', () => {
    const base = { polled_at: '2026-04-23T11:20:00.000Z', latency_ms: 12 };
    expect(rconPlayersPolledPayload.safeParse({ ...base, player_count: -1 }).success).toBe(false);
    expect(rconPlayersPolledPayload.safeParse({ ...base, player_count: 1.5 }).success).toBe(false);
  });
});

describe('validatePayload dispatcher', () => {
  it('returns ok for a type without a registered payload schema (forward compat)', () => {
    const res = validatePayload('rcon.connected', { some: 'thing' });
    expect(res.ok).toBe(true);
  });

  it('returns errors for mismatched payload', () => {
    const res = validatePayload('player.connected', { steam_id64: 'short' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.length).toBeGreaterThan(0);
    }
  });

  it('returns ok=true with parsed data for a known + valid payload', () => {
    const res = validatePayload('player.connected', {
      steam_id64: '76561198012345678',
      eos_id: null,
      name: 'P',
      ip: null,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      // Compile-time check: data is the inferred payload, not `unknown` (finding #1179).
      expectTypeOf(res.data).toEqualTypeOf<PlayerConnectedPayload>();
      expect(res.data.name).toBe('P');
    }
  });

  it('validates server.seeding_started / server.seeding_ended payloads', () => {
    const seedingOk = {
      player_count: 42,
      layer: 'Sumari_Seed_v1',
      live_at: 60,
      hysteresis: 5,
      progress_pct: 70,
    };
    expect(validatePayload('server.seeding_started', seedingOk).ok).toBe(true);
    expect(validatePayload('server.seeding_ended', seedingOk).ok).toBe(true);
  });

  it('handles every entry in PAYLOAD_SCHEMAS dispatch table', () => {
    const lifecycleOk = { pid: 1, reason: null, exit_code: null };
    const lifecycleTypes = ['server.ready', 'server.stopped', 'server.crashed'] as const;
    for (const t of lifecycleTypes) {
      expect(validatePayload(t, lifecycleOk).ok).toBe(true);
    }
    const matchOk = { from_state: 'pre', to_state: 'live', layer: null, game_mode: null };
    expect(validatePayload('match.started', matchOk).ok).toBe(true);
    expect(validatePayload('match.ended', matchOk).ok).toBe(true);
    expect(
      validatePayload('player.disconnected', {
        steam_id64: '76561198012345678',
        eos_id: null,
        reason: null,
      }).ok,
    ).toBe(true);
    expect(
      validatePayload('rcon.players_polled', {
        players: [],
        polled_at: '2026-04-23T11:20:00.000Z',
        latency_ms: 1,
      }).ok,
    ).toBe(true);
  });
});

describe('EVENT_TYPES contains the seeding transition types', () => {
  it('includes server.seeding_started and server.seeding_ended', () => {
    expect(EVENT_TYPES).toContain('server.seeding_started');
    expect(EVENT_TYPES).toContain('server.seeding_ended');
  });
});

describe('seedingTransitionPayload', () => {
  const validPayload = {
    player_count: 40,
    layer: 'Sumari_Seed_v1',
    live_at: 60,
    hysteresis: 5,
    progress_pct: 66,
  };

  it('accepts a well-formed payload', () => {
    expect(seedingTransitionPayload.safeParse(validPayload).success).toBe(true);
  });

  it('accepts layer=null (unknown current layer)', () => {
    expect(seedingTransitionPayload.safeParse({ ...validPayload, layer: null }).success).toBe(true);
  });

  it('rejects extra keys (strict)', () => {
    expect(seedingTransitionPayload.safeParse({ ...validPayload, extra: 'nope' }).success).toBe(
      false,
    );
  });

  it('rejects progress_pct out of 0..100 range', () => {
    expect(seedingTransitionPayload.safeParse({ ...validPayload, progress_pct: 101 }).success).toBe(
      false,
    );
    expect(seedingTransitionPayload.safeParse({ ...validPayload, progress_pct: -1 }).success).toBe(
      false,
    );
  });

  it('rejects live_at = 0 (must be positive)', () => {
    expect(seedingTransitionPayload.safeParse({ ...validPayload, live_at: 0 }).success).toBe(false);
  });

  it('rejects negative player_count', () => {
    expect(seedingTransitionPayload.safeParse({ ...validPayload, player_count: -1 }).success).toBe(
      false,
    );
  });
});

describe('exhaustive payload schemas', () => {
  it('player.disconnected accepts a Steam-only payload', () => {
    expect(
      playerDisconnectedPayload.safeParse({
        steam_id64: '76561198012345678',
        eos_id: null,
        reason: 'kicked',
      }).success,
    ).toBe(true);
  });

  it('player.disconnected accepts an EOS-only payload with a null steam_id64 (the log line has none)', () => {
    const payload = {
      steam_id64: null,
      eos_id: '0002aaaa0002aaaa0002aaaa0002aaaa',
      reason: null,
    };
    expect(playerDisconnectedPayload.safeParse(payload).success).toBe(true);
    expect(validatePayload('player.disconnected', payload).ok).toBe(true);
  });

  it('player.disconnected rejects a malformed steam_id64', () => {
    expect(
      playerDisconnectedPayload.safeParse({ steam_id64: '123', eos_id: null, reason: null })
        .success,
    ).toBe(false);
  });

  it('player.disconnected rejects bad eos_id format', () => {
    expect(
      playerDisconnectedPayload.safeParse({
        steam_id64: '76561198012345678',
        eos_id: 'NOT-HEX',
        reason: null,
      }).success,
    ).toBe(false);
  });

  it('matchStateChangedPayload accepts nullable layer/game_mode', () => {
    expect(
      matchStateChangedPayload.safeParse({
        from_state: 'pre',
        to_state: 'live',
        layer: null,
        game_mode: null,
      }).success,
    ).toBe(true);
  });

  it('matchStateChangedPayload rejects missing to_state', () => {
    expect(
      matchStateChangedPayload.safeParse({
        from_state: 'pre',
        layer: null,
        game_mode: null,
      }).success,
    ).toBe(false);
  });

  it('serverLifecyclePayload rejects pid = 0 (must be positive)', () => {
    expect(
      serverLifecyclePayload.safeParse({ pid: 0, reason: null, exit_code: null }).success,
    ).toBe(false);
  });

  it('serverLifecyclePayload accepts all-null lifecycle fields', () => {
    expect(
      serverLifecyclePayload.safeParse({ pid: null, reason: null, exit_code: null }).success,
    ).toBe(true);
  });

  it('rcon.players_polled exercises optional is_leader / role keys', () => {
    expect(
      rconPlayersPolledPayload.safeParse({
        players: [
          {
            steam_id64: '76561198012345678',
            eos_id: null,
            name: 'Squad Lead',
            team_id: 1,
            squad_id: 2,
            is_leader: true,
            role: 'Rifleman',
          },
        ],
        polled_at: '2026-04-23T11:20:00.000Z',
        latency_ms: 9,
      }).success,
    ).toBe(true);
  });

  it('rcon.players_polled rejects negative latency_ms', () => {
    expect(
      rconPlayersPolledPayload.safeParse({
        players: [],
        polled_at: '2026-04-23T11:20:00.000Z',
        latency_ms: -1,
      }).success,
    ).toBe(false);
  });

  it('player.connected enforces non-empty name', () => {
    expect(
      playerConnectedPayload.safeParse({
        steam_id64: '76561198012345678',
        eos_id: null,
        name: '',
        ip: null,
      }).success,
    ).toBe(false);
  });

  it('player.connected rejects 129-char name', () => {
    expect(
      playerConnectedPayload.safeParse({
        steam_id64: '76561198012345678',
        eos_id: null,
        name: 'x'.repeat(129),
        ip: null,
      }).success,
    ).toBe(false);
  });

  it('eventEnvelope accepts every type in EVENT_TYPES', () => {
    for (const t of EVENT_TYPES) {
      const env = {
        ...baseEnvelope,
        type: t,
        payload: t === 'player.connected' ? baseEnvelope.payload : {},
      };
      expect(eventEnvelope.safeParse(env).success).toBe(true);
    }
  });

  it('eventEnvelope rejects negative version', () => {
    expect(eventEnvelope.safeParse({ ...baseEnvelope, version: -1 }).success).toBe(false);
  });

  it('eventEnvelope rejects bad correlation_id uuid', () => {
    expect(eventEnvelope.safeParse({ ...baseEnvelope, correlation_id: 'nope' }).success).toBe(
      false,
    );
  });

  it('eventEnvelope accepts server_id = null (host-level events)', () => {
    expect(eventEnvelope.safeParse({ ...baseEnvelope, server_id: null }).success).toBe(true);
  });

  it('eventEnvelope accepts actor = null (system event)', () => {
    expect(eventEnvelope.safeParse({ ...baseEnvelope, actor: null }).success).toBe(true);
  });

  it('eventEnvelope rejects bad actor.kind', () => {
    expect(
      eventEnvelope.safeParse({
        ...baseEnvelope,
        actor: { kind: 'bot', id: null },
      }).success,
    ).toBe(false);
  });
});

describe('banname.matched payload schema', () => {
  const basePayload = {
    player_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c6',
    rule_id: '01903f7d-6a15-7c81-aa91-1e4fa9f9b7c7',
    nickname: 'CheaterXYZ',
    action: 'kick' as const,
    escalated: false,
  };

  it('accepts a well-formed kick match', () => {
    expect(bannameMatchedPayload.safeParse(basePayload).success).toBe(true);
  });

  it('accepts action=alert with escalated=true', () => {
    expect(
      bannameMatchedPayload.safeParse({ ...basePayload, action: 'alert', escalated: true }).success,
    ).toBe(true);
  });

  it('accepts player_id=null (player not yet resolved)', () => {
    expect(bannameMatchedPayload.safeParse({ ...basePayload, player_id: null }).success).toBe(true);
  });

  it('rejects an unknown action value', () => {
    expect(bannameMatchedPayload.safeParse({ ...basePayload, action: 'ban' }).success).toBe(false);
  });

  it('rejects a missing rule_id', () => {
    const { rule_id: _omit, ...rest } = basePayload;
    void _omit;
    expect(bannameMatchedPayload.safeParse(rest).success).toBe(false);
  });

  it('validatePayload dispatches banname.matched through its schema', () => {
    expect(validatePayload('banname.matched', basePayload).ok).toBe(true);
    expect(validatePayload('banname.matched', { ...basePayload, action: 'ban' }).ok).toBe(false);
  });
});

describe('squad history payload schemas', () => {
  const anna = { eos_id: 'a'.repeat(32), steam_id64: '76561198000000001', name: 'Anna' };
  const boris = { eos_id: 'b'.repeat(32), steam_id64: null, name: 'Boris' };
  const base = {
    team_id: 1,
    team_name: 'United States Army',
    squad_id: 3,
    squad_name: 'Alpha',
    creator: anna,
  };

  it('lists the three squad kinds in EVENT_TYPES', () => {
    expect(EVENT_TYPES).toEqual(
      expect.arrayContaining(['squad.created', 'squad.leader_changed', 'squad.disbanded']),
    );
  });

  it('accepts a created payload and rejects unknown keys', () => {
    expect(validatePayload('squad.created', base).ok).toBe(true);
    expect(squadCreatedPayload.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });

  it('accepts every leader change reason and rejects any other', () => {
    for (const reason of ['passed', 'left_squad', 'disconnected'] as const) {
      expect(
        validatePayload('squad.leader_changed', { ...base, from: anna, to: boris, reason }).ok,
      ).toBe(true);
    }
    expect(
      squadLeaderChangedPayload.safeParse({ ...base, from: anna, to: boris, reason: 'kicked' })
        .success,
    ).toBe(false);
  });

  it('accepts a disband with or without a known last leader', () => {
    expect(
      validatePayload('squad.disbanded', { ...base, last_leader: anna, creator_was_leader: true })
        .ok,
    ).toBe(true);
    expect(
      squadDisbandedPayload.safeParse({ ...base, last_leader: null, creator_was_leader: false })
        .success,
    ).toBe(true);
  });

  it('rejects a player reference without a 32-hex EOS id', () => {
    expect(squadPlayerRef.safeParse({ ...anna, eos_id: 'not-eos' }).success).toBe(false);
  });

  it('accepts a player actor on the envelope', () => {
    expect(
      eventEnvelope.safeParse({
        ...baseEnvelope,
        type: 'squad.created',
        actor: { kind: 'player', id: anna.eos_id },
        payload: base,
      }).success,
    ).toBe(true);
  });
});
