import { parseBanLine } from '@squad/shared-config';
import type { ParsedBan, ParseResult } from './index.js';
import { unixSecondsToDate } from './json-generic.js';

/**
 * Parses a Squad `Bans.cfg`-format ban list: one ban per line, keyed by a
 * SteamID64 or an EOS id, expiry `0` meaning a permanent ban. The line grammar
 * (admin prefix, `N/A`, optional `Banned:`, bare `<id>:<unix>` form) is
 * `parseBanLine` from `@squad/shared-config`. Blank lines and comment-only lines
 * are ignored; lines that are not ban lines are counted in `skipped` rather than
 * throwing, so one malformed line never aborts a sync.
 */
export function parseSquadBansCfg(text: string): ParseResult {
  const records: ParsedBan[] = [];
  let skipped = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    if (line.startsWith('//') || line.startsWith('#')) continue;

    const ban = parseBanLine(line);
    if (!ban) {
      skipped++;
      continue;
    }

    const expiresAt = ban.expiryUnix === 0 ? null : unixSecondsToDate(ban.expiryUnix);
    if (ban.expiryUnix !== 0 && !expiresAt) {
      skipped++;
      continue;
    }

    records.push({
      steamId64: ban.idKind === 'steam' ? ban.id : null,
      eosId: ban.idKind === 'eos' ? ban.id : null,
      nickname: null,
      reason: ban.comment,
      adminName: ban.adminName,
      issuedAt: null,
      expiresAt,
      raw: { line },
    });
  }

  return { records, skipped };
}
