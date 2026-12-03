import { describe, expect, it } from 'vitest';
import { bodyFromForm, describeCron, EMPTY_FORM } from './helpers';

describe('describeCron', () => {
  it.each([
    ['0 4 * * *', 'Ежедневно в 04:00 UTC'],
    ['*/15 * * * *', 'Каждые 15 мин'],
    ['30 * * * *', 'Каждый час в :30'],
    ['0 6 * * 1,3', 'пн, ср в 06:00 UTC'],
    ['0 3 1 * *', 'Ежемесячно, 1-го в 03:00 UTC'],
    ['0 4 * 2 *', null],
    ['nonsense', null],
  ])('%s -> %s', (cron, text) => {
    expect(describeCron(cron)).toBe(text);
  });
});

describe('bodyFromForm', () => {
  it('normalises the cron and leaves the message out when empty', () => {
    expect(bodyFromForm({ ...EMPTY_FORM, cron: '  0   4 * * * ' })).toEqual({
      ok: true,
      body: { cron: '0 4 * * *', action: 'restart', mode: 'now' },
    });
  });

  it('rejects a cron without five fields', () => {
    expect(bodyFromForm({ ...EMPTY_FORM, cron: '0 4 * *' }).ok).toBe(false);
  });

  it('requires a message for a broadcast and caps it at 500 characters', () => {
    const form = { ...EMPTY_FORM, cron: '0 4 * * *', action: 'broadcast' as const };
    expect(bodyFromForm(form).ok).toBe(false);
    expect(bodyFromForm({ ...form, message: 'Рестарт через 5 минут' }).ok).toBe(true);
    expect(bodyFromForm({ ...form, message: 'я'.repeat(501) }).ok).toBe(false);
  });
});
