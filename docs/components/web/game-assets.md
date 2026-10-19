# Game assets

The images the web UI shows for Squad content: weapon and vehicle icons and map previews. They are static files in `apps/web/public/{weapons,vehicles,maps}`, listed in a typed manifest and matched to the names the panel stores by `apps/web/src/lib/squad-assets.ts`. Cache headers and the proxy exclusion for these folders: [configuration.md](configuration.md#static-files-in-public).

| Folder | Files | Size | Source dimensions | Shown for |
|---|---|---|---|---|
| `public/weapons` | 223 | 732 KiB | 256x128 (two 128x128, `l7a2` 340x170) | combat log rows, player dossier weapons and destroyed-vehicle tables |
| `public/vehicles` | 24 | 32 KiB | 128x128 | player dossier vehicle tables |
| `public/maps` | 22 | 253 KiB | 375x211 | server cards on the dashboard and the server list (`MapArt`) |

Every file is `.webp`, named after its real format. The names of weapon and map files keep the case of the upstream archive (`M4_acog`, `Al_Basrah`); matching ignores case, so the case only matters on disk.

## Provenance and licence

The weapon icons come from the public GitHub archive [`daeks-archive/squad-assets`](https://github.com/daeks-archive/squad-assets) (head commit `19e0cbf79665b5768ac999c238aa41dcefe5f659`, "update to v2", 2021-03-27; the repository is archived and has no licence; its README says the images are "fetched from Squad SDK, squadmaps.com or collected over the internet"). 209 files are the `weapons/256x128/white` folder of that commit; 14 more are the black-only icons described below. The archive predates later game updates, so it has no image for newer weapons (PLA `QBZ`/`QBU`/`QCW`, `EF88`, `M16`, `MP5`, `Malyuk`, `AK101` and others); those have none until an image is sourced.

Owner decision, 2026-10-17: using and extending the icons from this archive is acceptable. No licence text is attached to that decision; the archive grants none, and the repository's MIT licence covers the code, not these images.

The 14 icons imported for #174 come from `weapons/256x128/black`, the one folder the first import skipped. They are shaded renders, not silhouettes, so they were converted to the white style (see [Converting the images](#converting-the-images)). `c7a2` and `c7a2_c79a2` are byte-identical upstream, so only `c7a2.webp` is committed and `C7A2_C79A2` is an alias.

| Slug | Upstream path (commit above) | Upstream git blob | sha256 of the committed `.webp` |
|---|---|---|---|
| `browninghp` | `weapons/256x128/black/browninghp.png` | `2ffb6b0408b9f8508406009392cc2e9d171ecc77` | `9f122638a5abb86bf7d20bd4f04c8437c714b3c1ab2fd50c9f96779258c24fd9` |
| `c14` | `weapons/256x128/black/c14.png` | `dab89afc99d252fa1f0e4770c66c21dc56092aa8` | `2cacb6105c0bf5c6b90aa384f75971ecfed8e7e02096c92281aa32470b8590b7` |
| `c6a1` | `weapons/256x128/black/c6a1.png` | `a535f84323d256e912d1f34f5621cfdb75062872` | `83ac6783d83d28e4004e3d8c09c3bd2fdb1bc3b86fe5b227445a40a93abcee99` |
| `c7a2` | `weapons/256x128/black/c7a2.png` (same blob as `c7a2_c79a2.png`) | `d60e8fd92b65c9be2b85aa3f294a03efac1e1eab` | `845b9087cbd5860768a1e2e65ab65e24cb5cbd8601fd2d127e5538bea637982a` |
| `c8a3` | `weapons/256x128/black/c8a3.png` | `fd036c6cce66175c7d795a0d5cfd6ff47a609254` | `bc25ab2bd6b5ae71ce0ba9a54bfe9a765c3521a91cd048bbe090c3da0cbc3170` |
| `c8a3_c79a2` | `weapons/256x128/black/c8a3_c79a2.png` | `1ef3d35eb9f0e95cc210ebe8cf9dc394a3466dd8` | `b659c189c040137c3e614fe3eda653291105c6dcae6e00c82cb02b6dcd373e6a` |
| `c8a3_m203` | `weapons/256x128/black/c8a3_m203.png` | `2c2a1e87cbaaa4deee2cab9c4742202dfa9c3c2a` | `911a027fddee36b2e45763089cb5d23b020c9b2c579e790a2439e78cf885ba7f` |
| `c9a2` | `weapons/256x128/black/c9a2.png` | `45de70718dc75c4df6ff5c093bbe1c811009ac64` | `78e1f800654f5513cc5dd98e1f95a9b432c409ef0d0d861e77afa185d7550e1e` |
| `carlgustavm2` | `weapons/256x128/black/carlgustavm2.png` | `5b96753c7dc6a323982bc4a0092612cf2d8802b6` | `a995ad20998d1f8398379f3a346f175b883d3d24eb295adf7994f7f95b183b12` |
| `carlgustavm2_ffv441d_no78mk1` | `weapons/256x128/black/carlgustavm2_ffv441d_no78mk1.png` | `5c1d2771b995bade34ded8e48f33ad81d2096dbf` | `fe971e256a6a1a7ad767a3f0e441db9a36c0140ae74cf648ff089ae7c20bdc5d` |
| `g3a3_zpoint` | `weapons/256x128/black/g3a3_zpoint.png` | `f6e9513179bc04ab0a544dca473c97a98b7e1415` | `d14c4291ac64ce4d918877ba7ef83ccbe6a36cba1bdc7c13c2132bd00c324466` |
| `g3ka4_zpoint` | `weapons/256x128/black/g3ka4_zpoint.png` | `64403cb8b3ceb83a2ba93d3b86c4b6d816f31c38` | `502e2c56ef42b94cf85781a13b851fa61bd2e9fd3534c42aeff20041fa6a6378` |
| `hk51_zpoint` | `weapons/256x128/black/hk51_zpoint.png` | `5ee05e5815c9c5a2f14e0b681bda2a08aa6c3d3d` | `07e7f5ad2efc51a45fef0f11a11cde80a3656f3f2f37c7f2594984f56c40a2db` |
| `l7a2` | `weapons/256x128/black/l7a2.png` | `dedc0b1c1dce088f26f4c0b71d0c35fcdc998355` | `4d357b4d41a33d45c2c7050e23518ae5f88b7e32a7ef433ad6433cb8ba48462c` |

The blob is the git object id from `gh api repos/daeks-archive/squad-assets/git/trees/master?recursive=1`: download the file at the commit above and hash it with `git hash-object` to compare.

Aliases added for #174, each the same weapon in another loadout under the loose reading of optic variants (an ironsights or other-optic loadout of one rifle shares its icon, as `AK74_EXPS_Pro` shares `ak74`; upstream draws the C7A2 with and without the C79A2 sight as one image):

| Engine ids | Icon | Basis |
|---|---|---|
| `C7A2_C79A2`, `C7A2_C79A2_Foregrip`, `C7A2_ET552_Foregrip`, `C7A2_Ironsights`, `C7A2_Ironsights_Foregrip`, `C7A2_1mag` | `c7a2` | one C7A2 rifle; upstream `c7a2` and `c7a2_c79a2` are the same image |
| `C8A3_C79A2_Foregrip` | `c8a3_c79a2` | the C8A3 with the C79A2 optic, plus a foregrip |
| `C8A3_ET552_Foregrip`, `C8A3_Ironsights_4mags`, `C8A3_Ironsights_Foregrip` | `c8a3` | other optic or magazine loadouts of the C8A3 |
| `C8A3_ET552_M203` | `c8a3_m203` | the C8A3 with the M203 launcher |
| `C9A2_C79A2`, `C9A2_Foregrip` | `c9a2` | loadouts of the C9A2 |
| `BrowningHP_ADF` | `browninghp` | the same pistol in the ADF faction kit |
| `M4_M68` | `M4_aimpoint` | the M68 is the Aimpoint optic: `M249_Pip_M68` already shares `m249pip_aimpoint`, and `M4_Classic_M68` is its own icon for the classic M4 |
| `M4_M68_Foregrip` | `m4_aimpoint_foregrip` | the same loadout with a foregrip |

Deliberately left without an icon: `C7A2_C79A2_M203A1` (no C7A2 plus M203 image exists; `c7a2` would hide the launcher and `c8a3_m203` is another rifle), `C6A1_DoorGun`, `Kord_Tigr` and `Mortarround4` (equivalence to `EmplacedKord_SPP` and `81mm_mortar_he` is not confirmed from repository evidence). Add them only with a second source, as the alias review below requires.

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

There is no fuzzy matching for weapons and maps: no prefix or substring lookup, so an id without an icon or alias gets none rather than a near miss (`BP_M4` does not borrow `M4_acog`). The one fallback for a weapon is the [generic family glyph](#generic-family-glyphs), which is not an icon of any weapon. The one prefix rule is the vehicle catalog resolution below. Soldier classes (`BP_Soldier_*`), generic projectiles and vehicle wreck causes have no icon on purpose ([list](#classes-without-an-icon-on-purpose)). Lookups go through `Map`, so a name such as `constructor` is just an unknown name.

## Vehicle ids and `vehicle_catalog`

The log-ingest parser stores the engine class name as the server prints it, without `_C` and the instance number (`BP_BMP1_INS`, `BP_MTLB_VMK_MIL`); `vehicle_catalog.asset_id` holds short ids (`BMP1`, `MTLB_VMK`). The dossier route resolves each stored id with `resolveCatalogAssetId` (`packages/shared-config/src/vehicle-catalog.ts`) and returns the result as the additive field `catalog_asset_id` (`null` when nothing matches) next to the untouched stored `vehicle_asset_id`; the names and the class come from that catalog row. Nothing is rewritten in `player_vehicle_*`, so a rollback or a repair from `combat_events` keeps working.

Resolution order: (1) a stored id equal to a catalog id wins; (2) otherwise `BP_`, the instance number (`_\d{5,}`) and `_C` are removed, the rest is split on `_`, and a catalog id matches when its lower-cased tokens are a prefix of those tokens (`BP_BTR80_RUS` is `BTR80`, `BP_BMP1TS_ZTM1_AP` is not `BMP1`); (3) the longest match wins and a tie resolves to nothing. A variant carrying a `Logi` or `Logistics` token after the matched prefix resolves to nothing, because it is another kind of vehicle (`BP_RHIB_Logistics` does not borrow `RHIB`). The suffix patterns are the ones `assetKey` uses (one definition in `vehicle-catalog.ts`). An id that needs more than a prefix (`BP_Ural_375_*` to `Ural375`) is added by hand through `PUT /api/v1/vehicle-catalog/:assetId` with the stored id; an alias table is not built yet.

## Components

`GameAssetIcon` (`apps/web/src/components/GameAssetIcon.tsx`) renders a weapon or vehicle icon next to a name the caller prints as text. It is decorative (`alt=""`), `loading="lazy"`, with fixed `width`/`height` (32x16 for weapons, 20x20 for vehicles) so a late image does not shift the row, and renders nothing when there is no icon. Used by the dossier weapons and vehicles tabs and `CombatTable`. A weapon without an icon gets the [family glyph](#generic-family-glyphs) when its class belongs to a family; a vehicle never does.

`MapArt` draws its procedural landscape and, when `mapImageSrc` finds a preview, a lazy decorative `<img>` over it. The landscape stays visible while the preview loads and when the file is missing; the map name is the caption the page passes as children.

## Classes without an icon on purpose

These stored weapon classes cannot meaningfully have an icon, so they are not gaps. [`scripts/weapon-icon-coverage.ts`](../../../scripts/weapon-icon-coverage.ts) reads this table (the `Kind` and `Pattern` columns: one case-insensitive regular expression per row, with no `|` inside a pattern) and keeps these classes out of its gap list. A class that has an icon or alias is never treated as one of these. Keep one row per pattern, with the kind (`pawn` or `no-icon`) in the first column and the pattern in backticks in the second.

| Kind | Pattern | Classes |
|---|---|---|
| pawn | `^BP_Soldier` | Soldier pawns (`BP_Soldier_RU_Medic`, also `BP_Soldiers_*`). `death` rows carry the pawn class instead of the weapon, so the metrics leave pawn classes out entirely |
| no-icon | `^(BP_)?Projectile(_.*)?$` | Generic projectile classes (`BP_Projectile`, `BP_Projectile_7_62mm`): the weapon that fired them is unknown |
| no-icon | `^Grenade$` | The literal `Grenade` |
| no-icon | `_destroyed$` | Vehicle wreck cause (`kraz_6322_destroyed`) |
| no-icon | `_Burn$` | Vehicle wreck cause (`BP_M939Truck_Desert_Burn`) |
| no-icon | `_Obliterate$` | Vehicle wreck cause (`TAPV_obliterate`) |
| no-icon | `_Ammocook$` | Vehicle wreck cause (`T62_Mil_Ammocook`) |
| no-icon | `_Crash$` | Helicopter crash cause (`Z8G_Crash`) |

A projectile class of a known round (`BP_Projectile_30mm_HE`, `BP_Projectile_120mm_HEAT`) keeps the icon its alias gives it; the pattern only hides the ones that are left. Narrow the pattern when an identifiable round such as `BP_Projectile_155mm_Artillery` gets an icon of its own.

## Generic family glyphs

A weapon class with no icon of its own shows a flat, dimmed silhouette of its **family** instead of an empty gap, so a row still says whether it was a rifle, a launcher or a mounted gun. The glyph is explicitly generic: it says what kind of weapon the class is, never which weapon, and it is never an alias (an alias is the same weapon in another loadout, rule 3 of [Adding an asset](#adding-an-asset)).

- Families (`WEAPON_FAMILIES` in `apps/web/src/lib/weapon-families.ts`): `rifle`, `smg`, `machine-gun`, `sniper`, `launcher` (rocket, missile and grenade-launcher rounds, `*_Proj`), `grenade` (hand and thrown, `*Frag`), `artillery` (mortar rounds, rocket artillery) and `vehicle-gun` (tank, coaxial, cupola, remote and emplaced guns).
- `weaponFamily(engineId)` picks the family from the bare class name with an ordered list of regular expressions (`FAMILY_RULES`; the first match wins). A rule names a weapon the game ships or a part of the name that only that kind of weapon has. A class that fits no rule gets no glyph; a wrong family is worse than none, so a weapon whose kind is not certain (`BP_TW_338_SWS`, `BP_UAR-10_Optic`, pistols, melee, helicopter and vehicle bodies) stays blank until a rule is added.
- Never a glyph: the classes of [Classes without an icon on purpose](#classes-without-an-icon-on-purpose) (soldier pawns, generic projectiles and `Grenade`, wreck causes) and logistics trucks. `weaponFamily` returns `null` for them, and `weapon-icon-coverage.test.ts` fails if a snapshot class of that table gets one.
- The icon always wins: `GameAssetIcon` asks `weaponIconSrc` first and draws the glyph (`WeaponFamilyGlyph`, an inline SVG, no files and no cache or proxy changes) only when there is none. Adding a real icon or alias for a class therefore replaces its glyph with no other change.
- The glyphs are original artwork drawn for this project (flat shapes on a 64x32 canvas); no part of them comes from the game or the icon archive, so they raise no licence question. Each carries a Russian tooltip, "Общий значок: ...", and is decorative like the icons (`aria-hidden`).
- A glyph does not move **M1**. The [coverage report](#coverage-report) counts it separately in **M6**.

To add a family rule, put the weapon name or name part into the matching regular expression (mind the order: a mounted variant such as `M240H_..._DoorGun` must reach `vehicle-gun` before the infantry prefixes), add the class to `weapon-families.test.ts`, run the [coverage report](#coverage-report) on the snapshot and raise the floors of `weapon-icon-coverage.test.ts`.

## Coverage report

`pnpm weapon-icon-coverage` prints how many stored weapon classes resolve to an icon and which frequent ones do not. It resolves every class with the real `weaponIconSrc`, so the figures change exactly when the manifest does.

```bash
DATABASE_URL=postgres://... pnpm weapon-icon-coverage [--top <n>]            # one read-only SELECT on combat_events
pnpm weapon-icon-coverage --csv scripts/fixtures/weapon-icon-coverage.csv    # the frozen snapshot, no database
```

The metric to track is **M1**: `combat_events` rows with a resolving class divided by all rows with a non-pawn class. M2 is the same by class, M3 counts pawn rows too (legacy headline, do not quote), M4 removes the rows of the intentionally iconless classes above from the denominator, M5 is the ceiling of M1, and **M6** adds the rows of the classes that show a [family glyph](#generic-family-glyphs) to M1's numerator (what the user sees something for). The report also prints the glyph rows per family and marks each top gap with its family. `scripts/fixtures/weapon-icon-coverage.csv` is the output of the report's SELECT on the stand data (one server, 2026-09-08 to 2026-09-15; class names and counts only, no player data). Compare a change against it, not against live data: the live numbers move with the log source and with how deaths are attributed to weapons.

On that snapshot (2026-10-19): M1 48.8 % (9,100 / 18,647), M6 89.6 % (16,715 / 18,647), M5 ceiling 92.6 %. `scripts/weapon-icon-coverage.test.ts` holds these as floors (a ratchet): it runs in CI with `pnpm test:scripts` and fails when a change lowers M1, M2 or M6, and the `ci` job prints the report into the run summary. Raise the floors in the change that improves coverage.

### What is still missing, and why

Icons for the weapons added to the game after the archive (PLA `QBZ`/`QBU`/`QCW`, `EF88`, `M16`, `Malyuk`, `AK101`, `MP5`, `SVDM`, `UAR-10`, `HK417`, `TW-338`, the 155 mm and BM-21 rounds, the Type 86 and C13 grenades, `QLZ87` rounds and others, about 8,200 snapshot rows, the whole gap bucket) can only come from the game itself: the technical route is a maintainer exporting the UI icon textures with the Squad SDK or editor. That is blocked on an owner decision. The 2026-10-17 decision covers the `daeks-archive/squad-assets` icons only; it does not cover exporting art from the game, which the game's licence may forbid, and nothing here approximates one weapon with another's icon. Until that decision, these classes show the family glyph. When it is made, each new file needs a row in [Provenance and licence](#provenance-and-licence) and a case in `squad-assets.test.ts`.

Alias review: a class in the top 40 of the report, or with 50 or more rows over the retention window, becomes a work item. State the class, the evidence that it is the same weapon (the game's display name, or an in-game observation on a non-production server; never probe production), the icon or alias, and the provenance row above. A similar name is not evidence.

## Converting the images

The sources are small PNG or JPEG files, so none is resized. Convert with `sharp` from a script kept outside the repository (it is not a dependency of the workspace):

| Folder | Option |
|---|---|
| `maps` | `.webp({ quality: 78 })` |
| `weapons` | `.webp({ lossless: true })` (white icons on a transparent background) |
| `vehicles` | `.webp({ quality: 85 })` |

The 14 icons from the `black` folder are shaded renders (dark grey RGBA), unlike the silhouettes of the `white` folder, whose image lives entirely in the alpha channel of a flat white. They were converted with this rule, per pixel with alpha above zero: RGB becomes white, and alpha becomes `alpha * (0.3 + 0.7 * (1 - L / L98) ^ 0.7)`, where `L` is the pixel luminance (`0.299 R + 0.587 G + 0.114 B`) and `L98` the 98th percentile of the luminance of that icon's visible pixels. Dark areas become the dense, bright areas of the white style, the way an upstream black and white pair of one icon share one alpha channel. Check the result on the UI's dark background (`#1a1d24`), not on a white preview, then save it as lossless webp.

Check the real format with `file` before converting: some upstream `.png` files are JPEG data, and the converted file takes the name of its content, never a false extension. Drop byte-identical duplicates (`md5sum`) instead of committing both.

## Adding an asset

1. Convert the image as above and put `<slug>.webp` into the matching `public/` folder.
2. Add the slug to the tuple in `asset-manifest.ts`, in case-insensitive alphabetical order.
3. If logs or the catalog name it differently, add an alias with the exact engine id (weapons), layer name (maps) or catalog `asset_id` (vehicles). Alias only the same weapon in another loadout, or the round a launcher or gun fires; do not alias a different weapon to a similar-looking icon.
4. Add a case to `squad-assets.test.ts` for every new weapon alias (and whenever the matching changes behaviour), and run `pnpm --filter @squad/web exec vitest run src/lib`.
5. For a weapon icon, add its row to [Provenance and licence](#provenance-and-licence) and run the [coverage report](#coverage-report) on the snapshot to see M1 move.

To add a new folder under `public/` (another asset type, or sounds in `audio/`), also add it to `staticAssetCacheHeaders` in `apps/web/next.config.mjs` and to the exclusion in the `matcher` of `apps/web/src/proxy.ts`, and extend `test/headers.test.ts` and `test/proxy.test.ts`.
