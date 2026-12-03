import { describe, expect, it } from 'vitest';
import { FlagIcon } from '@/components/ui';
import { markBorderClass, markStyle, topMarkCode } from './mark-style';

describe('mark-style', () => {
  it('gives the seeded cheat types the crit tone', () => {
    expect(markStyle('aimbot').tone).toBe('crit');
    expect(markStyle('wallhack').tone).toBe('crit');
    expect(markStyle('griefing').tone).toBe('warn');
  });

  it('gives an unknown, empty or prototype-named code the neutral flag', () => {
    for (const code of ['future_cheat', '', 'constructor', '__proto__']) {
      expect(markStyle(code)).toEqual({ tone: 'neutral', Icon: FlagIcon });
    }
    expect(markBorderClass('future_cheat')).toContain('border-l-accent');
  });

  it('picks the most severe code, the first on a tie', () => {
    expect(topMarkCode(['griefing', 'aimbot', 'wallhack'])).toBe('aimbot');
    expect(topMarkCode(['future', 'macro'])).toBe('macro');
    expect(topMarkCode([])).toBeNull();
  });
});
