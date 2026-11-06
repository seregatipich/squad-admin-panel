/**
 * Deterministic per-server chart colours: assigned by position in the sorted list of known
 * server ids, so a server keeps its colour across re-fetches and selections.
 */

/**
 * Chart palette, ordered. Brand green first, then steel, amber and slate,
 * so a series line matches the accent and state colours
 * the rest of the panel paints with. Later swatches stay muted so a series
 * stays apart from the brand green.
 */
export const SERVER_COLORS = [
  '#3ecf8e',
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
