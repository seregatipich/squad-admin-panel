// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BASES } from './ThemeCustomizer';

/**
 * WCAG contrast for every theme preset, computed from the real tokens: the
 * `@theme` block in `globals.css` (the default forest theme) overlaid with each
 * preset's overrides in `ThemeCustomizer`.
 *
 * - `text-ink-4` carries small metadata text, so it needs 4.5:1 (1.4.3) on the
 *   page background and on both panel surfaces it is drawn over.
 * - A text field's border is the only cue to where one is, so it needs 3:1
 *   (1.4.11) on the same three surfaces.
 */
const GLOBALS_CSS = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../styles/globals.css'),
  'utf8',
);

const SURFACE_TOKENS = ['--color-bg', '--color-surface', '--color-raised'] as const;

type Rgb = readonly [number, number, number];

function cssToken(name: string): string {
  const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6});`).exec(GLOBALS_CSS);
  if (!match?.[1]) throw new Error(`token ${name} not found in globals.css`);
  return match[1];
}

function parseHex(hex: string): Rgb {
  const value = hex.replace('#', '');
  return [0, 2, 4].map((offset) =>
    Number.parseInt(value.slice(offset, offset + 2), 16),
  ) as unknown as Rgb;
}

function relativeLuminance([r, g, b]: Rgb): number {
  const [lr, lg, lb] = [r, g, b].map((channel) => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  }) as unknown as Rgb;
  return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
}

function contrast(a: Rgb, b: Rgb): number {
  const [lighter, darker] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return ((lighter as number) + 0.05) / ((darker as number) + 0.05);
}

/** `color-mix(in srgb, <first> <percent>%, <second>)`, the form `--color-line-field` uses. */
function mixSrgb(first: Rgb, second: Rgb, firstPercent: number): Rgb {
  const share = firstPercent / 100;
  return first.map((channel, index) =>
    Math.round(channel * share + (second[index] as number) * (1 - share)),
  ) as unknown as Rgb;
}

function fieldBorderShare(): number {
  const match =
    /--color-line-field:\s*color-mix\(in srgb,\s*var\(--color-ink-3\)\s*(\d+)%,\s*var\(--color-bg\)\)/.exec(
      GLOBALS_CSS,
    );
  if (!match?.[1]) throw new Error('--color-line-field must be a color-mix of ink-3 over bg');
  return Number(match[1]);
}

const DEFAULT_TOKENS: Record<string, string> = {
  '--color-bg': cssToken('--color-bg'),
  '--color-surface': cssToken('--color-surface'),
  '--color-raised': cssToken('--color-raised'),
  '--color-ink-3': cssToken('--color-ink-3'),
  '--color-ink-4': cssToken('--color-ink-4'),
};

describe.each(BASES.map((base) => [base.label, { ...DEFAULT_TOKENS, ...base.vars }] as const))(
  'theme preset «%s»',
  (_label, tokens) => {
    const surfaces = SURFACE_TOKENS.map(
      (name) => [name, parseHex(tokens[name] as string)] as const,
    );

    it.each(surfaces)('keeps ink-4 text at 4.5:1 or better over %s', (_name, surface) => {
      expect(contrast(parseHex(tokens['--color-ink-4'] as string), surface)).toBeGreaterThanOrEqual(
        4.5,
      );
    });

    it.each(surfaces)('keeps the text-field border at 3:1 or better over %s', (_name, surface) => {
      const border = mixSrgb(
        parseHex(tokens['--color-ink-3'] as string),
        parseHex(tokens['--color-bg'] as string),
        fieldBorderShare(),
      );
      expect(contrast(border, surface)).toBeGreaterThanOrEqual(3);
    });
  },
);

describe('theme presets', () => {
  it('covers the default theme and the seven presets', () => {
    expect(BASES).toHaveLength(8);
  });
});
