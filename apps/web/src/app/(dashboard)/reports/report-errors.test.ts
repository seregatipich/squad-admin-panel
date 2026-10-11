import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { describeReportError } from './report-errors';

function apiError(status: number, body: unknown): ApiError {
  return new ApiError(
    '/api/v1/reports/r1',
    status,
    typeof body === 'string' ? body : JSON.stringify(body),
  );
}

describe('describeReportError', () => {
  it.each([
    ['target_offline', 'Игрок сейчас не на сервере'],
    ['alt_details_forbidden', 'Нет права просматривать данные об альтернативных аккаунтах.'],
    ['invalid_alt_selection', 'Выбраны аккаунты, не подтверждённые как альтернативные.'],
    ['report_status_changed', 'Статус жалобы уже изменил другой обработчик'],
  ])('maps the %s code to a Russian sentence', (code, text) => {
    expect(describeReportError(apiError(409, { error: code }))).toContain(text);
  });

  it('falls back to a generic Russian caption with the status for an unknown code', () => {
    expect(describeReportError(apiError(500, { error: 'brand_new_code' }))).toBe(
      'Не удалось выполнить действие (HTTP 500).',
    );
    expect(describeReportError(apiError(502, 'not json'))).toBe(
      'Не удалось выполнить действие (HTTP 502).',
    );
  });

  it('keeps the message of a non-API failure', () => {
    expect(describeReportError(new Error('Failed to fetch'))).toBe('Failed to fetch');
  });
});
