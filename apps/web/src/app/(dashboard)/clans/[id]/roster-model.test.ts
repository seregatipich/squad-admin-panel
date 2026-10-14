import { describe, expect, it } from 'vitest';
import {
  deriveCapabilities,
  formatOnlineDuration,
  type MeResponse,
  memberRoleLabel,
  priorityErrorMessage,
  transferLeadershipMessage,
} from './roster-model';

const manager: MeResponse = { player_id: 'p1', can_manage_clans: true };
const plainUser: MeResponse = { player_id: 'p2', can_manage_clans: false };

describe('priorityErrorMessage', () => {
  it('reports pool usage when the API returns it', () => {
    expect(priorityErrorMessage({ error: 'priority_pool_limit', used: 5, limit: 5 })).toBe(
      'Лимит пула приоритетов исчерпан (5 из 5)',
    );
  });

  it('drops the usage when the numbers are missing', () => {
    expect(priorityErrorMessage({ error: 'priority_pool_limit', used: 5 })).toBe(
      'Лимит пула приоритетов исчерпан',
    );
  });

  it('maps expiry and source conflict codes', () => {
    expect(priorityErrorMessage({ error: 'priority_expired' })).toBe('Срок приоритета клана истёк');
    expect(priorityErrorMessage({ error: 'priority_source_conflict' })).toBe(
      'Приоритет уже предоставлен через роль игрока',
    );
  });

  it('falls back to the generic clan reason for other codes', () => {
    expect(priorityErrorMessage({ error: 'player_already_in_clan' })).toBe(
      'Действие не выполнено: игрок уже состоит в клане',
    );
    expect(priorityErrorMessage({})).toBe('Действие не выполнено: неизвестная ошибка');
  });
});

describe('transferLeadershipMessage', () => {
  it('tells the leader they become a deputy', () => {
    expect(transferLeadershipMessage(true, 'Рэмбо')).toBe(
      'Рэмбо станет главой клана, а вы — заместителем.',
    );
  });

  it('does not tell an administrator who is not the leader that they are demoted', () => {
    expect(transferLeadershipMessage(false, 'Рэмбо')).toBe(
      'Рэмбо станет главой клана. Текущий глава станет заместителем.',
    );
  });
});

describe('memberRoleLabel', () => {
  it('translates the three clan roles and passes unknown ones through', () => {
    expect(memberRoleLabel('leader')).toBe('Глава');
    expect(memberRoleLabel('deputy')).toBe('Зам');
    expect(memberRoleLabel('member')).toBe('Участник');
    expect(memberRoleLabel('custom')).toBe('custom');
  });
});

describe('formatOnlineDuration', () => {
  it.each([
    [0, '—'],
    [-5, '—'],
    [Number.NaN, '—'],
    [Number.POSITIVE_INFINITY, '—'],
    [59, '0 мин'],
    [60, '1 мин'],
    [3599, '59 мин'],
    [3600, '1 ч'],
    [7384, '2 ч'],
  ])('formats %s seconds as %s', (seconds, expected) => {
    expect(formatOnlineDuration(seconds)).toBe(expected);
  });
});

describe('deriveCapabilities', () => {
  it('gives a clan manager full control without making them the leader', () => {
    expect(deriveCapabilities(manager, null)).toEqual({
      canManageFull: true,
      canAdd: true,
      canRemoveMembers: true,
      canTogglePriority: true,
      isLeader: false,
    });
  });

  it('treats a global manager with full clan rights as an administrator, not the leader', () => {
    expect(deriveCapabilities(manager, 'full').isLeader).toBe(false);
  });

  it('recognises the leader by the server-computed manage level', () => {
    expect(deriveCapabilities(plainUser, 'full')).toEqual({
      canManageFull: true,
      canAdd: true,
      canRemoveMembers: true,
      canTogglePriority: true,
      isLeader: true,
    });
  });

  it('lets a deputy add, remove and toggle priority but not manage fully', () => {
    expect(deriveCapabilities(plainUser, 'deputy')).toEqual({
      canManageFull: false,
      canAdd: true,
      canRemoveMembers: true,
      canTogglePriority: true,
      isLeader: false,
    });
  });

  it('denies everything to a viewer without rights, and while /me is unknown', () => {
    const none = {
      canManageFull: false,
      canAdd: false,
      canRemoveMembers: false,
      canTogglePriority: false,
      isLeader: false,
    };
    expect(deriveCapabilities(plainUser, null)).toEqual(none);
    expect(deriveCapabilities(null, null)).toEqual(none);
  });
});
