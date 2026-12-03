import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError } from '@/test-support';
import {
  describeMarkError,
  describeUnbanError,
  fillPresenceDays,
  formatKd,
  isLedgerOnlyUnbanRefusal,
  isStaleMarkError,
  pickActiveBan,
  sendUnban,
  UNBAN_NOT_IN_GAME_NOTICE,
  UNBAN_REMOTE_LIST_NOTICE,
} from './player-card-helpers';

describe('fillPresenceDays', () => {
  it('ends on the UTC day of `now` and counts back exactly dayCount days', () => {
    const days = fillPresenceDays([], 3, new Date('2026-03-10T23:30:00.000Z'));
    expect(days.map((entry) => entry.day)).toEqual(['2026-03-08', '2026-03-09', '2026-03-10']);
  });

  it('keys days in UTC even when the local clock is already on the next day', () => {
    // 23:59 UTC is already tomorrow in UTC+3; the API's days stay UTC.
    const days = fillPresenceDays([], 2, new Date('2026-06-30T23:59:59.000Z'));
    expect(days.map((entry) => entry.day)).toEqual(['2026-06-29', '2026-06-30']);
  });

  it('crosses month and leap-day boundaries without skipping or repeating a day', () => {
    const days = fillPresenceDays([], 4, new Date('2028-03-02T00:00:00.000Z'));
    expect(days.map((entry) => entry.day)).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
      '2028-03-02',
    ]);
  });

  it('places the API rows by day and zero-fills the rest', () => {
    const days = fillPresenceDays(
      [{ day: '2026-03-09', online_seconds: 3600, boost_seconds: 600 }],
      3,
      new Date('2026-03-10T12:00:00.000Z'),
    );
    expect(days).toEqual([
      { day: '2026-03-08', online_seconds: 0, boost_seconds: 0 },
      { day: '2026-03-09', online_seconds: 3600, boost_seconds: 600 },
      { day: '2026-03-10', online_seconds: 0, boost_seconds: 0 },
    ]);
  });
});

describe('formatKd', () => {
  it('shows a dash when there are no deaths instead of the kill count', () => {
    expect(formatKd(12, 0)).toBe('—');
  });

  it('shows a dash when the dossier has no K/D', () => {
    expect(formatKd(null, 5)).toBe('—');
  });

  it('formats a real ratio with two decimals', () => {
    expect(formatKd(1.5, 4)).toBe('1.50');
  });
});

describe('pickActiveBan', () => {
  const ban = (id: string, serverId: string | null) => ({
    id,
    action_type: 'ban',
    reason: `r-${id}`,
    server: serverId ? { id: serverId, name: `name-${serverId}` } : null,
  });

  it('returns null when nothing is in force', () => {
    expect(pickActiveBan([], 'srv-1')).toBeNull();
    expect(pickActiveBan(undefined, 'srv-1')).toBeNull();
  });

  it('prefers the ban of the server the card was opened from', () => {
    const picked = pickActiveBan([ban('a', 'srv-2'), ban('b', 'srv-1')], 'srv-1');
    expect(picked).toEqual({
      id: 'b',
      action_type: 'ban',
      reason: 'r-b',
      server_name: 'name-srv-1',
    });
  });

  it('falls back to the newest ban, including one without a server', () => {
    expect(pickActiveBan([ban('a', null), ban('b', 'srv-2')], 'srv-1')?.id).toBe('a');
    expect(pickActiveBan([ban('a', null)], 'srv-1')?.server_name).toBeNull();
  });
});

describe('pickActiveBan with in_force', () => {
  const ban = (id: string, inForce?: boolean | null) => ({
    id,
    action_type: 'ban',
    reason: null,
    server: { id: 'srv-1', name: 'Main' },
    ...(inForce === undefined ? {} : { in_force: inForce }),
  });

  it('skips an expired ban the API marked in_force: false', () => {
    expect(pickActiveBan([ban('expired', false), ban('live', true)], 'srv-1')?.id).toBe('live');
    expect(pickActiveBan([ban('expired', false)], 'srv-1')).toBeNull();
  });

  it('keeps a ban from an older API that has no in_force key', () => {
    expect(pickActiveBan([ban('old')], 'srv-1')?.id).toBe('old');
  });
});

