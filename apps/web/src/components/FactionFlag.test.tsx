// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FactionFlag } from './FactionFlag';

afterEach(cleanup);

/** Fill colours of the flag's rectangles in paint order; empty for the neutral chevron. */
function fills(faction: string | null): string[] {
  const { container } = render(<FactionFlag faction={faction} />);
  return Array.from(container.querySelectorAll('rect')).map(
    (rect) => rect.getAttribute('fill') ?? '',
  );
}

describe('FactionFlag', () => {
  // Five stripes plus the canton for the US flag, three stripes for the British one.
  it.each([
    ['United States Army', 6],
    ['US Army', 6],
    ['U.S. Marine Corps', 6],
    ['British Armed Forces', 3],
    ['UK Armed Forces', 3],
  ])('draws the striped flag of %s', (faction, rects) => {
    expect(fills(faction)).toHaveLength(rects);
  });

  // "us" hides in «Australian» and "uk" in «Ukrainian»; both factions used to be
  // matched by the US and UK abbreviations that sit earlier in the list.
  it('does not give Ukrainian Ground Forces the British flag', () => {
    expect(fills('Ukrainian Ground Forces')).toEqual(['#4a7ab8', '#d8b848']);
  });

  it('does not give the Australian Defence Force the American flag', () => {
    expect(fills('Australian Defence Force')).toEqual(['#2e3e58', '#5a6a8a']);
  });

  it('keeps the Russian flag for Russian Ground Forces', () => {
    expect(fills('Russian Ground Forces')).toEqual(['#e8e8e8', '#3a5aa8', '#c44848']);
  });

  it('falls back to the neutral chevron for an unknown faction', () => {
    expect(fills('Unknown Faction')).toEqual([]);
  });
});
