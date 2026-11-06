import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('./globals.css', import.meta.url)), 'utf8');

function token(name: string): string {
  const match = css.match(new RegExp(`--${name}:\\s*([^;]+);`));
  if (!match) throw new Error(`токен --${name} не найден в globals.css`);
  return match[1]!.trim().toLowerCase();
}

describe('токены night console', () => {
  it.each([
    ['color-bg', '#121212'],
    ['color-surface', '#1c1c1c'],
    ['color-raised', '#242424'],
    ['color-line', '#2e2e2e'],
    ['color-line-2', '#3f3f3f'],
    ['color-ink', '#fafafa'],
    ['color-accent', '#3ecf8e'],
    ['color-crit', '#e06a64'],
  ])('--%s = %s', (name, value) => {
    expect(token(name)).toBe(value);
  });

  it('интерфейс набран Mabry Pro, файлы шрифта лежат в репозитории', () => {
    expect(token('font-sans')).toContain('"mabry pro"');
    expect(css).toContain('MabryPro-Regular.woff2');
    expect(
      existsSync(fileURLToPath(new URL('../fonts/MabryPro-Regular.woff2', import.meta.url))),
    ).toBe(true);
    for (const weight of ['Light', 'Medium', 'Bold', 'Black']) {
      expect(
        existsSync(fileURLToPath(new URL(`../fonts/MabryPro-${weight}.woff2`, import.meta.url))),
      ).toBe(true);
    }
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

type Rgb = readonly [number, number, number];

function hex(name: string): Rgb {
  const value = token(name);
  if (!/^#[0-9a-f]{6}$/.test(value)) throw new Error(`--${name} is not a #rrggbb colour: ${value}`);
  return [1, 3, 5].map((offset) =>
    Number.parseInt(value.slice(offset, offset + 2), 16),
  ) as unknown as Rgb;
}

function luminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: Rgb, b: Rgb): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

/** `--color-line-field` is `color-mix(in srgb, var(--color-ink-3) N%, var(--color-bg))`. */
function lineField(): Rgb {
  const match = /color-mix\(in srgb,\s*var\(--color-ink-3\)\s*(\d+)%,\s*var\(--color-bg\)\)/.exec(
    token('color-line-field'),
  );
  if (!match?.[1]) throw new Error('--color-line-field must be a color-mix of ink-3 over bg');
  const share = Number(match[1]) / 100;
  const ink = hex('color-ink-3');
  const bg = hex('color-bg');
  return ink.map((channel, index) =>
    Math.round(channel * share + (bg[index] as number) * (1 - share)),
  ) as unknown as Rgb;
}

const SURFACES = ['color-bg', 'color-surface', 'color-raised'] as const;

describe('контраст палитры (WCAG 2.2)', () => {
  // Text tokens that carry words on any panel surface: 1.4.3 asks 4.5:1.
  // `--color-crit` is deliberately absent: it fails as small text on surface and
  // raised; red text uses `--color-crit-ink`.
  describe.each([
    'color-ink',
    'color-ink-2',
    'color-ink-3',
    'color-ink-4',
    'color-accent-ink',
    'color-good-ink',
    'color-warn-ink',
    'color-crit-ink',
  ])('текст --%s', (text) => {
    it.each(SURFACES)('держит 4.5:1 на --%s', (surface) => {
      expect(contrast(hex(text), hex(surface))).toBeGreaterThanOrEqual(4.5);
    });
  });

  // 1.4.11: the edge of a text field is the only cue to where to type.
  it.each(SURFACES)('рамка поля --color-line-field держит 3:1 на --%s', (surface) => {
    expect(contrast(lineField(), hex(surface))).toBeGreaterThanOrEqual(3);
  });
});

function lightBlock(): string {
  const match = css.match(/html:not\(\.dark\) \{([\s\S]*?)\n\}/);
  if (!match?.[1]) throw new Error('нет дневной палитры html:not(.dark)');
  return match[1];
}

function lightToken(name: string): string {
  const match = lightBlock().match(new RegExp(`--${name}:\\s*([^;]+);`));
  if (!match) throw new Error(`дневной токен --${name} не найден`);
  return match[1]!.trim().toLowerCase();
}

function lightHex(name: string): Rgb {
  const value = lightToken(name);
  if (!/^#[0-9a-f]{6}$/.test(value)) throw new Error(`--${name} is not a #rrggbb colour: ${value}`);
  return [1, 3, 5].map((offset) =>
    Number.parseInt(value.slice(offset, offset + 2), 16),
  ) as unknown as Rgb;
}

describe('дневная палитра', () => {
  it('перекрашивает страницу и текст, не трогая ночные токены в @theme', () => {
    expect(lightToken('color-bg')).toBe('#f4f4f5');
    expect(lightToken('color-ink')).toBe('#18181b');
    expect(lightToken('color-accent')).toBe('#0f6e45');
    expect(token('color-bg')).toBe('#121212');
  });

  it.each([
    'color-ink',
    'color-ink-2',
    'color-ink-3',
    'color-ink-4',
    'color-accent',
    'color-accent-ink',
    'color-good-ink',
    'color-warn-ink',
    'color-crit-ink',
  ])('текст --%s держит 4.5:1 на светлых поверхностях', (text) => {
    for (const surface of SURFACES) {
      expect(contrast(lightHex(text), lightHex(surface)), surface).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('надпись на заливке акцента и критического цвета остаётся читаемой', () => {
    expect(contrast(lightHex('color-bg'), lightHex('color-accent'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(lightHex('color-ink'), lightHex('color-crit'))).toBeGreaterThanOrEqual(4.5);
  });
});
