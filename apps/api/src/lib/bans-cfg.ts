/**
 * Pure line-surgery helper for the panel-managed `Bans.cfg`: removing every ban
 * line for a given player on unban/revert. Callers own reading the file via the
 * bridge and writing the result back through `writeVersion`.
 */

// Optional "[admin prefix] " (anything up to "Banned:"), then
// "Banned:<player id>:<unix-expiry>", then an optional "// comment" trailer used
// as the ban reason. The id is a 17-digit SteamID64 or a 32-hex EOS id: the
// panel bans by EOS id first, so the game writes `N/A Banned:<EOS>:<unix> //reason`.
// The token is kept loose on purpose and compared for equality with the ids being
// removed, so an unrelated line is never touched.
const LINE_PATTERN =
  /^(?<prefix>.*?)Banned:(?<id>[0-9A-Za-z]+):(?<expiry>\d+)\s*(?:\/\/\s*(?<comment>.*))?$/;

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
 * Removes every `Banned:<id>:...` line for the given player ids from a Squad
 * `Bans.cfg` body. Ids are compared case-insensitively, so an upper-case EOS id
 * written by another tool still matches.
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
 * @param playerIds - The SteamID64 and/or EOS id (one or several) whose ban lines should be removed.
 * @returns The updated content, the removed lines, and the detected EOL.
 */
export function removeBanLines(
  content: string,
  playerIds: string | readonly string[],
): RemoveBanLinesResult {
  const wanted = new Set([playerIds].flat().map((id) => id.toLowerCase()));
  const eol: '\n' | '\r\n' = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r\n|\n/);
  const removed: string[] = [];
  const kept: string[] = [];

  for (const line of lines) {
    const match = line.match(LINE_PATTERN);
    const lineId = match?.groups?.id?.toLowerCase();
    if (lineId !== undefined && wanted.has(lineId)) {
      removed.push(line);
      continue;
    }
    kept.push(line);
  }

  return { content: kept.join(eol), removed, eol };
}
