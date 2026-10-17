# Game assets

The images the web UI shows for Squad content: weapon and vehicle icons and map previews. They are static files in `apps/web/public/{weapons,vehicles,maps}`, listed in a typed manifest and matched to the names the panel stores by `apps/web/src/lib/squad-assets.ts`. Cache headers and the proxy exclusion for these folders: [configuration.md](configuration.md#static-files-in-public).

| Folder | Files | Size | Source dimensions | Shown for |
|---|---|---|---|---|
| `public/weapons` | 209 | 674 KiB | 256x128 (two 128x128) | combat log rows, player dossier weapons and destroyed-vehicle tables |
| `public/vehicles` | 24 | 32 KiB | 128x128 | player dossier vehicle tables |
| `public/maps` | 22 | 253 KiB | 375x211 | server cards on the dashboard and the server list (`MapArt`) |

Every file is `.webp`, named after its real format. The names of weapon and map files keep the case of the upstream archive (`M4_acog`, `Al_Basrah`); matching ignores case, so the case only matters on disk.

## Manifest

`apps/web/src/lib/asset-manifest.ts` is the only list of images:

- `WEAPON_ICONS`, `VEHICLE_ICONS`, `MAP_IMAGES`: file names without `.webp`, as `as const` tuples, so a slug is a literal type.
- `WEAPON_ALIASES`: an engine id that has no file of that name, mapped to the icon of the same weapon.
- `MAP_ALIASES`: a layer name whose map part differs from the image name (`Sumari Bala` to `Sumari`).
- `VEHICLE_ASSET_ICONS`: a `vehicle_catalog.asset_id` that has a more specific silhouette than its class (tracked hulls).
- `VEHICLE_CLASS_ICONS`: the symbol of each `vehicle_catalog.vehicle_class`.

An alias value is typed as a slug of its tuple, so an alias to a missing file does not compile. `asset-manifest.test.ts` reads the three folders and fails when the tuples and the files on disk differ in either direction, when two names differ only in case or separators, or when a weapon alias repeats what exact matching already finds.

## Matching rules

`squad-assets.ts` exports three functions; each returns a URL under `/weapons`, `/vehicles` or `/maps`, or `null`.

- `weaponIconSrc(engineId)`: strips the `BP_` prefix, then the numeric instance suffix, then `_C` (`BP_SVD_C_2147480000` is `svd`; the instance number sits behind `_C`, so the order matters), then ignores case and every character that is not a letter or digit. The result must equal an icon name or an alias.
- `vehicleIconSrc(assetId, vehicleClass)`: a vehicle with an entry in `VEHICLE_ASSET_ICONS` gets that icon; otherwise the icon of its catalog class (`vehicle_class` is part of the dossier response). The generic `APC` and `IFV` symbols are the wheeled ones, so a wheeled APC or LAV never shows a tracked hull. `Emplacement` and `Other` have no symbol. A vehicle the catalog does not know, and that has no entry, gets no icon: the class is never guessed from the name. The dossier does not hand the stored id to this function: `GET /api/v1/players/:playerId/dossier` resolves it first (below) and the tab passes `catalog_asset_id ?? vehicle_asset_id`.
- `mapImageSrc(layer)`: strips a trailing version (`v1`) and game mode (`RAAS`, `AAS`, `Invasion`, `Insurgency`, `TC`, `Skirmish`, `Destruction`, `Seed`, `Training`), then compares the rest the same way (`Gorodok_RAAS_v1`, `Fool's Road AAS v1` and `Fools_Road` all resolve).

There is no fuzzy matching for weapons and maps: no prefix or substring lookup, so an id without an icon or alias gets none rather than a near miss (`BP_M4` does not borrow `M4_acog`). The one prefix rule is the vehicle catalog resolution below. Soldier classes (`BP_Soldier_*`) and generic projectiles have no icon. Lookups go through `Map`, so a name such as `constructor` is just an unknown name.

## Vehicle ids and `vehicle_catalog`

The log-ingest parser stores the engine class name as the server prints it, without `_C` and the instance number (`BP_BMP1_INS`, `BP_MTLB_VMK_MIL`); `vehicle_catalog.asset_id` holds short ids (`BMP1`, `MTLB_VMK`). The dossier route resolves each stored id with `resolveCatalogAssetId` (`packages/shared-config/src/vehicle-catalog.ts`) and returns the result as the additive field `catalog_asset_id` (`null` when nothing matches) next to the untouched stored `vehicle_asset_id`; the names and the class come from that catalog row. Nothing is rewritten in `player_vehicle_*`, so a rollback or a repair from `combat_events` keeps working.

Resolution order: (1) a stored id equal to a catalog id wins; (2) otherwise `BP_`, the instance number (`_\d{5,}`) and `_C` are removed, the rest is split on `_`, and a catalog id matches when its lower-cased tokens are a prefix of those tokens (`BP_BTR80_RUS` is `BTR80`, `BP_BMP1TS_ZTM1_AP` is not `BMP1`); (3) the longest match wins and a tie resolves to nothing. A variant carrying a `Logi` or `Logistics` token after the matched prefix resolves to nothing, because it is another kind of vehicle (`BP_RHIB_Logistics` does not borrow `RHIB`). The suffix patterns are the ones `assetKey` uses (one definition in `vehicle-catalog.ts`). An id that needs more than a prefix (`BP_Ural_375_*` to `Ural375`) is added by hand through `PUT /api/v1/vehicle-catalog/:assetId` with the stored id; an alias table is not built yet.

## Components

`GameAssetIcon` (`apps/web/src/components/GameAssetIcon.tsx`) renders a weapon or vehicle icon next to a name the caller prints as text. It is decorative (`alt=""`), `loading="lazy"`, with fixed `width`/`height` (32x16 for weapons, 20x20 for vehicles) so a late image does not shift the row, and renders nothing when there is no icon. Used by the dossier weapons and vehicles tabs and `CombatTable`.

`MapArt` draws its procedural landscape and, when `mapImageSrc` finds a preview, a lazy decorative `<img>` over it. The landscape stays visible while the preview loads and when the file is missing; the map name is the caption the page passes as children.

## Converting the images

The sources are small PNG or JPEG files, so none is resized. Convert with `sharp` from a script kept outside the repository (it is not a dependency of the workspace):

| Folder | Option |
|---|---|
| `maps` | `.webp({ quality: 78 })` |
| `weapons` | `.webp({ lossless: true })` (white icons on a transparent background) |
| `vehicles` | `.webp({ quality: 85 })` |

Check the real format with `file` before converting: some upstream `.png` files are JPEG data, and the converted file takes the name of its content, never a false extension. Drop byte-identical duplicates (`md5sum`) instead of committing both.

## Adding an asset

1. Convert the image as above and put `<slug>.webp` into the matching `public/` folder.
2. Add the slug to the tuple in `asset-manifest.ts`, in case-insensitive alphabetical order.
3. If logs or the catalog name it differently, add an alias with the exact engine id (weapons), layer name (maps) or catalog `asset_id` (vehicles). Alias only the same weapon in another loadout, or the round a launcher or gun fires; do not alias a different weapon to a similar-looking icon.
4. Add a case to `squad-assets.test.ts` when the matching changes behaviour, and run `pnpm --filter @squad/web exec vitest run src/lib`.

To add a new folder under `public/` (another asset type, or sounds in `audio/`), also add it to `staticAssetCacheHeaders` in `apps/web/next.config.mjs` and to the exclusion in the `matcher` of `apps/web/src/proxy.ts`, and extend `test/headers.test.ts` and `test/proxy.test.ts`.
