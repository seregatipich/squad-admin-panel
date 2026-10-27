import { describe, expect, it, vi } from 'vitest';
import {
  buildClanGuardMessage,
  type ClanGuardTickDeps,
  findImpostorMatch,
  matchProtectedTag,
  type OnlinePlayer,
  type ProtectedClan,
  runClanGuardTick,
} from '../../src/clan-guard/tick.js';

const NOW = new Date('2026-07-14T12:00:00.000Z');

function makeClan(overrides: Partial<ProtectedClan> = {}): ProtectedClan {
  return {
    id: 'clan-1',
    name: 'Test Clan',
    tags: ['[TST]'],
    memberPlayerIds: new Set<string>(),
    ...overrides,
  };
}

function makePlayer(overrides: Partial<OnlinePlayer> = {}): OnlinePlayer {
  return {
    playerId: 'player-1',
    serverId: 'server-1',
    eosId: 'eos-1',
    name: '[TST] Impostor',
    connectedAt: new Date('2026-07-14T11:00:00.000Z'),
    hasPanelAccess: false,
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ClanGuardTickDeps> = {}): ClanGuardTickDeps {
  return {
    now: NOW,
    loadSettings: vi.fn().mockResolvedValue({ enabled: true, gracePeriodSeconds: 300 }),
    loadProtectedClans: vi.fn().mockResolvedValue([makeClan()]),
    loadOnlinePlayers: vi.fn().mockResolvedValue([makePlayer()]),
    findLastWarn: vi.fn().mockResolvedValue(null),
    hasRecordedKick: vi.fn().mockResolvedValue(false),
    sendRconCommand: vi.fn().mockResolvedValue('replied'),
    recordModerationAction: vi.fn().mockResolvedValue(undefined),
    writeAuditEntry: vi.fn().mockResolvedValue(undefined),
    diag: { emit: vi.fn().mockResolvedValue(undefined) },
    ...overrides,
  };
}

describe('matchProtectedTag', () => {
  it('matches case-insensitive prefix when tag is stored wrapped', () => {
    expect(matchProtectedTag('[abc] Player', '[ABC]')).toBe(true);
  });

  it('does not match a non-prefix occurrence of the tag', () => {
    expect(matchProtectedTag('Player [ABC]', '[ABC]')).toBe(false);
  });

  it('matches a bare tag re-wrapped in brackets against a bracketed name', () => {
    expect(matchProtectedTag('[TST] Impostor', 'TST')).toBe(true);
  });

  it('does not match a bare tag occurring mid-name', () => {
    expect(matchProtectedTag('Some TST Player', 'TST')).toBe(false);
  });

  it('does not match a bare tag that is only the start of a longer word (#17)', () => {
    expect(matchProtectedTag('Altair', 'ALT')).toBe(false);
    expect(matchProtectedTag('Ruslan', 'RU')).toBe(false);
    expect(matchProtectedTag('rush_pro', 'RU')).toBe(false);
    expect(matchProtectedTag('Русич', 'РУ')).toBe(false);
    expect(matchProtectedTag('RU2Player', 'RU')).toBe(false);
  });

  it('matches a bare tag worn as a separate leading word (#17)', () => {
    expect(matchProtectedTag('ALT Player', 'ALT')).toBe(true);
    expect(matchProtectedTag('alt|Player', 'ALT')).toBe(true);
    expect(matchProtectedTag('RU_Impostor', 'RU')).toBe(true);
    expect(matchProtectedTag('  RU', 'RU')).toBe(true);
  });

  it('keeps matching a tag stored with its own trailing symbol as a plain prefix', () => {
    expect(matchProtectedTag('[ABC]Player', '[ABC]')).toBe(true);
    expect(matchProtectedTag('=ALT=Player', '=ALT=')).toBe(true);
  });

  it('matches a tag padded with zero-width characters or combining marks', () => {
    expect(matchProtectedTag('[T\u200BST] Impostor', '[TST]')).toBe(true);
    expect(matchProtectedTag('\uFEFF[TST] Impostor', '[TST]')).toBe(true);
    expect(matchProtectedTag('[TS\u0301T] Impostor', '[TST]')).toBe(true);
    expect(matchProtectedTag('A\u200DBC Player', 'ABC')).toBe(true);
  });

  it('matches a tag written in fullwidth letters or with a non-breaking space', () => {
    expect(matchProtectedTag('［ＴＳＴ］ Impostor', '[TST]')).toBe(true);
    expect(matchProtectedTag('\u00A0[TST] Impostor', '[TST]')).toBe(true);
  });

  it('returns false for an empty tag', () => {
    expect(matchProtectedTag('[TST] Player', '')).toBe(false);
  });
});

describe('findImpostorMatch', () => {
  it('finds a match and skips clans the player is a member of', () => {
    const clans = [makeClan({ id: 'clan-1', tags: ['[TST]'], memberPlayerIds: new Set(['p1']) })];
    expect(findImpostorMatch('[TST] Member', clans, 'p1')).toBeNull();
    expect(findImpostorMatch('[TST] Impostor', clans, 'p2')).toEqual({
      clanId: 'clan-1',
      clanName: 'Test Clan',
      tag: '[TST]',
    });
  });
});

describe('buildClanGuardMessage', () => {
  it('builds a single-line Russian message with no CR/LF', () => {
    const message = buildClanGuardMessage('[TST]', 'Test Clan');
    expect(message).toBe('Тег [TST] защищён кланом Test Clan. Смените ник.');
    expect(message).not.toMatch(/[\r\n]/);
  });
});

describe('runClanGuardTick', () => {
  it('kill-switch: enabled=false skips the tick with no further queries or RCON', async () => {
    const deps = makeDeps({
      loadSettings: vi.fn().mockResolvedValue({ enabled: false, gracePeriodSeconds: 300 }),
    });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: true, warned: 0, kicked: 0, errors: 0 });
    expect(deps.loadProtectedClans).not.toHaveBeenCalled();
    expect(deps.loadOnlinePlayers).not.toHaveBeenCalled();
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'clan_guard.skipped_disabled' }),
    );
  });

  it('first detection: warns exactly once and records a moderation_actions warn row, no kick', async () => {
    const deps = makeDeps();
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 1, kicked: 0, errors: 0 });
    expect(deps.sendRconCommand).toHaveBeenCalledTimes(1);
    expect(deps.sendRconCommand).toHaveBeenCalledWith({
      serverId: 'server-1',
      command: 'AdminWarn',
      args: ['eos-1', 'Тег [TST] защищён кланом Test Clan. Смените ник.'],
    });
    expect(deps.recordModerationAction).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'warn', clanId: 'clan-1', tag: '[TST]' }),
    );
    expect(deps.writeAuditEntry).toHaveBeenCalledTimes(1);
    expect(deps.writeAuditEntry).toHaveBeenCalledWith({
      playerId: 'player-1',
      serverId: 'server-1',
      phase: 'warn',
      clanId: 'clan-1',
      message: 'Тег [TST] защищён кланом Test Clan. Смените ник.',
    });
    expect(deps.sendRconCommand).not.toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminKick' }),
    );
  });

  it.each(['not_sent', 'pending', 'rejected', 'enqueue_failed'] as const)(
    'leaves no warn marker when the warn ends %s, so the next tick retries and no kick follows (#192)',
    async (delivery) => {
      const deps = makeDeps({ sendRconCommand: vi.fn().mockResolvedValue(delivery) });

      const result = await runClanGuardTick(deps);

      expect(result).toEqual({ skipped: false, warned: 0, kicked: 0, errors: 0 });
      expect(deps.recordModerationAction).not.toHaveBeenCalled();
      expect(deps.writeAuditEntry).not.toHaveBeenCalled();
      expect(deps.diag.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'clan_guard.warn_undelivered',
          payload: expect.objectContaining({ delivery }),
        }),
      );
    },
  );

  it('starts the grace period for a warn whose delivery is ambiguous after it may have reached the game', async () => {
    const deps = makeDeps({ sendRconCommand: vi.fn().mockResolvedValue('indeterminate') });

    const result = await runClanGuardTick(deps);

    expect(result.warned).toBe(1);
    expect(deps.recordModerationAction).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'warn' }),
    );
  });

  it('warn older than grace: kicks and records phase kick + audit entry', async () => {
    const lastWarnAt = new Date('2026-07-14T11:54:00.000Z'); // 6 min before NOW
    const deps = makeDeps({ findLastWarn: vi.fn().mockResolvedValue({ createdAt: lastWarnAt }) });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 0, kicked: 1, errors: 0 });
    expect(deps.sendRconCommand).toHaveBeenCalledWith({
      serverId: 'server-1',
      command: 'AdminKick',
      args: ['eos-1', 'Тег [TST] защищён кланом Test Clan. Смените ник.'],
    });
    expect(deps.recordModerationAction).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'kick' }),
    );
    expect(deps.writeAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ playerId: 'player-1', clanId: 'clan-1', phase: 'kick' }),
    );
  });

  it.each(['not_sent', 'pending', 'rejected', 'enqueue_failed'] as const)(
    'leaves no kick row when the kick ends %s, so the next tick sends it again (#192)',
    async (delivery) => {
      const lastWarnAt = new Date('2026-07-14T11:54:00.000Z');
      const deps = makeDeps({
        findLastWarn: vi.fn().mockResolvedValue({ createdAt: lastWarnAt }),
        sendRconCommand: vi.fn().mockResolvedValue(delivery),
      });

      const result = await runClanGuardTick(deps);

      expect(result).toEqual({ skipped: false, warned: 0, kicked: 0, errors: 0 });
      expect(deps.recordModerationAction).not.toHaveBeenCalled();
      expect(deps.writeAuditEntry).not.toHaveBeenCalled();
      expect(deps.diag.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'clan_guard.kick_undelivered',
          payload: expect.objectContaining({ delivery }),
        }),
      );
    },
  );

  it('records the kick whose delivery is ambiguous after it may have reached the game (#192)', async () => {
    const lastWarnAt = new Date('2026-07-14T11:54:00.000Z');
    const deps = makeDeps({
      findLastWarn: vi.fn().mockResolvedValue({ createdAt: lastWarnAt }),
      sendRconCommand: vi.fn().mockResolvedValue('indeterminate'),
    });

    const result = await runClanGuardTick(deps);

    expect(result.kicked).toBe(1);
    expect(deps.recordModerationAction).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'kick' }),
    );
  });

  it('warn younger than grace: no kick, no duplicate warn', async () => {
    const lastWarnAt = new Date('2026-07-14T11:58:00.000Z'); // 2 min before NOW, grace=300s
    const deps = makeDeps({ findLastWarn: vi.fn().mockResolvedValue({ createdAt: lastWarnAt }) });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 0, kicked: 0, errors: 0 });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.recordModerationAction).not.toHaveBeenCalled();
  });

  it('clan member wearing their own clan tag is left untouched', async () => {
    const deps = makeDeps({
      loadProtectedClans: vi
        .fn()
        .mockResolvedValue([makeClan({ memberPlayerIds: new Set(['player-1']) })]),
    });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 0, kicked: 0, errors: 0 });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
    expect(deps.recordModerationAction).not.toHaveBeenCalled();
  });

  it('panel_access holder past grace is re-warned, never kicked, no duplicate ledger row', async () => {
    const lastWarnAt = new Date('2026-07-14T11:54:00.000Z');
    const deps = makeDeps({
      loadOnlinePlayers: vi.fn().mockResolvedValue([makePlayer({ hasPanelAccess: true })]),
      findLastWarn: vi.fn().mockResolvedValue({ createdAt: lastWarnAt }),
    });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 1, kicked: 0, errors: 0 });
    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminWarn' }),
    );
    expect(deps.sendRconCommand).not.toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminKick' }),
    );
    expect(deps.recordModerationAction).not.toHaveBeenCalled();
  });

  it('re-sends the kick but writes no second ledger or audit row once the session has a kick', async () => {
    const lastWarnAt = new Date('2026-07-14T11:54:00.000Z');
    const deps = makeDeps({
      findLastWarn: vi.fn().mockResolvedValue({ createdAt: lastWarnAt }),
      hasRecordedKick: vi.fn().mockResolvedValue(true),
    });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 0, kicked: 1, errors: 0 });
    expect(deps.sendRconCommand).toHaveBeenCalledWith(
      expect.objectContaining({ command: 'AdminKick' }),
    );
    expect(deps.recordModerationAction).not.toHaveBeenCalled();
    expect(deps.writeAuditEntry).not.toHaveBeenCalled();
  });

  it('clan with is_tag_protected=false is ignored (not in loadProtectedClans result)', async () => {
    const deps = makeDeps({ loadProtectedClans: vi.fn().mockResolvedValue([]) });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 0, kicked: 0, errors: 0 });
    expect(deps.loadOnlinePlayers).not.toHaveBeenCalled();
  });

  it('skips a player with null eosId without throwing', async () => {
    const deps = makeDeps({
      loadOnlinePlayers: vi.fn().mockResolvedValue([makePlayer({ eosId: null })]),
    });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 0, kicked: 0, errors: 0 });
    expect(deps.sendRconCommand).not.toHaveBeenCalled();
  });

  it('writes the warn marker only after the warn was sent and read back (#192)', async () => {
    const calls: string[] = [];
    const deps = makeDeps({
      recordModerationAction: vi.fn(async () => {
        calls.push('ledger');
      }),
      sendRconCommand: vi.fn(async () => {
        calls.push('rcon');
        return 'replied' as const;
      }),
    });
    await runClanGuardTick(deps);
    expect(calls).toEqual(['rcon', 'ledger']);
  });

  it('counts no warn and writes no audit entry when the marker write fails after the send', async () => {
    const deps = makeDeps({
      recordModerationAction: vi.fn().mockRejectedValue(new Error('insert failed')),
    });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 0, kicked: 0, errors: 1 });
    expect(deps.writeAuditEntry).not.toHaveBeenCalled();
  });

  it('an RCON failure on one player does not abort processing of the rest', async () => {
    const deps = makeDeps({
      loadOnlinePlayers: vi
        .fn()
        .mockResolvedValue([
          makePlayer({ playerId: 'player-1', eosId: 'eos-1' }),
          makePlayer({ playerId: 'player-2', eosId: 'eos-2', name: '[TST] Second' }),
        ]),
      sendRconCommand: vi
        .fn()
        .mockRejectedValueOnce(new Error('rcon down'))
        .mockResolvedValueOnce('replied'),
    });
    const result = await runClanGuardTick(deps);
    expect(result).toEqual({ skipped: false, warned: 1, kicked: 0, errors: 1 });
    expect(deps.sendRconCommand).toHaveBeenCalledTimes(2);
    expect(deps.diag.emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'clan_guard.player_failed' }),
    );
  });

  it('calls findLastWarn scoped by the session connectedAt (rejoin restarts the cycle)', async () => {
    const connectedAt = new Date('2026-07-14T11:30:00.000Z');
    const deps = makeDeps({
      loadOnlinePlayers: vi.fn().mockResolvedValue([makePlayer({ connectedAt })]),
    });
    await runClanGuardTick(deps);
    expect(deps.findLastWarn).toHaveBeenCalledWith('player-1', 'server-1', connectedAt);
  });
});
