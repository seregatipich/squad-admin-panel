import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('./globals.css', import.meta.url)), 'utf8');

function token(name: string): string {
  const match = css.match(new RegExp(`--${name}:\\s*([^;]+);`));
  if (!match) throw new Error(`токен --${name} не найден в globals.css`);
  return match[1]!.trim().toLowerCase();
}

describe('токены базовой темы (HIG dark)', () => {
  it.each([
    ['color-bg', '#1c1c1e'],
    ['color-surface', '#2c2c2e'],
    ['color-raised', '#3a3a3c'],
    ['color-line', '#38383a'],
    ['color-line-2', '#48484a'],
    ['color-ink', '#ffffff'],
    ['color-accent', '#409cff'],
    ['color-crit', '#ff6961'],
  ])('--%s = %s', (name, value) => {
    expect(token(name)).toBe(value);
  });

  it('радиусы малые: панель 6px, контрол 4px, метка 3px', () => {
    expect(token('radius-card')).toBe('6px');
    expect(token('radius-ctl')).toBe('4px');
    expect(token('radius-sm')).toBe('3px');
  });

  it('тени убраны у всего, кроме плавающих слоёв', () => {
    expect(token('shadow-sm')).toBe('none');
    expect(token('shadow-md')).toBe('none');
    expect(token('shadow-lg')).not.toBe('none');
  });
});
