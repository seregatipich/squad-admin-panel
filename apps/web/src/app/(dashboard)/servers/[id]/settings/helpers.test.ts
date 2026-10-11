import { seedingSettingsResponse } from '@squad/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import {
  describeSettingsError,
  fetchValidated,
  licenseRestartRequired,
  sidecarEngineLabel,
  sidecarModeLabel,
  sidecarStatusPill,
} from './helpers';

describe('licenseRestartRequired (SRV-6 #45)', () => {
  it('is false when no license change is on record', () => {
    expect(licenseRestartRequired(null, true, '2026-07-01T10:00:00.000Z')).toBe(false);
    expect(licenseRestartRequired(null, false, null)).toBe(false);
  });

  it('is true when the license changed after the container started', () => {
    expect(
      licenseRestartRequired('2026-07-01T12:00:00.000Z', true, '2026-07-01T10:00:00.000Z'),
    ).toBe(true);
  });

  it('is true when a license is recorded but the container is not running', () => {
    expect(licenseRestartRequired('2026-07-01T12:00:00.000Z', false, null)).toBe(true);
    expect(licenseRestartRequired('2026-07-01T12:00:00.000Z', true, null)).toBe(true);
  });

  it('is false when the container started after the license change', () => {
    expect(
      licenseRestartRequired('2026-07-01T12:00:00.000Z', true, '2026-07-01T13:00:00.000Z'),
    ).toBe(false);
  });
});

describe('sidecarModeLabel (STATS-4 #71)', () => {
  it('names each of the three sidecar modes distinctly', () => {
    const titles = (['production', 'shadow', 'legacy'] as const).map(
      (m) => sidecarModeLabel(m).title,
    );
    expect(titles).toEqual(['Продакшен', 'Теневой режим', 'Штатный парсер']);
    expect(new Set(titles).size).toBe(3);
  });

  it('gives every mode a non-empty explanation', () => {
    for (const mode of ['production', 'shadow', 'legacy'] as const) {
      expect(sidecarModeLabel(mode).hint.length).toBeGreaterThan(0);
    }
  });
});

describe('sidecarStatusPill (STATS-4 #71)', () => {
  it('reads a missing heartbeat as "no signal", not as an error', () => {
    expect(sidecarStatusPill(null)).toEqual({ text: 'Нет сигнала', tone: 'neutral' });
  });

  it('maps a connected heartbeat to the green tone', () => {
    expect(
      sidecarStatusPill({ state: 'connected', last_change: '2026-07-27T10:00:00.000Z' }),
    ).toEqual({ text: 'RCON подключён', tone: 'green' });
  });

  it('maps a disconnected heartbeat to the amber tone', () => {
    expect(
      sidecarStatusPill({ state: 'disconnected', last_change: '2026-07-27T10:00:00.000Z' }),
    ).toEqual({ text: 'RCON отключён', tone: 'amber' });
  });
});

describe('sidecarEngineLabel', () => {
  it('names RNSquadJS whenever a sidecar runs', () => {
    expect(sidecarEngineLabel('production')).toBe('RNSquadJS');
    expect(sidecarEngineLabel('shadow')).toBe('RNSquadJS');
  });

  it('reports no sidecar in legacy mode', () => {
    expect(sidecarEngineLabel('legacy')).toBe('Не запущен');
  });
});

describe('describeSettingsError', () => {
  const answer = (body: unknown, status: number) =>
    new ApiError('/api/v1/servers/s', status, JSON.stringify(body));

  it('keeps a Russian message of the API, else maps the error code, else the status', () => {
    expect(describeSettingsError(answer({ message: 'м', error: 'e' }, 422))).toBe('м');
    expect(describeSettingsError(answer({ error: 'forbidden' }, 403))).toBe(
      'Недостаточно прав для этого действия.',
    );
    expect(describeSettingsError(answer({ error: 'server_running' }, 409))).toBe(
      'Порты меняются только на остановленном сервере.',
    );
    expect(describeSettingsError(new ApiError('/api/v1/servers/s', 502, '<html>'))).toBe(
      'Ошибка на стороне сервера панели. Подробности — в журнале API.',
    );
  });

  it('never shows the validator English message', () => {
    const text = describeSettingsError(
      answer({ error: 'Bad Request', message: 'body/game_port must be >= 1024' }, 400),
    );
    expect(text).toBe('Некорректные данные: проверьте введённые значения.');
  });

  it('keeps a Russian message of a failure that is not an API answer, else says the link is lost', () => {
    expect(describeSettingsError(new Error('Неожиданный ответ сервера: сервер'))).toBe(
      'Неожиданный ответ сервера: сервер',
    );
    expect(describeSettingsError(new Error('Failed to fetch'))).toBe(
      'Не удалось связаться с API. Проверьте соединение.',
    );
  });
});

describe('fetchValidated', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const stubBody = (body: string, status = 200) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(body, { status }))),
    );

  it('returns the parsed body when it matches the schema', async () => {
    stubBody(JSON.stringify({ seed_live_at: 60, seed_hysteresis: 5, extra: 1 }));
    expect(await fetchValidated('/x', seedingSettingsResponse, 'пороги')).toEqual({
      seed_live_at: 60,
      seed_hysteresis: 5,
    });
  });

  it('throws a Russian error naming the payload when the body drifts or is not JSON', async () => {
    stubBody(JSON.stringify({ seed_live_at: '60' }));
    await expect(fetchValidated('/x', seedingSettingsResponse, 'пороги')).rejects.toThrow(
      'Неожиданный ответ сервера: пороги',
    );
    stubBody('oops');
    await expect(fetchValidated('/x', seedingSettingsResponse, 'пороги')).rejects.toThrow(
      'Неожиданный ответ сервера: пороги',
    );
  });

  it('lets an error status through as an ApiError', async () => {
    stubBody(JSON.stringify({ error: 'forbidden' }), 403);
    await expect(fetchValidated('/x', seedingSettingsResponse, 'пороги')).rejects.toBeInstanceOf(
      ApiError,
    );
  });
});
