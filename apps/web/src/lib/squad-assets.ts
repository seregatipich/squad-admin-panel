import {
  BLUEPRINT_PREFIX,
  GENERATED_CLASS_SUFFIX,
  INSTANCE_SUFFIX,
  VEHICLE_BLUEPRINT_UI_DATA,
} from '@squad/shared-config/vehicle-catalog';
import {
  MAP_ALIASES,
  MAP_IMAGES,
  VEHICLE_ASSET_ICONS,
  VEHICLE_CLASS_ICONS,
  VEHICLE_UI_DATA_ICONS,
  WEAPON_ALIASES,
  WEAPON_ICONS,
} from './asset-manifest';

/**
 * Picks the game image for a name the panel stores: an engine class from the
 * server logs (`BP_AK74M_C`, `BP_SVD_C_2147480000`), a `vehicle_catalog` row or a
 * map layer (`Gorodok_RAAS_v1`). The images and the lists they are matched
 * against live in `asset-manifest.ts`; the rules are in
 * docs/components/web/game-assets.md.
 *
 * A name matches only when it equals an image name or a listed alias, so an
 * unknown name gets no image instead of the nearest-looking one.
 */

/** The version of a layer id, with the variant suffix some ids carry (`_v3_CL`, `_v1_WP`). */
const LAYER_VERSION = /[\s_-]v\d+(?:_[a-z]+)?$/i;
const LAYER_GAMEMODE =
  /[\s_-](?:raas|aas|invasion|insurgency|tc|skirmish|destruction|seed|training)$/i;

/** Lower-cases a name and drops everything but letters and digits: `Fool's Road` and `Fools_Road` share a key. */
function squash(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * An engine class name without the decoration the server adds: the `BP_`
 * prefix, the instance number and the `_C` suffix are removed (in that order,
 * the instance number sits behind `_C`). Case and separators are kept.
 *
 * @param engineId - a class name as the server logs print it
 * @returns the bare class name (`BP_SVD_C_2147480000` gives `SVD`)
 */
export function engineBaseName(engineId: string): string {
  return engineId
    .replace(BLUEPRINT_PREFIX, '')
    .replace(INSTANCE_SUFFIX, '')
    .replace(GENERATED_CLASS_SUFFIX, '');
}

/**
 * Lookup key of an engine class name: the bare class name ({@link engineBaseName})
 * with case and separators ignored.
 *
 * @param engineId - a class name as the server logs print it
 * @returns the key shared by every spelling of the same class
 */
export function assetKey(engineId: string): string {
  return squash(engineBaseName(engineId));
}

/** Keys of the aliases first, then of the files: a file always wins over an alias of the same key. */
function indexByKey<Slug extends string>(
  slugs: readonly Slug[],
  aliases: Readonly<Record<string, Slug>>,
  keyOf: (name: string) => string,
): ReadonlyMap<string, Slug> {
  const index = new Map<string, Slug>();
  for (const [alias, slug] of Object.entries(aliases)) index.set(keyOf(alias), slug);
  for (const slug of slugs) index.set(keyOf(slug), slug);
  return index;
}

const WEAPON_INDEX = indexByKey(WEAPON_ICONS, WEAPON_ALIASES, assetKey);
const MAP_INDEX = indexByKey(MAP_IMAGES, MAP_ALIASES, squash);
const VEHICLE_ASSET_INDEX = new Map(
  Object.entries(VEHICLE_ASSET_ICONS).map(([assetId, icon]) => [assetKey(assetId), icon]),
);
const VEHICLE_CLASS_INDEX = new Map(Object.entries(VEHICLE_CLASS_ICONS));
const VEHICLE_BLUEPRINT_INDEX = new Map(
  Object.entries(VEHICLE_BLUEPRINT_UI_DATA).flatMap(([blueprint, uiData]) => {
    const icon = VEHICLE_UI_DATA_ICONS[uiData];
    return icon ? [[assetKey(blueprint), icon] as const] : [];
  }),
);

/**
 * Icon of a weapon, projectile, grenade or deployable.
 *
 * @param weapon - the engine class from a combat log row (`BP_AK74M_1P78`)
 * @returns the URL of the icon, or `null` when the class has none
 */
export function weaponIconSrc(weapon: string | null | undefined): string | null {
  if (!weapon) return null;
  const slug = WEAPON_INDEX.get(assetKey(weapon));
  return slug ? `/weapons/${slug}.webp` : null;
}

/**
 * Map symbol of a vehicle blueprint that is itself the cause of a kill (a roadkill, a crash,
 * the body of a helicopter): the `MapIcon` of the `StaticUIData` the blueprint names in the
 * client build. Only an exact blueprint (or turret) class of the build matches, so a weapon
 * class never gets a vehicle symbol.
 *
 * @param cause - the engine class of a combat log row (`BP_BTR82A_RUS`, `BP_MI8_AFU_C_2147480000`)
 * @returns the URL of the symbol, or `null` when the class is not a vehicle of the build
 */
export function vehicleCauseIconSrc(cause: string | null | undefined): string | null {
  if (!cause) return null;
  const slug = VEHICLE_BLUEPRINT_INDEX.get(assetKey(cause));
  return slug ? `/vehicles/${slug}.webp` : null;
}

/**
 * Icon of a vehicle. A vehicle with its own entry in `VEHICLE_ASSET_ICONS` gets
 * that silhouette (tracked hulls); every other one gets the symbol of its
 * catalog class, so a wheeled APC or IFV never shows a tracked hull.
 *
 * @param assetId - the vehicle asset id (`BMP1`, `BP_BTR80_C_2147480000`)
 * @param vehicleClass - `vehicle_catalog.vehicle_class` when the catalog knows the vehicle
 * @returns the URL of the icon, or `null` for an unknown vehicle without a class
 */
export function vehicleIconSrc(
  assetId: string | null | undefined,
  vehicleClass?: string | null,
): string | null {
  const slug =
    (assetId ? VEHICLE_ASSET_INDEX.get(assetKey(assetId)) : undefined) ??
    (vehicleClass ? VEHICLE_CLASS_INDEX.get(vehicleClass) : undefined);
  return slug ? `/vehicles/${slug}.webp` : null;
}

/**
 * Preview image of a map.
 *
 * @param layer - a layer id (`Mutaha_AAS_v1`), a map name (`Fools_Road`) or a spaced layer name as the match log prints it (`Al Basrah Invasion v3`); the version and game mode are ignored
 * @returns the URL of the image, or `null` when the map has none
 */
export function mapImageSrc(layer: string | null | undefined): string | null {
  if (!layer) return null;
  const mapName = layer.trim().replace(LAYER_VERSION, '').replace(LAYER_GAMEMODE, '');
  const slug = MAP_INDEX.get(squash(mapName));
  return slug ? `/maps/${slug}.webp` : null;
}
