import { describe, expect, it } from 'vitest';
import { LOG_SOURCE_ERROR_REASONS, safeLogSourceReason } from '../src/log-source.js';

describe('safeLogSourceReason', () => {
  it.each(Object.values(LOG_SOURCE_ERROR_REASONS))('keeps the known reason %s', (reason) => {
    expect(safeLogSourceReason(reason)).toBe(reason);
  });

  it.each([null, undefined, ''])('keeps an absent reason (%j) as null', (value) => {
    expect(safeLogSourceReason(value)).toBeNull();
  });

  it('replaces a raw ssh2 message that names the host with the generic reason', () => {
    expect(safeLogSourceReason('connect ECONNREFUSED 203.0.113.5:22')).toBe(
      LOG_SOURCE_ERROR_REASONS.unknown,
    );
  });
});
