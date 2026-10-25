import { describe, expect, it } from 'vitest';
import { formatWindows, parseWindows } from './helpers';

describe('parseWindows', () => {
  it('parses comma-separated days and collapses duplicates', () => {
    expect(parseWindows('7, 3,1, 3')).toEqual([7, 3, 1]);
    expect(parseWindows(' 90 ')).toEqual([90]);
  });

  it('rejects empty, non-integer and out-of-range input', () => {
    expect(parseWindows('')).toBeNull();
    expect(parseWindows(' , ')).toBeNull();
    expect(parseWindows('7, x')).toBeNull();
    expect(parseWindows('2.5')).toBeNull();
    expect(parseWindows('0')).toBeNull();
    expect(parseWindows('91')).toBeNull();
    expect(parseWindows('-1')).toBeNull();
  });

  it('rejects more than ten windows', () => {
    expect(parseWindows('1,2,3,4,5,6,7,8,9,10')).toHaveLength(10);
    expect(parseWindows('1,2,3,4,5,6,7,8,9,10,11')).toBeNull();
  });
});

describe('formatWindows', () => {
  it('joins the windows the way the form shows them', () => {
    expect(formatWindows([7, 3, 1])).toBe('7, 3, 1');
  });
});
