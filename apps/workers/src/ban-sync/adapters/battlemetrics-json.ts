import type { ParsedBan, ParseResult, RejectedBan } from './index.js';
import {
  asDate,
  asString,
  type FieldPaths,
  isRejectedBan,
  readExpiry,
  readPathConfig,
  resolveListPath,
  resolvePath,
} from './json-generic.js';

// Defaults for the BattleMetrics ban-export shape: an array of
// `{ attributes: { identifiers, reason, note, timestamp, expires } }`
// records. `steam_id64`/`eos_id` are looked up by scanning the
// `identifiers` array for the matching `type`, since BattleMetrics nests
// them there rather than exposing flat fields (likewise the nickname, the
// identifier of type `name`) — the dot-path config can still override every
// field, including `steam_id64`/`eos_id`/`nickname`, to point at a flat field
// on a customized export.
const DEFAULT_LIST_PATH = 'data';
const DEFAULT_FIELDS: FieldPaths = {
  reason: 'attributes.reason',
  admin_name: 'attributes.note',
  issued_at: 'attributes.timestamp',
  expires_at: 'attributes.expires',
};

function findIdentifier(record: unknown, type: string): string | null {
  const identifiers = (record as { attributes?: { identifiers?: unknown } })?.attributes
    ?.identifiers;
  if (!Array.isArray(identifiers)) return null;
  for (const identifier of identifiers) {
    if (
      identifier &&
      typeof identifier === 'object' &&
      (identifier as Record<string, unknown>).type === type
    ) {
      const value = (identifier as Record<string, unknown>).identifier;
      if (typeof value === 'string') return value;
    }
  }
  return null;
}

function extractOne(record: unknown, fields: FieldPaths): ParsedBan | RejectedBan | null {
  const steamId64 = fields.steam_id64
    ? asString(resolvePath(record, fields.steam_id64))
    : findIdentifier(record, 'steamID');
  const eosId = fields.eos_id
    ? asString(resolvePath(record, fields.eos_id))
    : findIdentifier(record, 'eosID');
  if (!steamId64 && !eosId) return null;

  const expiry = readExpiry(
    resolvePath(record, fields.expires_at ?? DEFAULT_FIELDS.expires_at ?? ''),
  );
  if (expiry.rejected) return { steamId64, eosId, rejection: expiry.rejection };

  return {
    steamId64,
    eosId,
    nickname: fields.nickname
      ? asString(resolvePath(record, fields.nickname))
      : findIdentifier(record, 'name'),
    reason: asString(resolvePath(record, fields.reason ?? DEFAULT_FIELDS.reason ?? '')),
    adminName: asString(resolvePath(record, fields.admin_name ?? DEFAULT_FIELDS.admin_name ?? '')),
    issuedAt: asDate(resolvePath(record, fields.issued_at ?? DEFAULT_FIELDS.issued_at ?? '')),
    expiresAt: expiry.expiresAt,
    raw: record,
  };
}

/**
 * Parses a BattleMetrics ban-export JSON payload with sensible defaults for
 * its `data[].attributes` shape (null `expires` = permanent ban), all
 * overridable via the same `parserConfig.fields` dot-path mapping used by
 * `json_generic`. An `expires` that is present but not in an accepted format
 * from the years 1 to 9999 (see `readExpiry`) is skipped and listed in `rejected` rather than read as permanent.
 */
export function parseBattlemetrics(
  text: string,
  parserConfig: Record<string, unknown> = {},
): ParseResult {
  const config = readPathConfig('battlemetrics_json', parserConfig);
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (err) {
    throw new Error(`battlemetrics_json: invalid JSON (${(err as Error).message})`);
  }

  const list = resolveListPath('battlemetrics_json', root, config.list_path ?? DEFAULT_LIST_PATH);
  const fields = config.fields ?? {};
  const records: ParsedBan[] = [];
  const rejected: RejectedBan[] = [];
  let skipped = 0;
  for (const entry of list) {
    const parsed = extractOne(entry, fields);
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
