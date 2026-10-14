import { describe, expect, it } from 'vitest';
import { INTL_LOCALE } from './config';
import { ru } from './dictionaries/ru';
import { interpolate, t } from './translate';

describe('interpolate', () => {
  it('returns the template untouched without params', () => {
    expect(interpolate('Привет, {name}')).toBe('Привет, {name}');
  });

  it('substitutes every occurrence, including numbers', () => {
    expect(interpolate('{n} из {max}, ещё {n}', { n: 3, max: 10 })).toBe('3 из 10, ещё 3');
  });

  it('keeps a placeholder visible when its value is missing', () => {
    expect(interpolate('Привет, {name}', { other: 'x' })).toBe('Привет, {name}');
  });

  it('substitutes a falsy value instead of treating it as missing', () => {
    expect(interpolate('Осталось {n}', { n: 0 })).toBe('Осталось 0');
  });
});

describe('t', () => {
  it('resolves a key from the Russian dictionary', () => {
    expect(t('a11y.skipToContent')).toBe(ru['a11y.skipToContent']);
  });
});

describe('Russian dictionary', () => {
  it('has no empty strings', () => {
    for (const [key, value] of Object.entries(ru)) {
      expect(value.trim(), key).not.toBe('');
    }
  });

  it('uses only well-formed {token} placeholders', () => {
    for (const [key, value] of Object.entries(ru)) {
      expect(value.replace(/\{\w+\}/g, ''), key).not.toMatch(/[{}]/);
    }
  });

  it('formats dates and numbers in Russian', () => {
    expect(INTL_LOCALE).toBe('ru-RU');
  });
});
