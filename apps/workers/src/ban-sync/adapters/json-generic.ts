import type { ParsedBan, ParseResult, RejectedBan } from './index.js';

export interface FieldPaths {
  steam_id64?: string;
  eos_id?: string;
  nickname?: string;
  reason?: string;
  admin_name?: string;
  issued_at?: string;
  expires_at?: string;
}

export interface JsonGenericConfig {
  list_path?: string | undefined;
  fields?: FieldPaths | undefined;
}

const DEFAULT_FIELDS: Required<FieldPaths> = {
  steam_id64: 'steam_id64',
  eos_id: 'eos_id',
  nickname: 'nickname',
  reason: 'reason',
  admin_name: 'admin_name',
  issued_at: 'issued_at',
  expires_at: 'expires_at',
};

/** Resolves a dot-path (e.g. `attributes.identifiers.steamID`) against a record; returns undefined if any segment is missing. */
export function resolvePath(record: unknown, path: string): unknown {
  if (!path) return undefined;
  let current: unknown = record;
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** The first second Postgres `timestamptz` accepts as a four-digit-year ISO string (0001-01-01T00:00:00Z). */
const MIN_STORABLE_UNIX_SECONDS = -62_135_596_800;
/** The last second whose ISO string still has a four-digit year (9999-12-31T23:59:59Z). */
const MAX_STORABLE_UNIX_SECONDS = 253_402_300_799;

/**
 * Converts unix seconds to a Date. A `Date` reaches year 275760, but the driver sends
 * years past 9999 as `+010000-...` and Postgres rejects that (and year 0 and earlier),
 * which would fail the whole source sync, so values outside the years 1 to 9999 give null.
 *
 * @param seconds - A file-supplied unix timestamp in seconds.
 * @returns the Date, or null when the value is NaN or outside the years 1 to 9999.
 */
export function unixSecondsToDate(seconds: number): Date | null {
  if (!(seconds >= MIN_STORABLE_UNIX_SECONDS && seconds <= MAX_STORABLE_UNIX_SECONDS)) return null;
  return new Date(seconds * 1000);
}

/** A string of digits only, e.g. `1893456000`. */
const DIGITS_ONLY = /^\d+$/;
/**
 * The earliest `expires_at` read as unix seconds (1973-03-03). Below it a value is a
 * sentinel or a typo, never a real expiry: exports write `0` or `-1` for "never", and
 * a year (`2030`) or a compact date (`20301231`) would otherwise become an
 * already-expired 1970 date, i.e. a lifted ban.
 */
const MIN_EXPIRY_UNIX_SECONDS = 100_000_000;
/** Characters of a file-supplied value quoted in a rejection reason, so a pathological value cannot bloat the log. */
const MAX_SHOWN_CHARS = 40;

/** How {@link readExpiry} treats a digits-only string, which only a CSV cell may mean as unix seconds. */
export interface ReadExpiryOptions {
  /** Reads a digits-only string as unix seconds instead of rejecting it; set for CSV, where every cell is text. */
  digitsAreUnixSeconds?: boolean;
}

/** How an `expires_at` value was read: as a date (`null` = no expiry, a permanent ban), or not at all. */
export type ExpiryReading =
  | { rejected: false; expiresAt: Date | null }
  | { rejected: true; rejection: string };

const PERMANENT: ExpiryReading = { rejected: false, expiresAt: null };

/** Reads a number of unix seconds; `shown` is how the value is quoted in a rejection. */
function readUnixSeconds(seconds: number, shown: string): ExpiryReading {
  if (seconds < MIN_EXPIRY_UNIX_SECONDS) {
    return {
      rejected: true,
      rejection: `expires_at ${shown} is below ${MIN_EXPIRY_UNIX_SECONDS} unix seconds; leave it empty for a permanent ban`,
    };
  }
  const expiresAt = unixSecondsToDate(seconds);
  if (!expiresAt) {
    return {
      rejected: true,
      rejection: `expires_at ${shown} is outside the years 1 to 9999 as unix seconds`,
    };
  }
  return { rejected: false, expiresAt };
}

/**
 * Reads a source's `expires_at` value for the JSON and CSV adapters.
 *
 * Unlike `Bans.cfg`, where a far-future expiry is the game's way of writing "never"
 * ({@link banLineExpiryDate}), a JSON or CSV source marks a permanent ban with a
 * missing or null expiry, or an empty or whitespace-only string. Only those mean
 * permanent: a value that is present but is not in an accepted format (a millisecond
 * epoch, a day-first date, `Permanent 1`, `0`, `true`, an object) must not fall back to
 * null, or a temporary ban would silently become permanent, nor be guessed into a
 * date. It is rejected instead.
 *
 * The accepted formats are those of {@link parseExpiryTimestamp} and unix seconds of at
 * least {@link MIN_EXPIRY_UNIX_SECONDS}, so `0`, `-1` and `2030` are rejected like any
 * other sentinel or typo. Unix seconds are a JSON number: a digits-only JSON string such
 * as `"1893456000"` is rejected, because a number written as text is as likely a
 * millisecond epoch, an id or a mangled date as it is seconds (#242). A CSV cell cannot
 * be anything but text, so `options.digitsAreUnixSeconds` reads its digits as seconds.
 *
 * @param value - The raw field: a number of unix seconds, a timestamp string, or nothing.
 * @param options - How a digits-only string is read; by default it is rejected.
 * @returns the reading; `rejected` carries the reason when the value is present but
 *   is not an accepted date from the years 1 to 9999.
 */
export function readExpiry(value: unknown, options: ReadExpiryOptions = {}): ExpiryReading {
  if (value === null || value === undefined) return PERMANENT;
  if (typeof value === 'number') return readUnixSeconds(value, String(value));
  if (typeof value !== 'string') return unreadableExpiry(value);

  const trimmed = value.trim();
  if (trimmed.length === 0) return PERMANENT;
  if (DIGITS_ONLY.test(trimmed)) {
    if (options.digitsAreUnixSeconds) {
      return readUnixSeconds(Number(trimmed), trimmed.slice(0, MAX_SHOWN_CHARS));
    }
    return {
      rejected: true,
      rejection: `expires_at "${trimmed.slice(0, MAX_SHOWN_CHARS)}" is a numeric string, which is not accepted; write unix seconds as a JSON number`,
    };
  }
  const parsed = parseExpiryTimestamp(trimmed);
  if (!parsed) return unreadableExpiry(trimmed);
  if (!unixSecondsToDate(parsed.getTime() / 1000)) {
    return {
      rejected: true,
      rejection: `expires_at ${quoteForReason(trimmed)} is outside the years 1 to 9999`,
    };
  }
  return { rejected: false, expiresAt: parsed };
}

/** Quotes a file-supplied value in a rejection reason, capped at {@link MAX_SHOWN_CHARS} characters. */
function quoteForReason(value: unknown): string {
  return JSON.stringify(value).slice(0, MAX_SHOWN_CHARS);
}

function unreadableExpiry(value: unknown): ExpiryReading {
  return {
    rejected: true,
    rejection: `expires_at ${quoteForReason(value)} is not a readable date`,
  };
}

/** Narrows a per-record parse result to the rejected case. */
export function isRejectedBan(result: ParsedBan | RejectedBan): result is RejectedBan {
  return 'rejection' in result;
}

export function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length > 0 ? value : null;
  if (typeof value === 'number') return String(value);
  return null;
}

