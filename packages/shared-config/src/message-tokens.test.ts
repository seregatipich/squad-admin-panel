import { describe, expect, it } from 'vitest';
import { findUnresolvedTokens } from './message-tokens.js';

describe('findUnresolvedTokens', () => {
  it('returns nothing for a clean text', () => {
    expect(findUnresolvedTokens('Welcome to Deadline Training')).toEqual([]);
  });

  it('finds each known token once, in registry order', () => {
    expect(findUnresolvedTokens('{server} {player} {server}')).toEqual(['{player}', '{server}']);
  });

  it('ignores braces that are not a known token', () => {
    expect(findUnresolvedTokens('use {squad} or {} here')).toEqual([]);
  });

  it('skips tokens the caller resolves later', () => {
    expect(findUnresolvedTokens('{player} on {server}', ['{server}'])).toEqual(['{player}']);
    expect(findUnresolvedTokens('on {server}', ['{server}'])).toEqual([]);
  });
});