describe('sendUnban', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubRevert(body: unknown) {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))),
    );
  }

  it('returns the match-start notice when a Bans.cfg line was removed', async () => {
    stubRevert({ unbanned_in_game: true, removed_lines: 1 });
    await expect(sendUnban('a1', 'reason', false)).resolves.toBe(UNBAN_NOT_IN_GAME_NOTICE);
  });

  it('returns the published-list notice for a ban held only by the remote list', async () => {
    stubRevert({ unbanned_in_game: null, ledger_only_reason: 'remote_list' });
    const notice = await sendUnban('a1', 'reason', false);
    expect(notice).toBe(UNBAN_REMOTE_LIST_NOTICE);
    expect(notice?.title).toBe('Бан убран из списка панели; игра применит это при старте матча');
  });

  it('returns no notice for a ledger-only revert', async () => {
    stubRevert({ unbanned_in_game: null, ledger_only_reason: 'acknowledged' });
    await expect(sendUnban('a1', 'reason', true)).resolves.toBeNull();
  });
});

describe('describeUnbanError', () => {
  it('translates the revert route codes', () => {
    expect(describeUnbanError(apiError(403, { error: 'forbidden', required: ['ban'] }))).toBe(
      'Недостаточно прав для разбана.',
    );
    expect(describeUnbanError(apiError(409, { error: 'already_reverted' }))).toBe('Бан уже снят.');
    expect(describeUnbanError(apiError(502, { error: 'bans_cfg_unavailable' }))).toContain(
      'файл банов',
    );
  });

  it('tells the operator an external server ban must be removed on the server itself', () => {
    const text = describeUnbanError(apiError(409, { error: 'external_server_unban_unsupported' }));
    expect(text).toContain('внешний сервер');
    expect(text).toContain('Bans.cfg');
  });

  it('explains that a missing ban line leaves the ledger unchanged', () => {
    const text = describeUnbanError(apiError(409, { error: 'ban_line_not_found' }));
    expect(text).toContain('нет строки');
    expect(text).toContain('не изменена');
  });

  it('never leaks the raw API message', () => {
    const message = describeUnbanError(apiError(500, { error: 'boom' }));
    expect(message).not.toContain('/api/v1');
    expect(message).toBe('Сервер вернул ошибку (код 500).');
  });

  it('describes a network failure in Russian', () => {
    expect(describeUnbanError(new TypeError('Failed to fetch'))).toContain('Не удалось связаться');
  });
});

describe('isLedgerOnlyUnbanRefusal', () => {
  it('is true only for the refusals the operator can acknowledge', () => {
    expect(isLedgerOnlyUnbanRefusal(apiError(409, { error: 'ban_line_not_found' }))).toBe(true);
    expect(
      isLedgerOnlyUnbanRefusal(apiError(409, { error: 'external_server_unban_unsupported' })),
    ).toBe(true);
    expect(isLedgerOnlyUnbanRefusal(apiError(409, { error: 'already_reverted' }))).toBe(false);
    expect(isLedgerOnlyUnbanRefusal(apiError(502, { error: 'bans_cfg_unavailable' }))).toBe(false);
    expect(isLedgerOnlyUnbanRefusal(new TypeError('Failed to fetch'))).toBe(false);
  });
});

describe('describeMarkError / isStaleMarkError', () => {
  const envelope = (code: string) => ({ code, message: code, details: null, request_id: 'r1' });

  it('translates duplicate and missing mark codes', () => {
    expect(describeMarkError(apiError(409, envelope('mark_exists')))).toContain('уже стоит');
    expect(describeMarkError(apiError(404, envelope('not_found')))).toContain('уже снята');
  });

  it('flags only the out-of-sync codes as stale', () => {
    expect(isStaleMarkError(apiError(409, envelope('mark_exists')))).toBe(true);
    expect(isStaleMarkError(apiError(404, envelope('not_found')))).toBe(true);
    expect(isStaleMarkError(apiError(403, envelope('forbidden')))).toBe(false);
    expect(isStaleMarkError(new Error('x'))).toBe(false);
  });
});
