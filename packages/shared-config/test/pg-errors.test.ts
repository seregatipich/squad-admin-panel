import { describe, expect, it } from 'vitest';
import {
  hasPgErrorCode,
  isConstraintViolation,
  isUniqueViolation,
  PG_CHECK_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
  pgErrorDetails,
} from '../src/pg-errors.js';

describe('hasPgErrorCode', () => {
  it('matches the code on the thrown error itself', () => {
    expect(hasPgErrorCode({ code: PG_UNIQUE_VIOLATION }, PG_UNIQUE_VIOLATION)).toBe(true);
  });

  it('matches a code nested several causes deep, as drizzle wraps the driver error', () => {
    const wrapped = new Error('outer', {
      cause: new Error('middle', { cause: { code: PG_FOREIGN_KEY_VIOLATION } }),
    });
    expect(hasPgErrorCode(wrapped, PG_FOREIGN_KEY_VIOLATION)).toBe(true);
  });

  it('does not match a different code, a missing code or non-object throwables', () => {
    expect(hasPgErrorCode({ code: PG_UNIQUE_VIOLATION }, PG_FOREIGN_KEY_VIOLATION)).toBe(false);
    expect(hasPgErrorCode(new Error('plain'), PG_UNIQUE_VIOLATION)).toBe(false);
    expect(hasPgErrorCode(null, PG_UNIQUE_VIOLATION)).toBe(false);
    expect(hasPgErrorCode('23505', PG_UNIQUE_VIOLATION)).toBe(false);
  });

  it('stops following the cause chain after five links', () => {
    let err: unknown = { code: PG_UNIQUE_VIOLATION };
    for (let i = 0; i < 5; i++) err = { cause: err };
    expect(hasPgErrorCode(err, PG_UNIQUE_VIOLATION)).toBe(false);
  });
});

describe('one cause-chain walker for the API and the workers', () => {
  const twoLevelsDown = new Error('outer', {
    cause: new Error('inner', {
      cause: { code: PG_CHECK_VIOLATION, constraint_name: 'players_last_owner_guard' },
    }),
  });

  it('reads code and constraint from a driver error nested two causes deep', () => {
    expect(pgErrorDetails(twoLevelsDown)).toEqual({
      code: PG_CHECK_VIOLATION,
      constraint: 'players_last_owner_guard',
    });
    expect(pgErrorDetails(new Error('plain'))).toEqual({});
    expect(pgErrorDetails(null)).toEqual({});
  });

  it('falls back to the constraint field and omits it when the error names none', () => {
    expect(pgErrorDetails({ code: PG_CHECK_VIOLATION, constraint: 'players_guard' })).toEqual({
      code: PG_CHECK_VIOLATION,
      constraint: 'players_guard',
    });
    expect(pgErrorDetails({ code: PG_CHECK_VIOLATION })).toEqual({ code: PG_CHECK_VIOLATION });
  });

  it('matches a code plus constraint name anywhere in the chain', () => {
    expect(
      isConstraintViolation(twoLevelsDown, PG_CHECK_VIOLATION, 'players_last_owner_guard'),
    ).toBe(true);
    expect(isConstraintViolation(twoLevelsDown, PG_CHECK_VIOLATION, 'other')).toBe(false);
    expect(
      isConstraintViolation(twoLevelsDown, PG_UNIQUE_VIOLATION, 'players_last_owner_guard'),
    ).toBe(false);
  });

  it('finds a unique violation two causes deep (the workers used to look one level down only)', () => {
    expect(isUniqueViolation({ cause: { cause: { code: PG_UNIQUE_VIOLATION } } })).toBe(true);
  });
});
