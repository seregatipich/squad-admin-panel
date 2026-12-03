import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BanView } from '@/lib/data/bans';
import { apiError } from '@/test-support';
import {
  banScopeText,
  describeMarkError,
  describeUnbanError,
  fillPresenceDays,
  formatKd,
  isStaleMarkError,
  pickActiveBan,
  sendUnban,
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

const envelope = (code: string) => ({ code, message: code, details: null, request_id: 'r1' });

function banView(id: number, serverId: string | null): BanView {
  return {
    id,
    player_id: 42,
    steam_id: null,
    eos_id: null,
    player_name: null,
    server_id: serverId,
    reason_code: null,
    reason: `r-${id}`,
    kick_message: `r-${id}`,
    expires_at: null,
    source: 'panel',
    source_ref: null,
    created_by_player_id: 7,
    created_by_service_account_id: null,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    revoked_at: null,
    revoked_by_player_id: null,
    revoked_by_service_account_id: null,
    revoke_reason: null,
  };
}

describe('pickActiveBan', () => {
  it('returns null when nothing is in force', () => {
    expect(pickActiveBan([], 'srv-1')).toBeNull();
    expect(pickActiveBan(undefined, 'srv-1')).toBeNull();
  });

  it('prefers the ban of the server the card was opened from', () => {
    const picked = pickActiveBan([banView(1, 'srv-2'), banView(2, 'srv-1')], 'srv-1');
    expect(picked).toEqual({ id: 2, reason: 'r-2', server_id: 'srv-1', expires_at: null });
  });

  it('then a global ban, then any other', () => {
    expect(pickActiveBan([banView(1, 'srv-2'), banView(2, null)], 'srv-1')?.id).toBe(2);
    expect(pickActiveBan([banView(1, 'srv-2')], 'srv-1')?.id).toBe(1);
  });
});

describe('banScopeText', () => {
  it('names the scope relative to the open server', () => {
    expect(banScopeText({ server_id: null }, 'srv-1')).toBe('на всех серверах');
    expect(banScopeText({ server_id: 'srv-1' }, 'srv-1')).toBe('на этом сервере');
    expect(banScopeText({ server_id: 'srv-2' }, 'srv-1')).toBe('на другом сервере');
  });
});

describe('sendUnban', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('lifts the ban with DELETE /bans/{id} and only the reason in the body', async () => {
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response(JSON.stringify(banView(5, null)), { status: 200 })),
    );
    vi.stubGlobal('fetch', fetchMock);
    await sendUnban(5, 'ошибка');
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toContain('/api/v1/bans/5');
    expect(init?.method).toBe('DELETE');
    expect(JSON.parse(String(init?.body))).toEqual({ reason: 'ошибка' });
  });
});

describe('describeUnbanError', () => {
  it('translates the revoke route codes', () => {
    expect(describeUnbanError(apiError(403, envelope('forbidden')))).toBe(
      'Недостаточно прав для разбана.',
    );
    expect(describeUnbanError(apiError(409, envelope('ban_revoked')))).toContain('уже снят');
    expect(describeUnbanError(apiError(404, envelope('not_found')))).toContain('не найден');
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

describe('describeMarkError / isStaleMarkError', () => {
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
