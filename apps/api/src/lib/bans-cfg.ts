/**
 * Pure line-surgery helper for the panel-managed `Bans.cfg`: removing every ban
 * line for a given player on unban/revert. Callers own reading the file via the
 * bridge and writing the result back through `writeVersion`.
 */

// Grammar copied from `apps/workers/src/ban-sync/adapters/squad-bans-cfg.ts`:
// optional "[admin prefix] " (anything up to "Banned:"), then
// "Banned:<17-digit SteamID64>:<unix-expiry>", then an optional "// comment"
// trailer used as the ban reason.
const LINE_PATTERN =
  /^(?<prefix>.*?)Banned:(?<steamId>\d{17}):(?<expiry>\d+)\s*(?:\/\/\s*(?<comment>.*))?$/;

/** Result of {@link removeBanLines}. */
export interface RemoveBanLinesResult {
  /** The file content with every matching ban line removed. */
  content: string;
  /** The removed lines, verbatim and in their original order. */
  removed: string[];
  /** The line-ending style detected in the input and reused in the output. */
  eol: '\n' | '\r\n';
}

/**
 * Removes every `Banned:<steamId64>:...` line for `steamId64` from a Squad
 * `Bans.cfg` body.
 *
 * All matching lines are removed (Squad appends a fresh line on every `AdminBan`,
 * so a player can accumulate several; leaving any would keep them blocked).
 * Blank lines, `//`-only comment lines and other players' lines are preserved
 * verbatim, in order.
 *
 * The line-ending style is detected from the first `\r\n` in `content` (default
 * `\n`) and reused, so a CRLF file round-trips byte-for-byte.
 *
 * @param content - The current `Bans.cfg` file body.
 * @param steamId64 - The 17-digit SteamID64 whose ban lines should be removed.
 * @returns The updated content, the removed lines, and the detected EOL.
 */
export function removeBanLines(content: string, steamId64: string): RemoveBanLinesResult {
  const eol: '\n' | '\r\n' = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r\n|\n/);
  const removed: string[] = [];
  const kept: string[] = [];

  for (const line of lines) {
    const match = line.match(LINE_PATTERN);
    if (match?.groups?.steamId === steamId64) {
      removed.push(line);
      continue;
    }
    kept.push(line);
  }

  return { content: kept.join(eol), removed, eol };
}
