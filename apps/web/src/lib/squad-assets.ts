import {
  MAP_ALIASES,
  MAP_IMAGES,
  VEHICLE_ASSET_ICONS,
  VEHICLE_CLASS_ICONS,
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

const BLUEPRINT_PREFIX = /^BP_/i;
/** Unreal appends the instance number of a spawned actor: `BP_SVD_C_2147480000`. */
const INSTANCE_SUFFIX = /_\d{5,}$/;
const GENERATED_CLASS_SUFFIX = /_C$/i;
const LAYER_VERSION = /[\s_-]v\d+$/i;
const LAYER_GAMEMODE =
  /[\s_-](?:raas|aas|invasion|insurgency|tc|skirmish|destruction|seed|training)$/i;

/** Lower-cases a name and drops everything but letters and digits: `Fool's Road` and `Fools_Road` share a key. */
function squash(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Lookup key of an engine class name: the `BP_` prefix, the instance number and
 * the `_C` suffix are removed (in that order, the instance number sits behind
 * `_C`), then case and separators are ignored.
 *
 * @param engineId - a class name as the server logs print it
 * @returns the key shared by every spelling of the same class
 */
export function assetKey(engineId: string): string {
  return squash(
    engineId
      .replace(BLUEPRINT_PREFIX, '')
      .replace(INSTANCE_SUFFIX, '')
      .replace(GENERATED_CLASS_SUFFIX, ''),
  );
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
 * @param layer - a layer or map name (`Mutaha_AAS_v1`, `Al Basrah Invasion v3`, `Fools_Road`); the version and game mode are ignored
 * @returns the URL of the image, or `null` when the map has none
 */
export function mapImageSrc(layer: string | null | undefined): string | null {
  if (!layer) return null;
  const mapName = layer.trim().replace(LAYER_VERSION, '').replace(LAYER_GAMEMODE, '');
  const slug = MAP_INDEX.get(squash(mapName));
  return slug ? `/maps/${slug}.webp` : null;
}