/** An ISO-8601 date-time with no `Z` or `±hh:mm` offset, e.g. `2026-01-02 03:04:05`. */
const OFFSETLESS_ISO_DATE_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

/**
 * Parses an `issued_at` string into a Date, leniently: an ISO date-time without an
 * offset is read as UTC and anything else goes to `new Date()`, which accepts free
 * text such as `"Permanent 1"` and reads zone-less non-ISO forms in the container's
 * local time zone.
 *
 * This is deliberately not the strict {@link parseExpiryTimestamp}. `issued_at` is part
 * of the dedup key `(steam_id64, eos_id, issued_at)`, so a stricter reading would turn a
 * stored ban's `issued_at` into `null`, and the next sync would revoke the stored row
 * and insert a new one. A wrong `issued_at` costs only a different identity, an
 * unreadable one stays `null`, while a wrong `expires_at` lifts or extends a ban (#248).
 *
 * @returns the Date, or null when the string is not a parseable timestamp.
 */
export function parseTimestamp(value: string): Date | null {
  const offsetless = OFFSETLESS_ISO_DATE_TIME.exec(value);
  const parsed = offsetless ? new Date(`${offsetless[1]}T${offsetless[2]}Z`) : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * ISO 8601 `YYYY-MM-DD` or `YYYY-MM-DD[T ]hh:mm[:ss[.f+]]` with an optional `Z` or
 * `±hh:mm` / `±hhmm` offset on the date-time (ECMA-262 Date Time String Format, RFC 3339).
 */
const ISO_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** RFC 2822 section 3.3 date-time: `[Www, ]d Mon yyyy hh:mm[:ss] [GMT|UT|Z|±hhmm]`; obsolete zone names such as `EST` are not accepted. */
const RFC_2822_TIMESTAMP =
  /^(?:(?:mon|tue|wed|thu|fri|sat|sun),\s*)?(\d{1,2})\s+([a-z]{3})\s+(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?(?:\s+(GMT|UT|Z|[+-]\d{4}))?$/i;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Builds the UTC instant of a calendar date and time, or null when a part does not
 * exist: the parts are set on a UTC `Date` and read back, so February 30, hour 24, second
 * 60 and month 13 (all of which `Date` would roll over) differ and are refused.
 *
 * @param offset - `Z`, `GMT`, `UT`, `±hh:mm`, `±hhmm`, or undefined for UTC; at most 23:59.
 */
function utcDate(
  parts: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    millisecond: number;
  },
  offset: string | undefined,
): Date | null {
  const { year, month, day, hour, minute, second, millisecond } = parts;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millisecond);
  const roundTrips =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second;
  if (!roundTrips) return null;

  const signed = /^([+-])(\d{2}):?(\d{2})$/.exec(offset ?? '');
  if (!signed) return date;
  const offsetHours = Number(signed[2]);
  const offsetMinutes = Number(signed[3]);
  if (offsetHours > 23 || offsetMinutes > 59) return null;
  const offsetMs = (offsetHours * 60 + offsetMinutes) * 60_000;
  return new Date(date.getTime() - (signed[1] === '-' ? -offsetMs : offsetMs));
}

