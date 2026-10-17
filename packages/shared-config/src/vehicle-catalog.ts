/**
 * Resolution of the vehicle ids the log-ingest parser stores (the engine class name as the server
 * prints it, `BP_BMP1_INS`) to the ids of `vehicle_catalog` (`BMP1`). See
 * docs/components/web/game-assets.md and #171.
 */

/** The `BP_` blueprint prefix of an engine class name. */
export const BLUEPRINT_PREFIX = /^BP_/i;

/** The instance number Unreal appends to a spawned actor: `BP_SVD_C_2147480000`. Shorter numbers are model numbers (`BP_Ural_375`). */
export const INSTANCE_SUFFIX = /_\d{5,}$/;

/** The `_C` suffix of a generated blueprint class. */
export const GENERATED_CLASS_SUFFIX = /_C$/i;

/** Tokens that make a variant a different kind of vehicle (a logistics truck on a combat hull), so it must not borrow the base vehicle's name, class or icon. */
const CLASS_CHANGING_TOKENS: ReadonlySet<string> = new Set(['logi', 'logistics']);

/**
 * Finds the `vehicle_catalog` id a stored vehicle id stands for.
 *
 * Order: (1) an exact catalog id always wins; (2) otherwise the `BP_` prefix, instance number and
 * `_C` suffix are removed, the rest is split on `_` and lower-cased, and a catalog id matches when
 * its own tokens are a prefix of those tokens (`BP_BTR80_RUS` -> `BTR80`, `BP_MTLB_VMK_MIL` ->
 * `MTLB_VMK`); (3) the longest match wins and a tie between different ids resolves to nothing. A
 * match never extends over a class-changing token (`Logi`, `Logistics`), and `BMP1TS` is not `BMP1`
 * (tokens, not characters).
 *
 * @param rawId - the id as stored in `player_vehicle_stats` / `player_vehicle_kills`
 * @param catalogIds - every `vehicle_catalog.asset_id`
 * @returns the matching catalog id, or `null` when none matches or the match is ambiguous
 */
export function resolveCatalogAssetId(rawId: string, catalogIds: readonly string[]): string | null {
  if (catalogIds.includes(rawId)) return rawId;

  const tokens = rawId
    .replace(BLUEPRINT_PREFIX, '')
    .replace(INSTANCE_SUFFIX, '')
    .replace(GENERATED_CLASS_SUFFIX, '')
    .toLowerCase()
    .split('_');

  let best: string | null = null;
  let bestLength = 0;
  let tied = false;
  for (const id of catalogIds) {
    const idTokens = id.toLowerCase().split('_');
    if (idTokens.length > tokens.length) continue;
    if (!idTokens.every((token, index) => token === tokens[index])) continue;
    if (tokens.slice(idTokens.length).some((token) => CLASS_CHANGING_TOKENS.has(token))) continue;
    if (idTokens.length > bestLength) {
      best = id;
      bestLength = idTokens.length;
      tied = false;
    } else if (idTokens.length === bestLength) {
      tied = true;
    }
  }
  return tied ? null : best;
}
