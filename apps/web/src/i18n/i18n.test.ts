import { describe, expect, it } from 'vitest';
import { ru } from './dictionaries/ru';
import { interpolate, t } from './translate';

describe('dictionary completeness', () => {
  it('has no empty translations', () => {
    for (const key of Object.keys(ru) as (keyof typeof ru)[]) {
      expect(ru[key], `ru.${key}`).not.toBe('');
    }
  });
});

describe('interpolate', () => {
  it('substitutes named placeholders', () => {
    expect(interpolate('id {steamId} ok', { steamId: '765' })).toBe('id 765 ok');
  });

  it('coerces numeric params to strings', () => {
    expect(interpolate('{n} left', { n: 3 })).toBe('3 left');
  });

  it('leaves unmatched placeholders untouched', () => {
    expect(interpolate('hi {name}', {})).toBe('hi {name}');
    expect(interpolate('hi {name}')).toBe('hi {name}');
  });
});

describe('t', () => {
  it('resolves keys from the Russian dictionary', () => {
    expect(t('login.steamButton')).toBe('Войти через Steam');
  });

  it('interpolates params into the resolved string', () => {
    expect(t('login.error.notAuthorized', { steamId: '765611' })).toBe(
      'Steam ID 765611 не имеет доступа к панели. Обратитесь к администратору.',
    );
  });
});
