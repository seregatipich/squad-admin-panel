import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { describeServerApiError, serverErrorMessage } from './server-errors';

function apiError(status: number, body: unknown): ApiError {
  return new ApiError(
    '/api/v1/servers/x',
    status,
    typeof body === 'string' ? body : JSON.stringify(body),
  );
}

describe('describeServerApiError', () => {
  it('prefers the error code from the body over the status', () => {
    expect(describeServerApiError(apiError(409, { error: 'server_not_stoppable' }))).toBe(
      'Сервер сейчас нельзя остановить: он не запущен.',
    );
    expect(describeServerApiError(apiError(409, { error: 'server_status_changed' }))).toBe(
      'Состояние сервера изменилось, пока шёл запрос. Обновите страницу.',
    );
  });

  it('never shows the English message or the raw body', () => {
    const text = describeServerApiError(
      apiError(409, { error: 'port_conflict', message: 'One or more ports are already in use.' }),
    );
    expect(text).toBe('Один или несколько портов уже заняты другим сервером.');
    expect(describeServerApiError(apiError(500, 'boom'))).not.toMatch(/boom/);
  });

  it('falls back to a Russian caption per status for unknown codes', () => {
    expect(describeServerApiError(apiError(403, { error: 'something_new' }))).toBe(
      'Недостаточно прав для этого действия.',
    );
    expect(describeServerApiError(apiError(502, ''))).toBe(
      'Ошибка на стороне сервера панели. Подробности — в журнале API.',
    );
    expect(describeServerApiError(apiError(418, ''))).toBe('Запрос отклонён (HTTP 418).');
  });

  it('describes a transport failure as a lost API connection', () => {
    expect(describeServerApiError(new TypeError('Failed to fetch'))).toBe(
      'Не удалось связаться с API. Проверьте соединение.',
    );
  });
});

describe('serverErrorMessage', () => {
  it('returns null for an unknown or missing code', () => {
    expect(serverErrorMessage('nope')).toBeNull();
    expect(serverErrorMessage(undefined)).toBeNull();
  });
});
