import { describe, expect, it } from 'vitest';
import {
  formatExpiryShort,
  matchesQuery,
  mergeRows,
  type PlayerRoleRow,
  parseSegment,
  quickExpiryDate,
  type RoleInfo,
  roleSegment,
  rolesOfSegment,
  segmentCount,
} from './player-roles';

function role(name: string, extra: Partial<RoleInfo> = {}): RoleInfo {
  return { id: name, name, color: 'blue', is_system_role: false, ...extra };
}

function row(id: string, lastSeen: string): PlayerRoleRow {
  return {
    id,
    steam_id64: `7656${id}`,
    canonical_name: id,
    last_seen_at: lastSeen,
    role: { id: 'r', name: 'VIP', color: 'amber' },
    role_expires_at: null,
    role_comment: null,
  };
}

const ROLES = [
  role('Owner', { panel_access: true, assigned_users_count: 1 }),
  role('Moderator', { squad_permissions: ['canseeadminchat', 'kick'], assigned_users_count: 3 }),
  role('VIP', { squad_permissions: ['reserve'], assigned_users_count: 20 }),
  role('Cameraman', { assigned_users_count: 2 }),
];

describe('player role segments (§4b.1)', () => {
  it('puts panel access or canseeadminchat into staff and the rest into VIP', () => {
    expect(ROLES.map(roleSegment)).toEqual(['staff', 'staff', 'vip', 'vip']);
    expect(rolesOfSegment(ROLES, 'staff').map((r) => r.name)).toEqual(['Owner', 'Moderator']);
    expect(rolesOfSegment(ROLES, 'all')).toHaveLength(4);
  });

  it('counts a segment as the sum of its roles', () => {
    expect(segmentCount(ROLES, 'staff')).toBe(4);
    expect(segmentCount(ROLES, 'vip')).toBe(22);
    expect(segmentCount(ROLES, 'all')).toBe(26);
  });

  it('reads an unknown segment as «all»', () => {
    expect(parseSegment('vip')).toBe('vip');
    expect(parseSegment('персонал')).toBe('all');
    expect(parseSegment(null)).toBe('all');
  });
});

describe('mergeRows (§4b.2)', () => {
  it('merges per-role pages newest first without duplicates', () => {
    const merged = mergeRows([
      [row('a', '2026-11-20T10:00:00Z'), row('b', '2026-11-18T10:00:00Z')],
      [row('c', '2026-11-21T10:00:00Z'), row('a', '2026-11-20T10:00:00Z')],
    ]);
    expect(merged.map((r) => r.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('matchesQuery', () => {
  it('finds by nickname part or by the whole SteamID64', () => {
    expect(matchesQuery(row('Волк', '2026-11-20T10:00:00Z'), 'вол')).toBe(true);
    expect(matchesQuery(row('x', '2026-11-20T10:00:00Z'), '7656x')).toBe(true);
    expect(matchesQuery(row('x', '2026-11-20T10:00:00Z'), '7656')).toBe(false);
  });
});

describe('formatExpiryShort', () => {
  const now = Date.parse('2026-11-22T12:00:00Z');

  it('writes a permanent grant as «бессрочно»', () => {
    expect(formatExpiryShort(null, now)).toEqual({ text: 'бессрочно', soon: false });
  });

  it('shows the UTC day and the days left, flagging a week or less', () => {
    expect(formatExpiryShort('2026-11-28T23:59:59.999Z', now)).toEqual({
      text: 'до 28.11 · 7 дн.',
      soon: true,
    });
    expect(formatExpiryShort('2026-12-31T23:59:59.999Z', now)).toEqual({
      text: 'до 31.12 · 40 дн.',
      soon: false,
    });
  });

  it('marks a past expiry awaiting the sweep', () => {
    expect(formatExpiryShort('2026-11-01T00:00:00Z', now).text).toBe('истекла');
  });
});

describe('quickExpiryDate (§4b.6)', () => {
  it('counts days from today in UTC', () => {
    expect(quickExpiryDate(7, new Date('2026-11-22T23:30:00Z'))).toBe('2026-11-29');
    expect(quickExpiryDate(30, new Date('2026-11-22T00:10:00Z'))).toBe('2026-12-22');
  });
});
