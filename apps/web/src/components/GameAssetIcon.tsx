import { vehicleCauseIconSrc, vehicleIconSrc, weaponIconSrc } from '@/lib/squad-assets';
import { weaponFamily } from '@/lib/weapon-families';
import { WeaponFamilyGlyph } from './WeaponFamilyGlyph';

type GameAssetIconProps =
  | {
      kind: 'weapon';
      /** Engine class from a combat log row (`BP_AK74M_1P78`). */
      asset: string | null | undefined;
    }
  | {
      kind: 'vehicle';
      /** Vehicle asset id (`BMP1`, `BP_BTR80_C_2147480000`). */
      asset: string | null | undefined;
      /** `vehicle_catalog.vehicle_class` when the catalog knows the vehicle. */
      vehicleClass?: string | null | undefined;
    };

/** Rendered size in pixels. Weapon icons are 2:1 (256x128 files), vehicle symbols square (128x128). */
const ICON_SIZE = {
  weapon: { width: 32, height: 16 },
  vehicle: { width: 20, height: 20 },
} as const;

/**
 * Decorative icon of a weapon or vehicle, to sit next to the text name.
 *
 * A weapon class with no icon of its own that is a vehicle of the client build
 * (a roadkill, a crash) gets the vehicle's map symbol; any other gets the
 * generic glyph of its family or cause (`WeaponFamilyGlyph`) when its name
 * clearly belongs to one. A vehicle never gets a glyph. The icon is hidden from assistive technology (`alt=""`): the caller always
 * prints the name, so nothing is lost when the image is missing. Renders nothing
 * for an asset without an icon, and the fixed `width`/`height` keep the row from
 * shifting when a lazy image arrives.
 */
export function GameAssetIcon(props: GameAssetIconProps) {
  const src =
    props.kind === 'weapon'
      ? (weaponIconSrc(props.asset) ?? vehicleCauseIconSrc(props.asset))
      : vehicleIconSrc(props.asset, props.vehicleClass);
  if (!src) {
    const family = props.kind === 'weapon' ? weaponFamily(props.asset) : null;
    return family ? <WeaponFamilyGlyph family={family} /> : null;
  }
  const { width, height } = ICON_SIZE[props.kind];
  return (
    // biome-ignore lint/performance/noImgElement: small static icon from public/
    <img
      src={src}
      alt=""
      width={width}
      height={height}
      loading="lazy"
      decoding="async"
      className="shrink-0 object-contain"
    />
  );
}
