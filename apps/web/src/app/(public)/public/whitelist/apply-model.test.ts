import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { classifyApplyFailure } from './apply-model';

const failed = (status: number, code?: string) =>
  new ApiError(
    '/api/v1/whitelist',
    status,
    code ? JSON.stringify({ code, message: code, details: null, request_id: null }) : '',
  );

describe('classifyApplyFailure', () => {
  it('turns 401 into the sign-in invite and 429 into the rate limit', () => {
    expect(classifyApplyFailure(failed(401))).toEqual({ kind: 'signed-out' });
    expect(classifyApplyFailure(failed(429))).toEqual({ kind: 'rate-limited' });
  });

  it('treats a pending request or a membership as done', () => {
    expect(classifyApplyFailure(failed(409, 'request_pending'))).toEqual({
      kind: 'settled',
      code: 'request_pending',
    });
    expect(classifyApplyFailure(failed(409, 'already_whitelisted'))).toEqual({
      kind: 'settled',
      code: 'already_whitelisted',
    });
  });

  it('explains a non-Steam session and an unconfigured role', () => {
    expect(classifyApplyFailure(failed(403, 'steam_session_required'))).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('через Steam'),
    });
    expect(classifyApplyFailure(failed(409, 'whitelist_role_unavailable'))).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('не настроен'),
    });
  });

  it('falls back to the load-error text', () => {
    expect(classifyApplyFailure(new TypeError('Failed to fetch')).kind).toBe('error');
  });
});
