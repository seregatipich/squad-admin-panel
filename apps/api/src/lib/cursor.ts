import type { ZodType } from 'zod';

/** A canonical UUID of any version, in either letter case. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const INT8_MAX = 9_223_372_036_854_775_807n;

/** Id validator for {@link timestampIdCursor}: a UUID, or `null`. */
export function uuidCursorId(raw: string): string | null {
  return UUID_RE.test(raw) ? raw : null;
}

/** Id validator for {@link timestampIdCursor}: a Postgres `bigint`, or `null`. */
export function int8CursorId(raw: string): bigint | null {
  if (!/^\d{1,19}$/.test(raw)) return null;
  const id = BigInt(raw);
  return id > INT8_MAX ? null : id;
}

/**
 * Codec of the opaque `<ISO timestamp>~<id>` keyset cursor, base64url-encoded.
 *
 * @param parseId - Validates and converts the id part of a decoded cursor.
 * @returns `encode` for the last row of a page and `decode` for a client-supplied
 *   cursor, which yields `null` when it is malformed.
 */
export function timestampIdCursor<Id extends string | bigint>(parseId: (raw: string) => Id | null) {
  return {
    encode(at: Date, id: Id): string {
      return Buffer.from(`${at.toISOString()}~${id}`).toString('base64url');
    },
    decode(raw: string): { at: Date; id: Id } | null {
      const decoded = Buffer.from(raw, 'base64url').toString('utf8');
      const sep = decoded.lastIndexOf('~');
      if (sep < 0) return null;
      const at = new Date(decoded.slice(0, sep));
      const id = parseId(decoded.slice(sep + 1));
      return Number.isNaN(at.getTime()) || id === null ? null : { at, id };
    },
  };
}

/** Encodes a keyset cursor object as base64url JSON. */
export function encodeJsonCursor(cursor: object): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

/** Decodes {@link encodeJsonCursor} output; `null` unless it is JSON that satisfies `schema`. */
export function decodeJsonCursor<T>(schema: ZodType<T>, raw: string): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Splits a plain `<head>_<uuid>` cursor; `null` when it has no separator or the id is no UUID. */
export function splitUuidCursor(raw: string): { head: string; id: string } | null {
  const sep = raw.indexOf('_');
  const id = raw.slice(sep + 1);
  return sep === -1 || !UUID_RE.test(id) ? null : { head: raw.slice(0, sep), id };
}
