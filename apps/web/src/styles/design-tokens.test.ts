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
    ['color-bg', '#1b1b1e'],
    ['color-surface', '#252529'],
    ['color-raised', '#303036'],
    ['color-line', '#3f3f47'],
    ['color-line-2', '#51515a'],
    ['color-ink', '#ffffff'],
    ['color-accent', '#7c86ff'],
    ['color-crit', '#ff5d6f'],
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
