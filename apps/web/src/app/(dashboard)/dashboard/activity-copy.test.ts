import { describe, expect, it } from 'vitest';
import {
  contextFacts,
  describeActivity,
  describeOutcome,
  matchesActivityFilter,
} from './activity-copy';
import type { AuditRow } from './types';

const SERVERS = new Map([['s1', 'Первый']]);

function row(patch: Partial<AuditRow> & Pick<AuditRow, 'action_type'>): AuditRow {
  return {
    id: 'a1',
    created_at: '2026-08-22T10:00:00.000Z',
    actor_kind: 'system',
    target_type: null,
    target_id: null,
    status_code: 200,
    ...patch,
  };
}

describe('describeActivity', () => {
  it('says the panel cleaned Docker on this computer, and names the subsystem', () => {
    const story = describeActivity(
      row({
        actor_system_label: 'auto-prune',
        action_type: 'host.docker_prune',
        target_type: 'host',
        target_id: 'localhost',
        status_code: 200,
        context: { reclaimed_human: '1.2 GB' },
      }),
      SERVERS,
    );

    expect(story.actor).toBe('Панель');
    expect(story.kind).toBe('system');
    expect(story.source).toBe('автоочистка диска');
    expect(story.phrase).toBe('убрала неиспользуемые образы Docker');
    expect(story.target).toEqual({
      text: 'этом компьютере',
      href: null,
      quoted: false,
      place: true,
    });
    expect(story.detail).toBe('освобождено 1.2 GB');
    expect(story.outcome).toBeNull();
  });

  it('uses the player name and the server name the dashboard already loaded', () => {
    const story = describeActivity(
      row({
        actor_kind: 'steam',
        actor_name: 'Kot_31',
        actor_player_id: '11111111-1111-4111-8111-111111111111',
        action_type: 'server.restart',
        target_type: 'server',
        target_id: 's1',
      }),
      SERVERS,
    );

    expect(story.actor).toBe('Kot_31');
    expect(story.kind).toBe('user');
    expect(story.source).toBeNull();
    expect(story.viaToken).toBe(false);
    expect(story.actorHref).toBe('/all-players/11111111-1111-4111-8111-111111111111');
    expect(story.phrase).toBe('перезапустил сервер');
    expect(story.target).toEqual({
      text: 'Первый',
      href: '/servers/s1',
      quoted: true,
      place: false,
    });
  });

  it('calls a person without a stored name an operator, and keeps a non-uuid id whole', () => {
    const story = describeActivity(
      row({
        actor_kind: 'steam',
        action_type: 'server.restart',
        target_type: 'server',
        target_id: 'abcdef1234',
      }),
      SERVERS,
    );

    expect(story.actor).toBe('Оператор');
    expect(story.actorHref).toBeNull();
    expect(story.target?.text).toBe('abcdef1234');
    expect(story.target?.href).toBeNull();
  });

  it('shortens a server uuid and links it, and does not shorten days:30', () => {
    const uuid = describeActivity(
      row({
        action_type: 'server.restart',
        target_type: 'server',
        target_id: 'c674f105-0824-42df-ac5e-8d043125766f',
      }),
      SERVERS,
    );
    expect(uuid.target).toMatchObject({
      text: 'c674f105',
      href: '/servers/c674f105-0824-42df-ac5e-8d043125766f',
      quoted: false,
    });

    const days = describeActivity(
      row({
        actor_kind: 'steam',
        action_type: 'settings.chat_flags.retention',
        target_type: 'chat_flags',
        target_id: 'days:30',
      }),
      SERVERS,
    );
    expect(days.phrase).toBe('изменил срок хранения флагов чата');
    expect(days.target).toMatchObject({ text: '30 дней', place: true });
  });

  it('names a request with no login as a guest, not as the panel', () => {
    const story = describeActivity(
      row({ actor_system_label: 'http-anonymous', action_type: 'whitelist.application.create' }),
      SERVERS,
    );
    expect(story.actor).toBe('Гость');
    expect(story.kind).toBe('guest');
    expect(story.source).toBeNull();
    expect(story.phrase).toBe('создал заявку');
  });

  it('mentions an API token and keeps an unknown action readable', () => {
    const story = describeActivity(
      row({
        actor_kind: 'steam',
        actor_name: 'Kot_31',
        actor_token_id: 'token-1',
        action_type: 'totally.unknown_thing',
      }),
      SERVERS,
    );
    expect(story.viaToken).toBe(true);
    expect(story.kind).toBe('user');
    expect(story.phrase).toBe('выполнил «totally unknown thing»');
    expect(story.phrase).not.toContain('unknown_thing');
  });

  it('names a ban and a finished setup, and skips a zero disk reclaim', () => {
    const ban = describeActivity(
      row({
        action_type: 'player.ban',
        target_type: 'player',
        target_id: '019a0000-0000-7000-8000-000000000001',
      }),
      SERVERS,
    );
    expect(ban.phrase).toBe('забанила игрока');
    expect(ban.target).toMatchObject({
      text: '019a0000',
      href: '/all-players/019a0000-0000-7000-8000-000000000001',
    });

    const setup = describeActivity(
      row({ actor_kind: 'steam', actor_name: 'МойНик', action_type: 'setup.complete' }),
      SERVERS,
    );
    expect(setup.phrase).toBe('завершил первоначальную настройку');
    expect(setup.phrase).not.toContain('setup');

    const empty = describeActivity(
      row({
        action_type: 'host.docker_prune',
        target_type: 'host',
        target_id: 'localhost',
        context: { reclaimed_human: '0B' },
      }),
      SERVERS,
    );
    expect(empty.detail).toBeNull();
  });

  it('shows a short error from the context only when the call failed', () => {
    const failed = describeActivity(
      row({
        action_type: 'host.docker_prune',
        target_type: 'host',
        target_id: 'localhost',
        status_code: 502,
        context: { error: 'диск не ответил' },
      }),
      SERVERS,
    );
    expect(failed.detail).toBe('диск не ответил');
    expect(failed.outcome?.label).toBe('Не удалось');

    const ok = describeActivity(
      row({
        action_type: 'server.restart',
        status_code: 200,
        context: { error: 'это не ошибка запроса' },
      }),
      SERVERS,
    );
    expect(ok.detail).toBeNull();
    expect(ok.outcome).toBeNull();
  });
});

