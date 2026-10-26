import { VEHICLE_BLUEPRINT_CATALOG_IDS } from './vehicle-blueprints.js';

export { VEHICLE_BLUEPRINT_CATALOG_IDS };

/**
 * Resolution of the vehicle ids the log-ingest parser stores (the engine class name as the server
 * prints it, `BP_BMP1_INS`) to the ids of `vehicle_catalog` (`BMP1`), through the table of
 * `vehicle-blueprints.ts`. See docs/components/web/game-assets.md and #171.
 */

/** The `BP_` blueprint prefix of an engine class name. */
export const BLUEPRINT_PREFIX = /^BP_/i;

/** The instance number Unreal appends to a spawned actor: `BP_SVD_C_2147480000`. Shorter numbers are model numbers (`BP_Ural_375`). */
export const INSTANCE_SUFFIX = /_\d{5,}$/;

/** The `_C` suffix of a generated blueprint class. */
export const GENERATED_CLASS_SUFFIX = /_C$/i;

/** {@link VEHICLE_BLUEPRINT_CATALOG_IDS} by the lower-cased class name, for ids as the server logs print them. */
const CATALOG_ID_BY_CLASS: ReadonlyMap<string, string> = new Map(
  Object.entries(VEHICLE_BLUEPRINT_CATALOG_IDS).map(([blueprintClass, catalogId]) => [
    blueprintClass.toLowerCase(),
    catalogId,
  ]),
);

const CATALOG_ID_BY_STORED_CLASS: ReadonlyMap<string, string> = new Map(
  Object.entries(VEHICLE_BLUEPRINT_CATALOG_IDS),
);

/**
 * The id a vehicle is stored under in `player_vehicle_stats` / `player_vehicle_kills`: the catalog id
 * for a class of the blueprint table (`BP_BTR80_RUS_Desert` is `BTR80`, so the skins and factions of
 * one vehicle share a row), the id itself for anything else. The match is exact, because the
 * ingest parser stores the class as the server prints it and `reconcileDossierAggregates`
 * applies the same table in SQL.
 *
 * @param storedId - the vehicle id of a `combat_events` row (`attacker_vehicle`, `victim_vehicle`)
 * @returns the catalog id, or `storedId` unchanged
 */
export function canonicalVehicleAssetId(storedId: string): string {
  return CATALOG_ID_BY_STORED_CLASS.get(storedId) ?? storedId;
}

/**
 * Finds the `vehicle_catalog` id a stored vehicle id stands for.
 *
 * Order: (1) an exact catalog id always wins (an id stored since the table was applied, or a row an
 * operator added for a raw class name); (2) otherwise `BP_`, the instance number and `_C` are removed
 * and the class is looked up, ignoring case, in {@link VEHICLE_BLUEPRINT_CATALOG_IDS}. Nothing is
 * guessed from the shape of a name: a class outside the table (another hull, another weapon, a role
 * variant, a vehicle the game added later) resolves to nothing.
 *
 * @param rawId - the id as stored in `player_vehicle_stats` / `player_vehicle_kills`
 * @param catalogIds - every `vehicle_catalog.asset_id`
 * @returns the matching catalog id, or `null` when the id is no catalog vehicle or the catalog has no such row
 */
export function resolveCatalogAssetId(rawId: string, catalogIds: readonly string[]): string | null {
  if (catalogIds.includes(rawId)) return rawId;

  const bareClass = `BP_${rawId.replace(BLUEPRINT_PREFIX, '').replace(INSTANCE_SUFFIX, '').replace(GENERATED_CLASS_SUFFIX, '')}`;
  const catalogId = CATALOG_ID_BY_CLASS.get(bareClass.toLowerCase());
  return catalogId !== undefined && catalogIds.includes(catalogId) ? catalogId : null;
}
