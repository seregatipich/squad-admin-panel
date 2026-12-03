import { describe, expect, it } from 'vitest';
import { splitErrorCode } from './error-code';

describe('splitErrorCode', () => {
  it.each([
    ['Ошибка Steam: HTTP 503', 'Ошибка Steam', 'HTTP 503'],
    ['Не удалось применить действие (HTTP 500)', 'Не удалось применить действие', 'HTTP 500'],
    ['Запрос не выполнен (HTTP 400).', 'Запрос не выполнен.', 'HTTP 400'],
    ['HTTP 404: not found', 'not found', 'HTTP 404'],
    ['HTTP 503', '', 'HTTP 503'],
  ])('%s', (text, reason, code) => {
    expect(splitErrorCode(text)).toEqual({ reason, code });
  });

  it('leaves a message without a code alone', () => {
    expect(splitErrorCode('Сервер недоступен')).toEqual({
      reason: 'Сервер недоступен',
      code: null,
    });
  });
});
