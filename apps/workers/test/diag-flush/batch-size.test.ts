import { describe, expect, it } from 'vitest';
import { parseBatchSize } from '../../src/diag-flush/index.js';

describe('parseBatchSize', () => {
  it('defaults to 100 when the variable is unset or blank', () => {
    expect(parseBatchSize(undefined)).toBe(100);
    expect(parseBatchSize('')).toBe(100);
    expect(parseBatchSize('  ')).toBe(100);
  });

  it('parses a positive integer', () => {
    expect(parseBatchSize('250')).toBe(250);
  });

  it.each(['abc', '0', '-5', '1.5', '10 entries', 'NaN'])(
    'rejects %s instead of turning it into a NaN COUNT',
    (raw) => {
      expect(() => parseBatchSize(raw)).toThrow(
        `DIAG_FLUSH_BATCH_SIZE must be a positive integer, got "${raw}"`,
      );
    },
  );
});
