import { describe, expect, it } from 'vitest';
import {
  DISCORD_EVENT_TYPES,
  describeApiError,
  describeTestSendOutcome,
  eventLabel,
  looksLikeWebhookUrl,
} from './discord-events';

describe('eventLabel', () => {
  it('has a Russian label for every event type the API accepts', () => {
    for (const type of DISCORD_EVENT_TYPES) {
      expect(eventLabel(type)).not.toBe(type);
    }
  });

  it('echoes an unknown type instead of hiding it', () => {
    expect(eventLabel('brand_new_event')).toBe('brand_new_event');
  });
});

describe('describeApiError', () => {
  it('translates a known code and keeps the status as detail', () => {
    expect(describeApiError(403, 'forbidden')).toBe('Недостаточно прав (HTTP 403)');
  });

  it('falls back to a generic sentence for unknown or non-string codes', () => {
    expect(describeApiError(500, 'weird')).toBe('Запрос не выполнен (HTTP 500)');
    expect(describeApiError(502, 42)).toBe('Запрос не выполнен (HTTP 502)');
    expect(describeApiError(502)).toBe('Запрос не выполнен (HTTP 502)');
  });
});

describe('looksLikeWebhookUrl', () => {
  it('accepts a Discord webhook URL with surrounding whitespace', () => {
    expect(
      looksLikeWebhookUrl('  https://discord.com/api/webhooks/123456789/abcDEF_ghi-123  '),
    ).toBe(true);
  });

  it('rejects other hosts and plain text', () => {
    expect(looksLikeWebhookUrl('https://example.com/api/webhooks/1/x')).toBe(false);
    expect(looksLikeWebhookUrl('not a url')).toBe(false);
  });
});

describe('describeTestSendOutcome', () => {
  it('reports success for a 2xx answer', () => {
    expect(describeTestSendOutcome(true, {})).toEqual({ kind: 'ok', text: 'Отправлено' });
  });

  it('includes the Discord status for a discord_error', () => {
    expect(describeTestSendOutcome(false, { error: 'discord_error', status: 404 })).toEqual({
      kind: 'err',
      text: 'Discord вернул 404',
    });
    expect(describeTestSendOutcome(false, { error: 'discord_error' }).text).toBe(
      'Discord вернул ?',
    );
  });

  it.each([
    ['unreachable', 'Вебхук недоступен'],
    ['webhook_not_found', 'Вебхук не найден'],
    [
      'webhook_url_unreadable',
      'URL вебхука не расшифровывается — удалите вебхук и добавьте заново',
    ],
    ['something_else', 'Не удалось отправить тестовое сообщение'],
  ])('maps %s', (error, text) => {
    expect(describeTestSendOutcome(false, { error })).toEqual({ kind: 'err', text });
  });
});
