import { describe, expect, it } from 'vitest';
import codes from './backend-error-codes.json';
import { BACKEND_ERROR_TEXTS, backendErrorText, GENERIC_ERROR_TEXT } from './error-texts';

const CYRILLIC = /[А-Яа-яЁё]/;

describe('backend error texts', () => {
  it('has a Russian text for every code garnison-backend can answer with', () => {
    const missing = codes.codes.filter((code) => !BACKEND_ERROR_TEXTS[code]);
    expect(missing).toEqual([]);
    for (const code of codes.codes) {
      expect(BACKEND_ERROR_TEXTS[code], code).toMatch(CYRILLIC);
    }
  });

  it('names the self/rank refusal in Russian', () => {
    expect(backendErrorText('insufficient_rank')).toBe(
      'Нельзя применить к себе или к игроку с равным или более высоким рангом.',
    );
  });

  it('falls back to a generic Russian text, never the raw message', () => {
    for (const code of ['brand_new_code', '', null, undefined]) {
      expect(backendErrorText(code)).toBe(GENERIC_ERROR_TEXT);
    }
    expect(GENERIC_ERROR_TEXT).toMatch(CYRILLIC);
  });
});