describe('contextFacts', () => {
  it('keeps short facts and drops a zero reclaim and request noise', () => {
    expect(
      contextFacts({
        reclaimed_human: '1.2 GB',
        error: 'диск не ответил',
        userAgent: 'curl',
        requestId: 'req-1',
        statusCode: 502,
        reclaimed_bytes: 0,
        duration_ms: 2,
      }),
    ).toEqual([
      { label: 'Освобождено', value: '1.2 GB' },
      { label: 'Ошибка', value: 'диск не ответил' },
      { label: 'Длительность', value: '2 мс' },
    ]);
    expect(contextFacts({ reclaimed_human: '0B', reclaimed_bytes: 0 })).toEqual([]);
  });
});

describe('describeOutcome', () => {
  it('stays quiet on success and names a rejection', () => {
    expect(describeOutcome(null)).toBeNull();
    expect(describeOutcome(200)).toBeNull();
    expect(describeOutcome(204)).toBeNull();
    expect(describeOutcome(403)?.label).toBe('Нет доступа');
    expect(describeOutcome(400)?.label).toBe('Отклонено');
    expect(describeOutcome(502)?.tone).toBe('crit');
  });
});

describe('matchesActivityFilter', () => {
  const person = row({ actor_kind: 'steam', action_type: 'server.restart', status_code: 200 });
  const panel = row({
    action_type: 'host.docker_prune',
    status_code: 502,
  });

  it('puts a user under «Пользователь» and a host action under «Система»', () => {
    expect(matchesActivityFilter(person, 'user')).toBe(true);
    expect(matchesActivityFilter(panel, 'user')).toBe(false);
    expect(matchesActivityFilter(panel, 'infra')).toBe(true);
    expect(matchesActivityFilter(person, 'server')).toBe(true);
    expect(matchesActivityFilter(panel, 'errors')).toBe(true);
    expect(matchesActivityFilter(person, 'errors')).toBe(false);
  });
});
