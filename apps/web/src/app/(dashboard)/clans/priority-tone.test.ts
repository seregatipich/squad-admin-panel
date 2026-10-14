import { describe, expect, it } from 'vitest';
import { PRIORITY_TONE } from './priority-tone';

describe('PRIORITY_TONE', () => {
  it('maps the clan priority tones onto design-system badge tones', () => {
    expect(PRIORITY_TONE).toEqual({ neutral: 'neutral', danger: 'crit', warning: 'warn' });
  });
});
