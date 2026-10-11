import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { describeApiError, describeHostActionError, describeKnownError } from './api-error-text';

function apiError(status: number, body: unknown): ApiError {
  return new ApiError('/api/v1/x', status, typeof body === 'string' ? body : JSON.stringify(body));
}

describe('describeApiError', () => {
  const messages = { squad_message_failed: 'Не удалось доставить сообщение никому из отряда' };

  it('maps a known machine code to its Russian text', () => {
    const text = describeApiError(apiError(502, { error: 'squad_message_failed' }), messages, 'x');
    expect(text).toBe('Не удалось доставить сообщение никому из отряда');
  });

  it('never shows an unknown code, only the generic text with the status', () => {
    const text = describeApiError(apiError(500, { error: 'brand_new_code' }), messages, 'Сбой');
    expect(text).toBe('Сбой (HTTP 500)');
  });

  it.each(['not json', '{"error":42}', '{}'])('falls back for the body %s', (body) => {
    expect(describeApiError(apiError(502, body), messages, 'Сбой')).toBe('Сбой (HTTP 502)');
  });

  it('ignores prototype keys used as codes', () => {
    const text = describeApiError(apiError(400, { error: 'constructor' }), {}, 'Сбой');
    expect(text).toBe('Сбой (HTTP 400)');
  });
});

describe('describeKnownError', () => {
  const messages = { forbidden: 'Недостаточно прав.' };

  it('maps a known code to its Russian text', () => {
    expect(describeKnownError(apiError(403, { error: 'forbidden' }), messages)).toBe(
      'Недостаточно прав.',
    );
  });

  it('falls back to the generic load error for an unknown code or a non-API failure', () => {
    expect(describeKnownError(apiError(500, { error: 'brand_new_code' }), messages)).toBe(
      'Сервер вернул ошибку (код 500).',
    );
    expect(describeKnownError(new TypeError('Failed to fetch'), messages)).toBe(
      'Не удалось связаться с сервером. Проверьте подключение.',
    );
  });
});

describe('describeHostActionError', () => {
  it('translates a known host code instead of echoing the raw exception detail', () => {
    const text = describeHostActionError(
      apiError(502, { error: 'bridge_unreachable', detail: 'connect ENOENT /run/x.sock' }),
    );
    expect(text).toBe('Агент хоста недоступен');
  });

  it('keeps the detail of an unmapped code', () => {
    expect(describeHostActionError(apiError(502, { detail: 'daemon busy' }))).toBe('daemon busy');
  });

  it('falls back to the status for a body without code or detail', () => {
    expect(describeHostActionError(apiError(500, 'oops'))).toBe('HTTP 500');
  });
});
