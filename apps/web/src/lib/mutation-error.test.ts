import { describe, expect, it } from 'vitest';
import { bulkItemError } from '@/components/BulkModerationModal';
import { ApiError } from '@/lib/api';
import { describeMutationError } from './mutation-error';

function apiError(status: number, code: string, message = 'English backend text') {
  const body = JSON.stringify({ code, message, details: null, request_id: null });
  return new ApiError('/x', status, body);
}

describe('describeMutationError', () => {
  it('translates the rank refusal and keeps the controls (not a missing permission)', () => {
    const failure = describeMutationError(
      apiError(403, 'insufficient_rank', 'target has an equal or higher rank'),
    );
    expect(failure.message).toBe(
      'Нельзя применить к себе или к игроку с равным или более высоким рангом.',
    );
    expect(failure.rejected).toBe(false);
  });

  it('treats 401 and a 403 forbidden as a missing right', () => {
    expect(describeMutationError(apiError(403, 'forbidden')).rejected).toBe(true);
    expect(describeMutationError(apiError(401, 'unauthenticated')).rejected).toBe(true);
  });

  it('prefers the screen text, then the shared one, and never shows the raw message', () => {
    expect(
      describeMutationError(apiError(409, 'name_taken'), { name_taken: 'Занято здесь.' }).message,
    ).toBe('Занято здесь.');
    expect(describeMutationError(apiError(409, 'name_taken')).message).toBe(
      'Это название уже занято.',
    );
    const unknown = describeMutationError(apiError(400, 'brand_new_code', 'raw English'));
    expect(unknown.message).not.toContain('raw English');
    expect(unknown.message).toMatch(/[А-Яа-я]/);
    const invalidArgs = describeMutationError(
      apiError(400, 'invalid_args', 'invalid request body: missing field'),
    );
    expect(invalidArgs.message).not.toContain('missing field');
  });
});

describe('bulkItemError', () => {
  it('shows the Russian text of the item code, never the backend message', () => {
    expect(bulkItemError({ code: 'insufficient_rank' })).toContain(
      'равным или более высоким рангом',
    );
    expect(bulkItemError({ code: 'weird' })).toMatch(/[А-Яа-я]/);
    expect(bulkItemError({ code: null })).toMatch(/[А-Яа-я]/);
  });
});
