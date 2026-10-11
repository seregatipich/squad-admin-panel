import { describe, expect, it } from 'vitest';
import { excerpt, REPORT_STATUS_LABELS } from './reports-summary';

describe('excerpt', () => {
  it('returns the body unchanged when shorter than the limit', () => {
    expect(excerpt('Cheating on the server')).toBe('Cheating on the server');
  });

  it('truncates long bodies with an ellipsis', () => {
    const long = 'a'.repeat(200);
    const result = excerpt(long, 10);
    expect(result).toBe(`${'a'.repeat(10)}…`);
  });

  it('never cuts an emoji in half', () => {
    expect(excerpt('😀😀😀😀', 2)).toBe('😀😀…');
  });

  it('trims surrounding whitespace', () => {
    expect(excerpt('  Cheating  ')).toBe('Cheating');
  });
});

describe('REPORT_STATUS_LABELS', () => {
  it('covers every report status', () => {
    const statuses = ['pending', 'in_review', 'resolved', 'rejected'] as const;
    for (const status of statuses) {
      expect(REPORT_STATUS_LABELS[status]).toBeTruthy();
    }
  });
});
