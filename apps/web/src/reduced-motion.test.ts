import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * WCAG 2.3.3: under `prefers-reduced-motion: reduce` nothing may keep moving.
 * Shrinking `animation-duration` alone is not enough — a 0.01ms animation with
 * `infinite` iterations still restarts every frame, so skeletons, `animate-pulse`
 * and `.live-pulse` kept flickering. The iteration count has to be pinned to 1.
 */
const GLOBALS_CSS = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'styles/globals.css'),
  'utf8',
);

function reducedMotionBlock(): string {
  const start = GLOBALS_CSS.indexOf('@media (prefers-reduced-motion: reduce)');
  if (start === -1) throw new Error('globals.css has no prefers-reduced-motion block');
  const open = GLOBALS_CSS.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < GLOBALS_CSS.length; index += 1) {
    if (GLOBALS_CSS[index] === '{') depth += 1;
    if (GLOBALS_CSS[index] === '}') depth -= 1;
    if (depth === 0) return GLOBALS_CSS.slice(open, index + 1);
  }
  throw new Error('unterminated prefers-reduced-motion block');
}

describe('prefers-reduced-motion', () => {
  it('applies to every element and pseudo-element', () => {
    expect(reducedMotionBlock()).toMatch(/\*,\s*\*::before,\s*\*::after/);
  });

  it('shortens animations and transitions to effectively zero', () => {
    const block = reducedMotionBlock();
    expect(block).toMatch(/animation-duration:\s*0\.01ms\s*!important/);
    expect(block).toMatch(/transition-duration:\s*0\.01ms\s*!important/);
  });

  it('stops looping animations by pinning the iteration count to one', () => {
    expect(reducedMotionBlock()).toMatch(/animation-iteration-count:\s*1\s*!important/);
  });
});