/**
 * Parses an `expires_at` timestamp string in one of two formats, or returns null:
 * {@link ISO_TIMESTAMP} or {@link RFC_2822_TIMESTAMP}. A time without an offset is UTC
 * whatever the host time zone, and a date that does not exist (`2030-02-30`) is refused
 * rather than rolled over. Anything else is null, including what `new Date()` would
 * guess a date from: `"Permanent 1"`, the day-first `"05.06.2030"`, `"6/5/2030"`,
 * `"Jun 5 2030"`, and a bare year or year-month. Unix seconds are handled by
 * {@link readExpiry}.
 *
 * @see https://tc39.es/ecma262/#sec-date-time-string-format
 * @see https://www.rfc-editor.org/rfc/rfc2822#section-3.3
 * @param value - A trimmed, non-empty string.
 * @returns the Date, which may lie outside the years 1 to 9999 after an offset is applied; null when the string is in neither format or names an impossible date or offset.
 */
export function parseExpiryTimestamp(value: string): Date | null {
  const iso = ISO_TIMESTAMP.exec(value);
  if (iso) {
    return utcDate(
      {
        year: Number(iso[1]),
        month: Number(iso[2]),
        day: Number(iso[3]),
        hour: Number(iso[4] ?? 0),
        minute: Number(iso[5] ?? 0),
        second: Number(iso[6] ?? 0),
        millisecond: Number((iso[7] ?? '').slice(0, 3).padEnd(3, '0')),
      },
      iso[8],
    );
  }

  const rfc = RFC_2822_TIMESTAMP.exec(value);
  if (!rfc) return null;
  const month = MONTHS.indexOf((rfc[2] ?? '').toLowerCase()) + 1;
  if (month === 0) return null;
  return utcDate(
    {
      year: Number(rfc[3]),
      month,
      day: Number(rfc[1]),
      hour: Number(rfc[4]),
      minute: Number(rfc[5]),
      second: Number(rfc[6] ?? 0),
      millisecond: 0,
    },
    rfc[7],
  );
}

export function asDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return unixSecondsToDate(value);
  if (typeof value === 'string') return parseTimestamp(value);
  return null;
}

