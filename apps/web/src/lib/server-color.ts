/**
 * Deterministic per-server chart colours.
 *
 * Every chart on `/statistics` must paint a given server in the same colour, so
 * the eye can follow one server across the whole page. The assignment is by
 * position in the **sorted** list of known server ids rather than by the order
 * the API happened to return them, which keeps the colour stable across
 * re-fetches and independent of the current selection.
 */

/**
 * Chart palette, ordered. Muted ops-centre hues (olive accent first, then
 * steel, amber, slate), so a series line matches the accent and state colours
 * the rest of the panel paints with instead of sitting next to them in a
 * different family. No saturated or neon tones.
 */
export const SERVER_COLORS = [
  '#7f9a6b',
  '#6c8fa3',
  '#c99a3e',
  '#b07686',
  '#8a86a6',
  '#5fa377',
  '#9aa6c4',
  '#8fa878',
] as const;

const FALLBACK = SERVER_COLORS[0];

/**
 * Resolves the chart colour for `serverId`.
 *
 * @param serverId Server to colour.
 * @param knownServerIds Every server the page knows about; order is irrelevant,
 *   the list is sorted internally.
 * @returns A palette hex colour — the first entry when the server is unknown.
 */
export function serverColor(serverId: string, knownServerIds: readonly string[]): string {
  const index = [...knownServerIds].sort().indexOf(serverId);
  if (index < 0) return FALLBACK;
  return SERVER_COLORS[index % SERVER_COLORS.length] ?? FALLBACK;
}
