import { parseBattlemetrics } from './battlemetrics-json.js';
import { parseCsv } from './csv.js';
import { parseJsonGeneric } from './json-generic.js';
import { parseSquadBansCfg } from './squad-bans-cfg.js';

export interface ParsedBan {
  steamId64: string | null;
  eosId: string | null;
  nickname: string | null;
  reason: string | null;
  adminName: string | null;
  issuedAt: Date | null;
  expiresAt: Date | null;
  raw: unknown;
}

/**
 * A record whose identity is known but whose `expires_at` cannot be stored
 * (a numeric value outside the years 1 to 9999 as unix seconds, typically a
 * millisecond epoch). It is not imported, since reading it as "no expiry" would
 * turn a temporary ban permanent, and the ban already stored for it is left as
 * it is (see `planMerge`, which matches stored bans on `steamId64` and `eosId`
 * alone). Counted in `ParseResult.skipped`.
 */
export interface RejectedBan {
  steamId64: string | null;
  eosId: string | null;
  /** Why the record was rejected, e.g. `expires_at 1893456000000 is outside the years 1 to 9999 as unix seconds`. */
  rejection: string;
}

/**
 * What an adapter read from a ban list.
 *
 * `skipped` counts every record that did not become a ban, including the
 * `rejected` ones; the `rejected` subset is passed to `planMerge` so that the
 * stored bans behind it are not revoked.
 */
export interface ParseResult {
  records: ParsedBan[];
  skipped: number;
  rejected: RejectedBan[];
}

function parseWithAdapter(
  format: string,
  text: string,
  parserConfig: Record<string, unknown>,
): ParseResult {
  switch (format) {
    case 'squad_bans_cfg':
      return parseSquadBansCfg(text);
    case 'battlemetrics_json':
      return parseBattlemetrics(text, parserConfig);
    case 'json_generic':
      return parseJsonGeneric(text, parserConfig);
    case 'csv':
      return parseCsv(text, parserConfig);
    default:
      throw new Error(`unsupported ban source format: ${format}`);
  }
}

/**
 * Dispatches to the adapter matching `format`.
 *
 * A body whose every row was skipped is a failure, not an empty ban list: a
 * renamed CSV header, a wrong field mapping, an HTML maintenance page or a
 * whole export with millisecond expiries would otherwise parse as "no bans"
 * and revoke every ban the source holds.
 *
 * @throws Error for an unknown/unsupported format, a malformed body or
 *   `parser_config`, or when rows were present but none of them parsed (the
 *   message then names the first rejected expiry, if any).
 */
export function parseBanList(
  format: string,
  text: string,
  parserConfig: Record<string, unknown> = {},
): ParseResult {
  const result = parseWithAdapter(format, text, parserConfig);
  if (result.records.length === 0 && result.skipped > 0) {
    const firstRejection = result.rejected[0]?.rejection;
    throw new Error(
      `${format}: none of the ${result.skipped} rows parsed into a ban; check the source${
        format === 'squad_bans_cfg' ? '' : ' and its parser_config'
      }${firstRejection ? ` (first rejected record: ${firstRejection})` : ''}`,
    );
  }
  return result;
}
