import { describe, expect, it } from 'vitest';
import { classifyAuthFailure, isErrorBody, parseErrorBody } from '../src/errors.js';

// Bodies captured from the dev stand (dev-0ceae7f), 3 Dec 2026.
const UNAUTHENTICATED =
  '{"code":"unauthenticated","message":"authentication required","details":null,"request_id":"01a23a9a-bcf2-75e3-8330-bd222973223f"}';
const ROUTE_NOT_FOUND =
  '{"code":"route_not_found","message":"no such route","details":null,"request_id":"01a23a9a-c1d0-7355-bb75-8c74f4857c52"}';

describe('parseErrorBody', () => {
  it('accepts the backend envelope', () => {
    expect(parseErrorBody(UNAUTHENTICATED)).toEqual({
      code: 'unauthenticated',
      message: 'authentication required',
      details: null,
      request_id: '01a23a9a-bcf2-75e3-8330-bd222973223f',
    });
    expect(parseErrorBody(ROUTE_NOT_FOUND)?.code).toBe('route_not_found');
  });

  it('rejects the old Fastify `{error}` body, non-JSON and empty text', () => {
    expect(parseErrorBody('{"error":"nope"}')).toBeNull();
    expect(parseErrorBody('<html>')).toBeNull();
    expect(parseErrorBody('')).toBeNull();
  });

  it('allows a null request_id but not a missing details key', () => {
    expect(isErrorBody({ code: 'x', message: 'y', details: { a: 1 }, request_id: null })).toBe(
      true,
    );
    expect(isErrorBody({ code: 'x', message: 'y', request_id: null })).toBe(false);
  });
});

describe('classifyAuthFailure', () => {
  const body = (code: string) => ({ code, message: '', details: null, request_id: null });

  it('treats every 401 as unauthenticated', () => {
    expect(classifyAuthFailure(401, null)).toEqual({ kind: 'unauthenticated' });
    expect(classifyAuthFailure(401, body('unauthenticated'))).toEqual({ kind: 'unauthenticated' });
  });

  it('treats only 403 reauth_required as reauth', () => {
    expect(classifyAuthFailure(403, body('reauth_required'))).toEqual({ kind: 'reauth_required' });
    expect(classifyAuthFailure(403, body('forbidden'))).toBeNull();
    expect(classifyAuthFailure(403, null)).toBeNull();
    expect(classifyAuthFailure(404, body('reauth_required'))).toBeNull();
  });
});