const FIELD_PATH_KEYS: readonly (keyof FieldPaths)[] = [
  'steam_id64',
  'eos_id',
  'nickname',
  'reason',
  'admin_name',
  'issued_at',
  'expires_at',
];

/**
 * Validates the `{ list_path?, fields? }` shape of a source's `parser_config`
 * (stored as untyped jsonb) so a malformed value fails the sync with a clear
 * message instead of a `path.split is not a function` TypeError.
 *
 * @throws Error naming `format` and the offending key when a value has the wrong type.
 */
export function readPathConfig(
  format: string,
  parserConfig: Record<string, unknown>,
): JsonGenericConfig {
  const { list_path: listPath, fields } = parserConfig;
  if (listPath !== undefined && typeof listPath !== 'string') {
    throw new Error(`${format}: parser_config.list_path must be a string`);
  }
  if (fields === undefined) return { list_path: listPath };
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) {
    throw new Error(`${format}: parser_config.fields must be an object of dot-paths`);
  }
  const validated: FieldPaths = {};
  for (const key of FIELD_PATH_KEYS) {
    const path = (fields as Record<string, unknown>)[key];
    if (path === undefined) continue;
    if (typeof path !== 'string') {
      throw new Error(`${format}: parser_config.fields.${key} must be a string`);
    }
    validated[key] = path;
  }
  return { list_path: listPath, fields: validated };
}

/**
 * Resolves `list_path` against the parsed JSON root; defaults to the root
 * itself when the array is already top-level.
 *
 * @throws Error naming `format` and the path when it does not resolve to an
 *   array: a wrong `list_path` or an error/maintenance payload must fail the
 *   sync instead of reading as an empty ban list, which would revoke every ban
 *   the source holds.
 */
export function resolveListPath(format: string, root: unknown, listPath?: string): unknown[] {
  const list = listPath ? resolvePath(root, listPath) : root;
  if (!Array.isArray(list)) {
    const where = listPath ? `parser_config.list_path "${listPath}"` : 'the JSON root';
    throw new Error(`${format}: ${where} is not an array`);
  }
  return list;
}

function recordToParsedBan(record: unknown, fields: FieldPaths): ParsedBan | RejectedBan | null {
  const merged = { ...DEFAULT_FIELDS, ...fields };
  const steamId64 = asString(resolvePath(record, merged.steam_id64));
  const eosId = asString(resolvePath(record, merged.eos_id));
  if (!steamId64 && !eosId) return null;

  const expiry = readExpiry(resolvePath(record, merged.expires_at));
  if (expiry.rejected) return { steamId64, eosId, rejection: expiry.rejection };

  return {
    steamId64,
    eosId,
    nickname: asString(resolvePath(record, merged.nickname)),
    reason: asString(resolvePath(record, merged.reason)),
    adminName: asString(resolvePath(record, merged.admin_name)),
    issuedAt: asDate(resolvePath(record, merged.issued_at)),
    expiresAt: expiry.expiresAt,
    raw: record,
  };
}

/**
 * Parses a generic JSON ban export using a source-configured field mapping:
 * `{ list_path?: string, fields: { steam_id64?, eos_id?, ... } }`, each
 * field value being a dot-path into each list record. Records lacking both
 * a `steam_id64` and an `eos_id` are skipped (mirrors the DB's
 * `external_bans_identity_chk` constraint); records whose
 * `expires_at` is present but not in an accepted format from the years 1 to 9999 are
 * skipped and listed in `rejected` ({@link readExpiry}).
 */
export function parseJsonGeneric(
  text: string,
  parserConfig: Record<string, unknown> = {},
): ParseResult {
  const config = readPathConfig('json_generic', parserConfig);
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (err) {
    throw new Error(`json_generic: invalid JSON (${(err as Error).message})`);
  }

  const list = resolveListPath('json_generic', root, config.list_path);
  const records: ParsedBan[] = [];
  const rejected: RejectedBan[] = [];
  let skipped = 0;
  for (const entry of list) {
    const parsed = recordToParsedBan(entry, config.fields ?? {});
    if (!parsed) {
      skipped++;
    } else if (isRejectedBan(parsed)) {
      skipped++;
      rejected.push(parsed);
    } else {
      records.push(parsed);
    }
  }
  return { records, skipped, rejected };
}
