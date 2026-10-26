import { describe, expect, it } from 'vitest';
import { highestSeverityTone, severityTone } from './marks';

describe('severityTone', () => {
  it('maps severity bands to tones', () => {
    expect(severityTone(5)).toBe('red');
    expect(severityTone(4)).toBe('amber');
    expect(severityTone(3)).toBe('amber');
    expect(severityTone(1)).toBe('neutral');
  });
});

describe('highestSeverityTone', () => {
  it('returns null when there are no marks', () => {
    expect(highestSeverityTone([])).toBeNull();
  });

  it('picks the tone of the most severe mark', () => {
    expect(highestSeverityTone([{ severity: 1 }, { severity: 5 }, { severity: 3 }])).toBe('red');
    expect(highestSeverityTone([{ severity: 2 }, { severity: 3 }])).toBe('amber');
    expect(highestSeverityTone([{ severity: 1 }, { severity: 2 }])).toBe('neutral');
  });
});
