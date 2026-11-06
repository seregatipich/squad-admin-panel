import { describe, expect, it } from 'vitest';
import { defaultServerCardsLayout, resolveServerCardsLayout } from './server-cards-layout';

describe('server-cards-layout', () => {
  it('defaults to tiles for four servers or fewer', () => {
    expect(defaultServerCardsLayout(0)).toBe('tiles');
    expect(defaultServerCardsLayout(4)).toBe('tiles');
  });

  it('defaults to list for more than four servers', () => {
    expect(defaultServerCardsLayout(5)).toBe('list');
  });

  it('uses the saved preference when the operator chose one', () => {
    expect(resolveServerCardsLayout(3, 'list')).toBe('list');
    expect(resolveServerCardsLayout(8, 'tiles')).toBe('tiles');
  });

  it('falls back to the count rule when there is no saved preference', () => {
    expect(resolveServerCardsLayout(2, null)).toBe('tiles');
    expect(resolveServerCardsLayout(6, null)).toBe('list');
  });
});
