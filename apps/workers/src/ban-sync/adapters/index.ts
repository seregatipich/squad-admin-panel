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

export interface ParseResult {
  records: ParsedBan[];
  skipped: number;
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
 * renamed CSV header, a wrong field mapping or an HTML maintenance page would
 * otherwise parse as "no bans" and revoke every ban the source holds.
 *
 * @throws Error for an unknown/unsupported format, a malformed body or
 *   `parser_config`, or when rows were present but none of them parsed.
 */
export function parseBanList(
  format: string,
  text: string,
  parserConfig: Record<string, unknown> = {},
): ParseResult {
  const result = parseWithAdapter(format, text, parserConfig);
  if (result.records.length === 0 && result.skipped > 0) {
    throw new Error(
      `${format}: none of the ${result.skipped} rows parsed into a ban; check the source${
        format === 'squad_bans_cfg' ? '' : ' and its parser_config'
      }`,
    );
  }
  return result;
}
