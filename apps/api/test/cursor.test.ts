import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  decodeJsonCursor,
  encodeJsonCursor,
  int8CursorId,
  splitUuidCursor,
  timestampIdCursor,
  uuidCursorId,
} from '../src/lib/cursor.js';

const UUID = '0192f4a0-7c1e-7000-8000-000000000001';
const AT = new Date('2026-07-05T09:45:00.123Z');

describe('timestampIdCursor', () => {
  it('round-trips a uuid id', () => {
    const codec = timestampIdCursor(uuidCursorId);
    expect(codec.decode(codec.encode(AT, UUID))).toEqual({ at: AT, id: UUID });
  });

  it('round-trips a bigint id and keeps the `<iso>~<id>` wire format', () => {
    const codec = timestampIdCursor(int8CursorId);
    const raw = codec.encode(AT, 42n);
    expect(Buffer.from(raw, 'base64url').toString()).toBe(`${AT.toISOString()}~42`);
    expect(codec.decode(raw)).toEqual({ at: AT, id: 42n });
  });

  it('rejects a missing separator, a bad timestamp and an invalid id', () => {
    const codec = timestampIdCursor(uuidCursorId);
    const encode = (text: string) => Buffer.from(text).toString('base64url');
    expect(codec.decode(encode('nonsense'))).toBeNull();
    expect(codec.decode(encode(`not-a-date~${UUID}`))).toBeNull();
    expect(codec.decode(encode(`${AT.toISOString()}~not-a-uuid`))).toBeNull();
  });
});

describe('int8CursorId', () => {
  it('accepts the bigint range and nothing beyond it', () => {
    expect(int8CursorId('9223372036854775807')).toBe(9_223_372_036_854_775_807n);
    expect(int8CursorId('9223372036854775808')).toBeNull();
    expect(int8CursorId('-1')).toBeNull();
    expect(int8CursorId('1.5')).toBeNull();
  });
});

describe('JSON cursor', () => {
  const schema = z.object({ v: z.number().int(), id: z.guid() });

  it('round-trips an object that satisfies the schema', () => {
    const cursor = { v: 7, id: UUID };
    expect(decodeJsonCursor(schema, encodeJsonCursor(cursor))).toEqual(cursor);
  });

  it('returns null for non-JSON text and for JSON of the wrong shape', () => {
    expect(decodeJsonCursor(schema, 'AAAA')).toBeNull();
    expect(decodeJsonCursor(schema, encodeJsonCursor({ v: 'x', id: UUID }))).toBeNull();
  });
});

describe('splitUuidCursor', () => {
  it('splits `<head>_<uuid>` and rejects a missing separator or a non-uuid id', () => {
    expect(splitUuidCursor(`123_${UUID}`)).toEqual({ head: '123', id: UUID });
    expect(splitUuidCursor(UUID)).toBeNull();
    expect(splitUuidCursor('123_nope')).toBeNull();
  });
});
