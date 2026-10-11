import { describe, expect, it } from 'vitest';
import { genRequestId } from '../src/plugins/request-context.js';

// Regression tests for findings #379 and #1309: genReqId used to trust the
// client-supplied X-Request-Id header outright, so an anonymous caller
// (including through public routes) could write an arbitrary string up to
// ~16 KiB, or a colliding/forged id, into the immutable audit_log hash chain.
describe('genRequestId', () => {
  it('reuses a header that matches the accepted request-id shape', () => {
    expect(genRequestId({ headers: { 'x-request-id': 'client-supplied-id_123' } })).toBe(
      'client-supplied-id_123',
    );
  });

  it('generates a fresh id when no header is supplied', () => {
    expect(genRequestId({ headers: {} })).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('rejects a header containing characters outside [\\w-]', () => {
    const id = genRequestId({ headers: { 'x-request-id': 'bad id; DROP TABLE audit_log' } });
    expect(id).not.toBe('bad id; DROP TABLE audit_log');
    expect(id).toMatch(/^[0-9a-f-]{36}$/i);
  });

  it('never returns an id longer than the 128-char cap, even for a ~16 KiB header', () => {
    const id = genRequestId({ headers: { 'x-request-id': 'a'.repeat(16_000) } });
    expect(id.length).toBeLessThanOrEqual(128);
  });

  it('returns a distinct id each time no header is supplied', () => {
    expect(genRequestId({ headers: {} })).not.toBe(genRequestId({ headers: {} }));
  });
});
