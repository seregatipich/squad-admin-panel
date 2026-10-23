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

/** A string of unix seconds, e.g. `1893456000`. */
const DIGITS_ONLY = /^\d+$/;
/**
 * The fewest digits a string must have to be read as unix seconds. A 9-digit value is
 * September 2001 or later and a 10-digit one runs to the year 2286, while shorter
 * digit strings are far likelier to be a year (`"2030"`) or a compact date
 * (`"20301231"`), which unix seconds would turn into an already-expired 1970 date.
 */
const MIN_UNIX_SECONDS_DIGITS = 9;
/** Characters of a file-supplied value quoted in a rejection reason, so a pathological value cannot bloat the log. */
const MAX_SHOWN_CHARS = 40;

/** How an `expires_at` value was read: as a date (`null` = no expiry, a permanent ban), or not at all. */
export type ExpiryReading =
  | { rejected: false; expiresAt: Date | null }
  | { rejected: true; rejection: string };

const PERMANENT: ExpiryReading = { rejected: false, expiresAt: null };

/** Reads a number of unix seconds; `shown` is how the value is quoted in a rejection. */
function readUnixSeconds(seconds: number, shown: string): ExpiryReading {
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
 * permanent: a value that is present but cannot be read as a date (a millisecond
 * epoch, an unexpected date format, `true`, an object) must not fall back to null,
 * or a temporary ban would silently become permanent. It is rejected instead.
 *
 * A digits-only string of {@link MIN_UNIX_SECONDS_DIGITS} digits or more is read as the
 * number it spells: `"1893456000000"` is as much a millisecond epoch as
 * `1893456000000`, and `parseTimestamp` cannot read either form. A shorter digits-only
 * string goes through {@link parseTimestamp} like any other string, so `"2030"` is
 * the year 2030 and `"20301231"`, which parses to nothing, is rejected.
 *
 * @param value - The raw field: a number of unix seconds, a string of 9 or more
 *   digits holding them, a timestamp string, or nothing.
 * @returns the reading; `rejected` carries the reason when the value is present but
 *   is not a date from the years 1 to 9999.
 */
export function readExpiry(value: unknown): ExpiryReading {
  if (value === null || value === undefined) return PERMANENT;
  if (typeof value === 'number') return readUnixSeconds(value, String(value));
  if (typeof value !== 'string') return unreadableExpiry(value);

  const trimmed = value.trim();
  if (trimmed.length === 0) return PERMANENT;
  if (DIGITS_ONLY.test(trimmed) && trimmed.length >= MIN_UNIX_SECONDS_DIGITS) {
    return readUnixSeconds(Number(trimmed), trimmed.slice(0, MAX_SHOWN_CHARS));
  }
  const parsed = parseTimestamp(trimmed);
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
 * Parses a timestamp string into a Date. An ISO date-time without an offset
 * is read as UTC: `new Date()` would read it in the container's local time
 * zone, so the same export would yield different ban expiries (and dedup keys)
 * on hosts with different `TZ` settings.
 *
 * @returns the Date, or null when the string is not a parseable timestamp.
 */
export function parseTimestamp(value: string): Date | null {
  const offsetless = OFFSETLESS_ISO_DATE_TIME.exec(value);
  const parsed = offsetless ? new Date(`${offsetless[1]}T${offsetless[2]}Z`) : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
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
 * `external_bans_identity_chk` constraint); records with a numeric
 * `expires_at` that is present but not a date from the years 1 to 9999 are skipped and
 * listed in `rejected` ({@link readExpiry}).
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
