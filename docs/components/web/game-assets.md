# Game assets

The images the web UI shows for Squad content: weapon and vehicle icons, kit (role) icons and map previews. They are static files in `apps/web/public/{weapons,vehicles,kits,maps}`, listed in a typed manifest and matched to the names the panel stores by `apps/web/src/lib/squad-assets.ts`. Cache headers and the proxy exclusion for these folders: [configuration.md](configuration.md#static-files-in-public). Evidence tables that are too long for this page: [game-assets-client-evidence.md](game-assets-client-evidence.md).

| Folder | Files | Size | Source dimensions | Shown for |
|---|---|---|---|---|
| `public/weapons` | 496 | 1,654 KiB | 256x128 (two 128x128) | combat log rows, player dossier weapons and destroyed-vehicle tables |
| `public/vehicles` | 71 | 93 KiB | 128x128 | player dossier vehicle tables |
| `public/kits` | 32 | 113 KiB | 128x128 PNG | role icons of the roster and the dossier kits tab (`kitIconSrc`) |
| `public/maps` | 22 | 253 KiB | 375x211 (`Al_Basrah`: 375x218) | server cards on the dashboard and the server list (`MapArt`) |

Every file of `weapons`, `vehicles` and `maps` is `.webp`, named after its real format; the kit icons are `.png`. The names of weapon and map files keep the case of the source (`M4_acog`, `Al_Basrah`); matching ignores case, so the case only matters on disk. A weapon texture whose name equals the name of another class gets the suffix `_tex` (`browninghp_tex`): file names are matched before aliases, so the plain name must stay free for the class that carries it.

## Provenance and licence

The images in the repository come from three sources. The newest one, the game client, replaced or added most weapon icons and is the only source of the vehicle map symbols and the role icons added since.

| Source | Files | Where the evidence is |
|---|---|---|
| Squad game client, Steam app 393380, build `26005399` (issue #174, option C of #241) | 274 in `public/weapons` (257 added, 17 replaced), 47 in `public/vehicles`, 6 in `public/kits` | [game-assets-client-evidence.md](game-assets-client-evidence.md#provenance-of-the-client-icons) |
| The archive [`daeks-archive/squad-assets`](https://github.com/daeks-archive/squad-assets) | 199 in `public/weapons` that the client did not replace (5 of them are the black-only icons below), the rest of `public/vehicles` and `public/kits`, none of `public/maps` | [History: the archive and the wiki](#history-the-archive-and-the-wiki) |
| Community wiki (`squad.fandom.com`) through the Internet Archive | 23 in `public/weapons` | the table of [History](#history-the-archive-and-the-wiki) |

Owner decision, 2026-10-17: using and extending the icons from this archive is acceptable. No licence text is attached to that decision; the archive grants none, and the repository's MIT licence covers the code, not these images.

Owner decision, 2026-10-23 (issue #241, option C of #174): using the game's own art for the weapon icons the archive lacks is acceptable, and no permission request to the publisher is needed (the Owner's words in chat: "Лицензия по ней нет вопросов никаких все круто"). No licence text is attached to this decision either; the repository's MIT licence covers the code, not these images. The project's rule is unchanged: a wrong or approximated icon is forbidden, so an icon is imported only with the evidence described below, and a class whose game data names no icon texture gets none.

What the rights position rests on, and what it does not. The rights holder of the game's textures is the game's publisher or developer; no licence text from it exists in this repository's reach. The wiki's own statement is the `{{Copyright Game}}` tag on the file pages (checked through `https://squad.fandom.com/api.php?action=query&titles=File:<file>&prop=revisions&rvprop=content&rvslots=main` on 2026-10-23): 24 of the 26 wiki files carry it, under a `== Licensing ==` heading, and the two others, `M16_Wormpool_Meupold_Bipod.png` and `Mpt76_hna.png`, have a page with no licensing text at all. The template ([`Template:Copyright Game`](https://squad.fandom.com/wiki/Template:Copyright_Game)) says the image comes from the video game, "the copyright of which is held by the publisher or developer of the game", and that its use to illustrate articles about the game is "believed to qualify as fair use under United States copyright law". That is the wiki's assertion for its own articles, not a grant to this project, and the CC BY-NC-SA 3.0 licence of the wiki's [copyright notice](https://squad.fandom.com/wiki/Squad_Wiki:Copyrights) covers only what the wiki may lawfully license, which excludes the game's content. The Owner decision above is therefore the whole basis for use here.

### The game client

The client build was downloaded with `steamcmd` (app 393380, depot `393381`, manifest `6133854141110418572`; a licence is needed) and read with `retoc` 0.1.5 and CUE4Parse; [Reproducing the client import](#reproducing-the-client-import) lists the commands. The icons are the HUD textures the game itself draws (`UI/HUD/Inventory/Weapons`, `UI/Widgets/Vehicles/VehicleMapIcons`, `UI/Widgets/Vehicles/VehicleSpeedo/Icons`, `UI/HUD/DeployableIcons`, `UI/HUD/Roles`), decoded from the containers and saved without any change of the visible pixels. They come in two kinds of proof:

- **The file is the texture.** Every imported file's row in [Provenance of the client icons](game-assets-client-evidence.md#provenance-of-the-client-icons) names the asset path inside its container, the sha256 of the texture's chunks (`retoc get <utoc> <chunk id>`) and the sha256 of the committed file; `scripts/weapon-icon-provenance.test.ts` hashes every listed file.
- **The class is the texture.** An icon is attached to an engine id only through the blueprint of that class, as the rule of [Alias evidence](#alias-evidence) says.

The cross-check of the 205 icons that were already in the repository and have a client texture of the same name is in [the evidence document](game-assets-client-evidence.md#cross-check-of-the-icons-imported-earlier): a client texture of the same name replaced 17 of them (the art differed beyond DXT5 compression noise) and the other files are the same art; 10 files were removed because the client names another texture for the class whose name they carried.

### History: the archive and the wiki

223 of the 249 weapon icons that the repository held on 2026-10-23 came from the public GitHub archive [`daeks-archive/squad-assets`](https://github.com/daeks-archive/squad-assets) (head commit `19e0cbf79665b5768ac999c238aa41dcefe5f659`, "update to v2", 2021-03-27; the repository is archived and has no licence; its README says the images are "fetched from Squad SDK, squadmaps.com or collected over the internet"). 209 files are the `weapons/256x128/white` folder of that commit; 14 more are the black-only icons described below. The archive predates later game updates, so it has no image for newer weapons (PLA `QBZ`/`QBU`/`QCW`, `EF88`, `M16`, `MP5`, `Malyuk`, `AK101` and others); option C below sources those the game gives a texture and the wiki carries, and [What is still missing, and why](#what-is-still-missing-and-why) lists the rest.

Before the client was available (2026-10-23), the icons for classes that the archive lacks came from the wiki, under rows that proved three things each. That route stays as the record of how those files were sourced; the 23 files below were not replaced and keep their rows.

The 26 icons imported for option C were the game's own HUD inventory textures (256x128, white on transparent, the style of the archive icons). The game's dedicated server build holds no pixel data of any texture, so they come from the community wiki, which publishes those textures under the texture's name ([How the route was chosen](#how-the-icons-were-sourced-option-c)). Each row is verified three ways:

1. **The game names the texture.** The blueprint dump (`hud_selected_texture` of the class) and the blueprint of that very class in the current dedicated server build (Steam app 403240, build `26005357`, manifest `8331940709159798163`; for `BP_MP5A3_T800_9Mag` and `BP_M4_Wormpool_Ironsights` the parent blueprint, as the rows of [Alias evidence](#alias-evidence) say) both reference `/Game/UI/HUD/Inventory/Weapons/<Game texture>`. The second check lists the texture and reads the blueprint with [`retoc`](https://github.com/trumank/retoc) `list --path` and `get` on the `pakchunk*-LinuxServer.utoc` containers (not encrypted); the commands and what was recorded are under [Reproducing check 1](#reproducing-check-1).
2. **The file is the texture.** The wiki file has the texture's name (case, spaces and the `T_` prefix apart) and 256x128 pixels. Of the 21 icons already in the repository whose same-named wiki file was downloaded as a control, 20 are pixel-identical to it (the alpha channel of both differs by 0.0000), so the wiki files and the archive icons are the same game art; the 21st is `c6a1`, which this repository converted itself from the shaded upstream render.
3. **The bytes are the wiki's.** The Fandom CDN answers scripted downloads with a Cloudflare challenge, which is not bypassed. Each file is the [Internet Archive](https://web.archive.org/) snapshot whose SHA-1 equals the SHA-1 the wiki's own API records for the file's current revision (`https://squad.fandom.com/api.php?action=query&titles=File:<file>&prop=imageinfo&iiprop=sha1`); `sha1sum` of the downloaded file must print that value. A file without such a snapshot is not imported. The snapshot of a row is `https://web.archive.org/web/<snapshot>id_/https://static.wikia.nocookie.net/squad_gamepedia/images/<archived CDN address>`, with the address and the snapshot timestamp from the table. The address is the `url` field of the same API call with `iiprop=url` (`https://squad.fandom.com/api.php?action=query&titles=File:<file>&prop=imageinfo&iiprop=url|sha1|size`); the archive holds some files only under the address without the `?cb=<upload time>` suffix, so the table gives the address exactly as archived.

The PNG is converted to lossless webp with `sharp` (`webp({ lossless: true })`; the visible pixels are compared before saving). The wiki page of a file is `https://squad.fandom.com/wiki/File:<file>`.

| Slug | Game texture (under `/Game/UI/HUD/Inventory/Weapons/`) | Wiki file and its SHA-1 | Archived CDN address and snapshot (UTC) | sha256 of the committed `.webp` |
|---|---|---|---|---|
| `M16_Wormpool_M150_Foregrip` | `Rifles/T_M16_Wormpool_M150_Foregrip` | `M16_Wormpool_M150_Foregrip.png`<br>`d074243daefffc0ef8a7334af6e8809608a2a69b` | `8/83/M16_Wormpool_M150_Foregrip.png/revision/latest?cb=20241208113224`<br>20250210170214 | `96acd0026c0f59608e55eee4734173bbd1c6fabd5bb4635e42f0d56ffb1de656` |
| `EF88_Eotech` | `Rifles/T_EF88_Eotech` | `EF88_Eotech.png`<br>`c66b4cc30eda0d7cd0c946e9cd2ded8e60d0579c` | `c/c4/EF88_Eotech.png/revision/latest?cb=20231107160027`<br>20250823200815 | `b782ac1d7a21e837fedbebd70f25917d88d71afb0a767fed4074a858c82e0e36` |
| `M4_Wormpool_EXPS_Foregrip` | `Rifles/T_M4_Wormpool_EXPS_Foregrip` | `M4_Wormpool_EXPS_Foregrip.png`<br>`c192983f1299577c5d84604cc01df58de63e75ea` | `d/d8/M4_Wormpool_EXPS_Foregrip.png/revision/latest?cb=20241208112635`<br>20241227163800 | `7f27267271488488406bdc8948864b3edde172eb6e3c8654de76f7447adb0116` |
| `M16_Wormpool_T800_Foregrip` | `Rifles/T_M16_Wormpool_T800_Foregrip` | `M16_Wormpool_T800_Foregrip.png`<br>`8280282260ad5deca9948993f0568f6ce2531060` | `1/10/M16_Wormpool_T800_Foregrip.png/revision/latest`<br>20241227044451 | `6fe5633908e863ca869ea577b4e25e86ac4e61efd111b3666ae956b7f0c6da61` |
| `M4_Wormpool_T800` | `Rifles/T_M4_Wormpool_T800` | `M4_Wormpool_T800.png`<br>`f6b4e60d2997a286e26319455c40ed4573e52048` | `f/f0/M4_Wormpool_T800.png/revision/latest?cb=20241208112756`<br>20241227121508 | `57942fae33ceb4b7eb80c2a70ca16b541f9e0254ea8966501f133e7c975ce03d` |
| `mosinm1891` | `Rifles/mosinm1891` | `Mosinm1891.png`<br>`e8bdde0d834ae52c3a3098aa92e6e98eb5a241dd` | `4/46/Mosinm1891.png/revision/latest?cb=20231120175959`<br>20251101171311 | `becd082f59460e4e9651ec92e4a6b9ea9ab9cb3c74b22f182c427a9efdfb6497` |
| `mp5a3` | `SubmachineGuns/T_mp5a3` | `Mp5a3.png`<br>`1f325d2329330edfb95c0e14e8999d96dd288c4e` | `4/4c/Mp5a3.png/revision/latest?cb=20241208114132`<br>20241227170759 | `1f4e3444ab8ba4ca840c191adc2692e64d51c95206ed6f6ebf9aa065399ff1ea` |
| `M4_Wormpool_M150_Foregrip` | `Rifles/T_M4_Wormpool_M150_Foregrip` | `M4_Wormpool_M150_Foregrip.png`<br>`8cfff8e6745f19c5846463b529c066522e981bfd` | `9/99/M4_Wormpool_M150_Foregrip.png/revision/latest`<br>20241226172045 | `6919683605d1e8dce29a6ee775eddf2f5c454e51149b0e2e0a575d6127852c7b` |
| `C7A2_c79a2_m203a1` | `Rifles/C7A2_c79a2_m203a1` | `C7A2_c79a2_m203a1.png`<br>`4eff9e787340d7c6088d999cae7a01bb9b9d5d3b` | `6/62/C7A2_c79a2_m203a1.png/revision/latest?cb=20231107234211`<br>20250822004436 | `0cc5b283b2dd344cb4af924f18bc942906ccd57fed0460287b28068ea15250cf` |
| `M16_Wormpool_EXPS_Foregrip` | `Rifles/T_M16_Wormpool_EXPS_Foregrip` | `M16_Wormpool_EXPS_Foregrip.png`<br>`5e548a3dd1d971afd811dc964e80057c8601a4db` | `5/52/M16_Wormpool_EXPS_Foregrip.png/revision/latest?cb=20241208113116`<br>20241226104906 | `75d35e2b86ce2146615f233e3e1bb4f81c192bdd00da2c803d9d7dc29deac8aa` |
| `EF88_Grippod` | `Rifles/EF88_Grippod` | `EF88_Grippod.png`<br>`66744a727e9279fd9322045d1e56551e5f9aace4` | `b/bf/EF88_Grippod.png/revision/latest`<br>20250823205509 | `84fa8379bbfb220daadd24316c93535f61730661c5141617952891b9c595098f` |
| `M16_Wormpool_Meupold_Bipod` | `Rifles/T_M16_Wormpool_Meupold_Bipod` | `M16_Wormpool_Meupold_Bipod.png`<br>`f608725de63c61563243e84d0cbea654fab75c4b` | `2/2b/M16_Wormpool_Meupold_Bipod.png/revision/latest`<br>20241227193410 | `4163e958d39b0944923056a9c356c5c384e2ec5ec6eca7e9ad864bec7520eb0b` |
| `m14_m68` | `Rifles/T_m14_m68` | `M14_m68.png`<br>`47c511c5bbf3e344b72754712b70d793fba84112` | `c/c6/M14_m68.png/revision/latest?cb=20241208112843`<br>20241227132058 | `323946ff032d7394f44a0819afc4c4352ddae5c9944e51f02460c9b43c92d9ea` |
| `rpd` | `MachineGuns/rpd` | `Rpd.png`<br>`11d52557a975cb38f172fb9fd086ceb9fb99b6f5` | `e/e3/Rpd.png/revision/latest`<br>20250827095351 | `30a81798052f78e519271316f0d73722832472e8cc1ea9155e49e40761d6f998` |
| `mg3` | `MachineGuns/mg3` | `Mg3.png`<br>`46d2819b98c9903763a730c23954337b13d537a9` | `1/12/Mg3.png/revision/latest?cb=20231123190636`<br>20250822205714 | `35030ae09a599163016a8c1552721e69b00ac942f62ca3fe916567961cb2e942` |
| `EF88_Eotech_Grippod` | `Rifles/T_EF88_Eotech_Grippod` | `EF88_Eotech_Grippod.png`<br>`e73f79da3d5186b5270679abd659c3f4a5057bf7` | `4/4c/EF88_Eotech_Grippod.png/revision/latest`<br>20250823233507 | `66a64746eb6e4650ad5d6e7ea50d02d6db1f8c97a60b336b3c74d78eca02c41f` |
| `f89_specter` | `MachineGuns/T_f89_specter` | `F89_specter.png`<br>`e7640d5651885fb05e251711576bd36f76b4f356` | `3/39/F89_specter.png/revision/latest?cb=20231122033315`<br>20250823084728 | `83e6b4a207d7cc91dc1f88ed6e42fd3834e7287ecae55f9988161f30fb52925f` |
| `EF88_SL40` | `Rifles/EF88_SL40` | `EF88_SL40.png`<br>`0d5b6dd550c50f1731be7c551a511b7e62e66de3` | `f/f2/EF88_SL40.png/revision/latest`<br>20250823204045 | `d418a5a6e4c710e27c7d75bdeae0b4990aadce39723a916085fa9805d228d1f9` |
| `F88` | `Rifles/F88` | `F88.png`<br>`bec0ae29ea6b67b6d9d54a8aab0ae443d442d282` | `e/e6/F88.png/revision/latest?cb=20231107152409`<br>20251102053457 | `21cc4afeca219fddc8e3216d2ba1e3bd40760cf8f82f9f0fe2087d7d12566c87` |
| `M16A4_acog_foregrip` | `Rifles/M16A4_acog_foregrip` | `M16A4_acog_foregrip.png`<br>`559711633bfe53dec9202a965cb6614efcd8060a` | `8/85/M16A4_acog_foregrip.png/revision/latest?cb=20231107204459`<br>20250827101037 | `6a621d4473ea7befbbad1e9524a74a11a69ca8cc921d6cbf5843f1441ddaa914` |
| `mpt76_hna` | `Rifles/T_mpt76_hna` | `Mpt76_hna.png`<br>`3906202d1de14fe6bf182a037fdec60e5a075138` | `6/67/Mpt76_hna.png/revision/latest`<br>20240918031517 | `0f36af0b1eaeecdd46a13b796e3753a62b048a3a8716f815dbba590e291610c8` |
| `M4_Wormpool_Ironsights_Foregrip` | `Rifles/T_M4_Wormpool_Ironsights_Foregrip` | `M4_Wormpool_Ironsights_Foregrip.png`<br>`4f0c4def668f75d6975c37019467cd2e1a890b93` | `d/d8/M4_Wormpool_Ironsights_Foregrip.png/revision/latest`<br>20241228030846 | `41f8a91457c5cb86f40ae090029b4ff297d70c0e6487953f0b551115ddffa68f` |
| `MP5A3_T800` | `SubmachineGuns/T_MP5A3_T800` | `MP5A3_T800.png`<br>`0a733248650de20c9ec12e59610d3cc72f17aa45` | `d/d1/MP5A3_T800.png/revision/latest?cb=20241208114202`<br>20241227134107 | `09f040acc8852d6750a5f4aad6cac170000d78566ea21986d7c3c30877cd0e29` |

The classes named like their file (`BP_MP5A3`, `BP_MP5A3_T800`, `BP_Mosin_M1891`, `BP_M4_Wormpool_T800`, `BP_M14_M68`, `BP_RPD`, `BP_MG3`, `BP_F89_Specter`, `BP_MPT76_HNA`, `BP_C7A2_C79A2_M203A1`) resolve by that name; their texture is the one in the row. The classes with another name are aliases with their own row in [Alias evidence](#alias-evidence).

14 icons were imported for #174 from `weapons/256x128/black`, the one folder the first import skipped. They are shaded renders, not silhouettes, so they were converted to the white style (see [Converting the images](#converting-the-images)). `c7a2` and `c7a2_c79a2` are byte-identical upstream, so only `c7a2.webp` is committed and `C7A2_C79A2` is an alias. 5 of them are still in the repository (the table below); the other 9 were replaced by the client texture of the same name or removed (see the evidence document).

| Slug | Upstream path (commit above) | Upstream git blob | sha256 of the committed `.webp` |
|---|---|---|---|
| `c7a2` | `weapons/256x128/black/c7a2.png` (same blob as `c7a2_c79a2.png`) | `d60e8fd92b65c9be2b85aa3f294a03efac1e1eab` | `845b9087cbd5860768a1e2e65ab65e24cb5cbd8601fd2d127e5538bea637982a` |
| `c8a3` | `weapons/256x128/black/c8a3.png` | `fd036c6cce66175c7d795a0d5cfd6ff47a609254` | `bc25ab2bd6b5ae71ce0ba9a54bfe9a765c3521a91cd048bbe090c3da0cbc3170` |
| `c8a3_m203` | `weapons/256x128/black/c8a3_m203.png` | `2c2a1e87cbaaa4deee2cab9c4742202dfa9c3c2a` | `911a027fddee36b2e45763089cb5d23b020c9b2c579e790a2439e78cf885ba7f` |
| `g3a3_zpoint` | `weapons/256x128/black/g3a3_zpoint.png` | `f6e9513179bc04ab0a544dca473c97a98b7e1415` | `d14c4291ac64ce4d918877ba7ef83ccbe6a36cba1bdc7c13c2132bd00c324466` |
| `hk51_zpoint` | `weapons/256x128/black/hk51_zpoint.png` | `5ee05e5815c9c5a2f14e0b681bda2a08aa6c3d3d` | `07e7f5ad2efc51a45fef0f11a11cde80a3656f3f2f37c7f2594984f56c40a2db` |

The blob is the git object id from `gh api repos/daeks-archive/squad-assets/git/trees/master?recursive=1`: download the file at the commit above and hash it with `git hash-object` to compare.

### Archive files without a row

The files below are neither client imports nor wiki files, and are not among the 14 black-only icons, so no table above has a row for them. They come from the archive's `weapons/256x128/white`, `vehicles/128x128/inverted` and `roles/128x128/black` folders, were committed unchanged apart from the conversion of [Converting the images](#converting-the-images), and are the files of the cross-check tables in [game-assets-client-evidence.md](game-assets-client-evidence.md#cross-check-of-the-icons-imported-earlier) where the client has a texture of the same name. `scripts/weapon-icon-provenance.test.ts` requires that every image of `weapons`, `vehicles` and `kits` has a row in a provenance table or is named here, and that no file is named in both places. The paths were checked against the archive commit above with `gh api repos/daeks-archive/squad-assets/git/trees/19e0cbf79665b5768ac999c238aa41dcefe5f659?recursive=1`: a weapon or vehicle file is `<folder>/<slug>.png` in the archive folder named, a kit file is `roles/128x128/black/T_role_<slug>.png`. Each file was also compared with its archive source pixel by pixel: the alpha channel differs by at most 0.02 of 255 on average, and the colour of the visible pixels of the kit icons by 0.03 (the vehicle symbols, stored as lossy WebP of quality 85, by up to 1.7); the other archive folders of the same name (`gray`, `black`, `inverted`) are within the same alpha tolerance but their colour does not match.

| Files of `apps/web/public` | Archive folder | Slugs |
|---|---|---|
| `weapons/*.webp` | `weapons/256x128/white` | `14_5mm_ap`, `30mm_ap`, `30mm_he`, `40MM_Proj2`, `40MM_VOG_Proj2`, `81mm_mortar_he`, `81mm_mortar_smoke`, `ag36_bluesmoke`, `ag36_gl`, `ag36_redsmoke`, `ag36_whitesmoke`, `ak74`, `ak74_bayonet`, `ak74gp25`, `ak74m`, `ak74m_1p63`, `ak74m_1p78`, `ak74mgp25`, `ak74mgp25_1p63`, `ak74mgp25_1p78`, `akm`, `akm_bayonet`, `akmgp25`, `akms`, `aks74`, `aks74_1p29`, `aks74m`, `aks74m_1p78`, `aks74u`, `aks74u_45rnd`, `amd65`, `ammobag`, `bgm71_tow`, `camonet`, `coaxialmachinegun`, `coaxialmachinegun_m240c`, `CROWS_M2_Stryker`, `dshk`, `entrenchingtool`, `f1`, `fielddressing`, `fnfal`, `g3a3`, `g3a4`, `g3ka4`, `glock17`, `gp25`, `gp25_bluesmoke`, `gp25_redsmoke`, `gp25_whitesmoke`, `IED`, `incendiarygrenade`, `kornet`, `l109a1`, `l110a2`, `l110a2_susat`, `l129a1`, `l132a1_smoke`, `l132a1_smoke_blue`, `l132a1_smoke_green`, `l132a1_smoke_orange`, `l132a1_smoke_purple`, `l132a1_smoke_red`, `l132a1_smoke_yellow`, `l22a2`, `l22a2_susat`, `l85a2`, `l85a2_acog`, `l85a2_acog_grippod`, `l85a2_classic`, `l85a2_grippod`, `l85a2_susat`, `l85a2_susat_classic`, `l85a2_susat_grippod`, `l85a2ag36`, `l85a2ag36_acog`, `l86a2`, `l86a2_susat`, `m110`, `m110_suppressor`, `m15_mine`, `m18_smoke`, `m18_smoke_black`, `m18_smoke_blue`, `m18_smoke_green`, `m18_smoke_purple`, `m18_smoke_red`, `m18_smoke_yellow`, `m203_gl`, `m203_gl_bluesmoke`, `m203_gl_redsmoke`, `m203_gl_whitesmoke`, `m240b`, `m240b_m145`, `m249`, `m249_aimpoint`, `m249pip`, `m249pip_aimpoint`, `m249pip_elcan`, `m2browning`, `m3maaws_heat`, `m3maaws_smoke`, `m3maaws_tandem`, `M4_acog`, `M4_acog_foregrip`, `M4_acog_killflash`, `M4_acog_killflash_foregrip`, `M4_aimpoint`, `m4_aimpoint_foregrip`, `M4_Carryhandle`, `M4_Carryhandle_foregrip`, `M4_Classic`, `M4_ironsights`, `m4_ironsights_foregrip`, `M4_m203`, `m4_m203_acog`, `m4_m203_aimpoint`, `M4_m203_ironsights`, `m60_detonator`, `m67`, `m72law`, `m9_bayonet`, `m9a1beretta`, `mag58`, `makarov`, `medibag`, `minimi`, `mp443`, `mpl50_shovel`, `nsv`, `nsvt`, `og7v_frag`, `pg7v_heat`, `phonedetonator`, `pkm`, `pkp`, `pkp_1p78`, `pm4_igniter`, `pmmd63`, `ppsh-41`, `ppsh-41_drum`, `ppsh-41_stick`, `razorwire`, `rdg2_smoke`, `rdg2_smoke_black`, `rdg2_smoke_blue`, `rdg2_smoke_green`, `rdg2_smoke_orange`, `rdg2_smoke_purple`, `rdg2_smoke_red`, `rdg2_smoke_yellow`, `repairtool`, `rgd5`, `rkg3`, `rockdecoy`, `rpg26`, `rpg29`, `rpg7`, `rpg7frag`, `rpg7heat`, `rpg7tandem`, `rpg7thermo`, `rpg7v2heat`, `rpg7v2tandem`, `rpg7v2thermo`, `rpk74m`, `rpk74m_1p78`, `rpk_bananamag`, `russianbinoculars`, `s5rocket`, `sa80_bayonet`, `sandbagwall`, `sks`, `sks_bayonet`, `sks_pu`, `smoke_generator`, `sovietbinocs`, `supplies_ammo`, `supplies_ammo_square`, `supplies_construction`, `supplies_construction_square`, `svd`, `sz1_explosive`, `tank_frag`, `tank_heat`, `tank_sabot`, `tank_smoke`, `tm62_mine`, `tnt_1lb_explosive`, `tnt_600g_explosive`, `tt33`, `usbinocs`, `vehiclesmokelaunchers`, `vz61` |
| `vehicles/*.webp` | `vehicles/128x128/inverted` | `map_antiair`, `map_apc`, `map_attackhelo`, `map_boat`, `map_ifv`, `map_jeep`, `map_jeep_antitank`, `map_jeep_artillery`, `map_jeep_logistics`, `map_jeep_transport`, `map_jeep_turret`, `map_jet_a10`, `map_jet_su25`, `map_jet_tornado`, `map_motorcycle`, `map_tank`, `map_trackedapc`, `map_trackedifv`, `map_trackedjeep`, `map_transporthelo`, `map_truck_antiair`, `map_truck_logistics`, `map_truck_transport`, `map_uav` |
| `kits/*.png` | `roles/128x128/black` | `antiair`, `automaticrifleman`, `automaticrifleman_optic`, `breacher`, `cellleader`, `crewman`, `crewman_squadleader`, `designatedmarksman`, `engineer`, `fighter`, `grenadier`, `heavyantitank`, `lightantitank`, `machinegunner`, `medic`, `pilot`, `pilot_squadleader`, `raider`, `recon`, `recruit`, `rifleman`, `rifleman_scoped`, `sapper`, `scout`, `squadleader`, `unarmed` |

## Alias evidence

An engine id gets an icon other than the file of its own name only when the game client proves it. The rows are in [game-assets-client-evidence.md](game-assets-client-evidence.md#alias-evidence); the evidence kinds are:

| Kind | Meaning |
|---|---|
| `client` | The blueprint of the class (`Blueprints/Items/**`, `Vehicles/**`) in client build `26005399` sets `HUDSelectedTexture` itself, or inherits it from a parent blueprint that is a real weapon (a variant of the AK-74 shows the AK-74's texture), and that texture is the icon. A placed deployable (a mine, a charge, razorwire) is the actor that the `DeployableClass` of an item's static info names; it takes the icon of that item |
| `launcher` | The id is a round. Every blueprint that fires it (`WeaponConfig.ProjectileClass`) names the same HUD texture, and at least one of them is a weapon whose own texture is proven. A round that blueprints with different textures fire is excluded |
| `client-default` | The class sets no `HUDSelectedTexture`, so it inherits the default of the generic base it derives from (`BP_GenericMelee`, `BP_GenericGrenade`, `BP_TankGun`, `BP_GenericDeployableWeapon`, ...). That default is what the game's HUD draws while a player holds the weapon, so it is the icon (`BP_Bayonet2000` shows `m9_bayonet`, a tank's armour-piercing round `tank_sabot`). The abstract bases themselves get none |
| `round` | The id is a round fired only by variants of one weapon (another sight or mount: the RPG-7, RPG-7V1 and RPG-7V2; the Mk 19, C16 and L134A1), or by blueprints that all draw one default texture. The icon is that weapon loaded with this round (`RPG7_Frag_Proj2` is `rpg7frag`) |
| `object` | The id is a placed object that kills (razor wire, a placed charge), and the icon is the game's HUD icon of that object |
| `ammo` | The id is a round of a build before `26005399` that differs from a round of the current build only by the colour of its tracer (`Projectile_30mm_HE_Green`); the icon is the one the game draws for that ammunition on every vehicle |

**The rule (acceptance criterion 5 of #174, widened by the Owner on 2026-10-27).** An alias is kept only when its row has one of the kinds above. A name shared by the id and the icon and a similar calibre are not evidence, and a round that different weapons fire (`Projectile_7_62mm`, `Konkurs_Proj2`, `SMAW_Heat_Proj2`) gets no icon. Until 2026-10-27 the default texture of a generic base counted as a placeholder and its classes (`BP_Bayonet2000`, `BP_C13Frag`, the tank armour-piercing rounds) had no icon; the Owner then asked for an icon wherever the game shows one ("сделай 100% покрытие", knife kills without an icon), and the default is what the game's HUD draws for those classes, so it is the `client-default` kind now. An id that fails the rule has no alias and is listed under [Ids that stay without an icon](game-assets-client-evidence.md#ids-that-stay-without-an-icon), where the glyph of its [family](#generic-family-glyphs) is all it shows.

The icon files named like a class (`BP_MG3` and `mg3`) need no alias. They stay only while the client does not contradict them: a file whose name equals the key of a class whose own texture is another one would show that class the wrong art, because file names win over aliases, so 10 such files were removed (`l7a2`, `c9a2`, `browninghp` and seven more; the class has an alias to its real texture instead).

`scripts/weapon-alias-evidence.test.ts` fails when an alias has no row, a row names an id that is no longer an alias, a row's icon differs from the manifest, a row has a kind not in the table above, a `client-default` row names no generic base, or an id of the excluded tables resolves to an icon, so a new alias cannot be merged without its evidence. It checks that the manifest and the documents agree with each other, not the facts against the client: whether a cited blueprint really names the texture is regenerated and compared by the scripts of [Reproducing the client import](#reproducing-the-client-import).

Source of the game facts: the game client itself (Steam app 393380, build `26005399`), the blueprints and data assets exported as JSON with CUE4Parse. Until 2026-10-23 the facts came from a third-party extract of the item blueprints, [`flaviusgud/squad-git`](https://github.com/flaviusgud/squad-git) (commit `201b912b7cdf3a8f41870c7d2c8fad8855f21447`), which has no vehicle weapons, no deployables and no texture for weapons the dedicated server build strips; it is no longer a source. The game draws one HUD texture per loadout (`c7a2_irons`, `c7a2_eotech_foregrip`), and each loadout class now has its own icon.

## Kit icons

`public/kits` holds the role icons the roster and the player card show next to a kit name. `kitIconSrc` (`apps/web/src/app/(dashboard)/servers/[id]/roster-format.ts`) cuts the kit name out of the `role` that `ListPlayers` prints (`CAF_SL_01` is `sl`; a leading faction, a model number such as `95` of `PLANMC_95_AR_01` and a trailing variant number are dropped) and maps it through `KIT_ICONS`. The names of `KIT_ICONS` and the icon of each come from the game's role tables (`Settings/Roles/<faction>/RoleTable_*`, field `UI_Icon`, 625 role ids of build `26005399`; `roles.tsv` of the data export): `sl`, `slcrewman` and `slpilot` had no icon before, `sniper` showed the recon icon although the game gives the sniper its own (`T_role_sniper`), and 17 roles of the PLA, PLAAGF, PLANMC and TLF factions use the scoped or optic variant of the icon of their kit (`ROLE_ICON_OVERRIDES`, by exact role id). The existing icons are the same art as the client's (mean alpha difference 0.06 to 0.65 of 255, palette quantisation); six role icons were added (`sniper`, `dead`, `category_commandsupport`, `category_directcombat`, `category_firesupport`, `category_specialist`) with their rows in [Provenance of the client icons](game-assets-client-evidence.md#provenance-of-the-client-icons). `sniper` is used by `KIT_ICONS`; `dead` and the four `category_*` icons are not: no role id of the game's role tables names them, so nothing in the code references these five files yet.

The kill feed (`combat-log` table, match timeline) shows the kit of the attacker and of the victim through `kitDisplay` (`apps/web/src/app/(dashboard)/combat-log/helpers.ts`) with the same `kitLabel` / `kitIconSrc`. A stored soldier pawn class instead of a role id (the roster did not settle which of the pawn's roles it was) is shown as all its roles, `MachineGunner / Raider`, with an icon only when they all share it. The pawn table, `packages/shared-config/src/soldier-roles.ts`, is generated by `scripts/client-assets/soldier_roles.py` from `scripts/client-assets/data/soldier-roles.tsv` (the `soldier_blueprints` column of `roles.tsv`, one row per pawn and role, 1,030 rows); `scripts/soldier-roles.test.ts` fails when the committed table differs from the generator's output.

## Manifest

`apps/web/src/lib/asset-manifest.ts` is the only list of images:

- `WEAPON_ICONS`, `VEHICLE_ICONS`, `MAP_IMAGES`: file names without `.webp`, as `as const` tuples, so a slug is a literal type. The kit icons (`public/kits`, PNG) are matched by `KIT_ICONS` in `roster-format.ts` instead.
- `WEAPON_ALIASES`: an engine id that has no file of that name, mapped to the icon of the same weapon.
- `MAP_ALIASES`: a layer name whose map part differs from the image name (`Sumari Bala` to `Sumari`).
- `VEHICLE_ASSET_ICONS`: a `vehicle_catalog.asset_id` whose map symbol differs from the one of its class (tracked hulls, reconnaissance hulls, the technical). Each entry has its row under [Vehicle map icons](game-assets-client-evidence.md#vehicle-map-icons).
- `VEHICLE_CLASS_ICONS`: the symbol of each `vehicle_catalog.vehicle_class`.

An alias value is typed as a slug of its tuple, so an alias to a missing file does not compile. `asset-manifest.test.ts` reads the three folders and fails when the tuples and the files on disk differ in either direction, when two names differ only in case or separators, or when a weapon alias repeats what exact matching already finds.

## Matching rules

`squad-assets.ts` exports three functions; each returns a URL under `/weapons`, `/vehicles` or `/maps`, or `null`.

- `weaponIconSrc(engineId)`: strips the `BP_` prefix, then the numeric instance suffix, then `_C` (`BP_SVD_C_2147480000` is `svd`; the instance number sits behind `_C`, so the order matters), then ignores case and every character that is not a letter or digit. The result must equal an icon name or an alias.
- `vehicleIconSrc(assetId, vehicleClass)`: a vehicle with an entry in `VEHICLE_ASSET_ICONS` gets that icon; otherwise the icon of its catalog class (`vehicle_class` is part of the dossier response). The generic `APC` and `IFV` symbols are the wheeled ones, so a wheeled APC or LAV never shows a tracked hull. `Emplacement` and `Other` have no symbol. A vehicle the catalog does not know, and that has no entry, gets no icon: the class is never guessed from the name. The dossier does not hand the stored id to this function: `GET /api/v1/players/:playerId/dossier` resolves it first (below) and the tab passes `catalog_asset_id ?? vehicle_asset_id`.
- `mapImageSrc(layer)`: strips a trailing version (`v1`) and game mode (`RAAS`, `AAS`, `Invasion`, `Insurgency`, `TC`, `Skirmish`, `Destruction`, `Seed`, `Training`), then compares the rest the same way (`Gorodok_RAAS_v1`, `Fool's Road AAS v1` and `Fools_Road` all resolve).

- `vehicleCauseIconSrc(engineId)`: for a vehicle that is itself the cause of a kill (a roadkill, a crash: the log names `BP_BTR82A_RUS` where a weapon would be), the map symbol of the vehicle. The class must be a blueprint (or a turret through its hull) of `VEHICLE_BLUEPRINT_CATALOG_IDS`; `VEHICLE_BLUEPRINT_UI_DATA` (generated next to it) names the `StaticUIData` asset of the blueprint, and `VEHICLE_UI_DATA_ICONS` of the manifest the `MapIcon` of that asset ([Vehicle UI static data](game-assets-client-evidence.md#vehicle-ui-static-data)). `GameAssetIcon` asks it only when `weaponIconSrc` finds nothing.

There is no fuzzy matching for weapons and maps: no prefix or substring lookup, so an id without an icon or alias gets none rather than a near miss (`BP_M4_SomethingNew` does not borrow `M4_acog`; `BP_M4` has the texture its blueprint names). The one fallback for a weapon is the [generic family or cause glyph](#generic-family-glyphs), which is not an icon of any weapon. Soldier classes (`BP_Soldier_*`), generic projectiles and vehicle wreck causes have no icon on purpose ([list](#classes-without-an-icon-on-purpose)); they show a cause glyph. Lookups go through `Map`, so a name such as `constructor` is just an unknown name.

## Vehicle ids and `vehicle_catalog`

The log-ingest parser writes the engine class name as the server prints it, without `_C` and the instance number (`BP_BMP1_INS`, `BP_MTLB_VMK_MIL`), to `combat_events`; `vehicle_catalog.asset_id` holds short ids (`BMP1`, `MTLB_VMK`). The two are joined by one table, `VEHICLE_BLUEPRINT_CATALOG_IDS` in `packages/shared-config/src/vehicle-blueprints.ts`: blueprint class to catalog id, the 494 non-emplacement vehicle blueprints of Squad build 26005399 and 107 turret pawn classes of the same build whose hull the table names. Migration `0170_vehicle_catalog_client_vehicles` adds the 180 catalog rows (#289) that these blueprints point to beyond the 23 seeded by `0032`; it is generated by the same script (insert-if-missing, so an operator edit is kept), and names and classes are the client's (`name_ru` repeats the English display name until an operator edits it). Nothing is guessed from the shape of a name, so a vehicle the table does not name is uncatalogued until the table or the catalog is extended.

- **Writer.** `applyCombatEventsToDossier` (`packages/db/src/dossier/aggregate.ts`) stores `player_vehicle_stats.vehicle_asset_id` and `player_vehicle_kills.victim_vehicle_asset_id` under `canonicalVehicleAssetId(class)`: the catalog id for a class of the table (`BP_BTR80_RUS` and `BP_BTR80_RUS_Desert` are one `BTR80` row), the class unchanged for anything else. `combat_events` keeps the class the log printed. `reconcileDossierAggregates` applies the same table in SQL, so a rebuild produces the same keys.
- **Reader.** The dossier route resolves each stored id with `resolveCatalogAssetId`: (1) an id equal to a catalog id wins (the ids stored since the table, and a row an operator added for a raw class name); (2) otherwise `BP_`, the instance number (`_\d{5,}`) and `_C` are removed and the class is looked up, ignoring case, in the table, provided the catalog still has that row. Rows that resolve to one catalog vehicle are summed (rows stored before the table are one per class), and the response carries the catalog id as `vehicle_asset_id` and as `catalog_asset_id`; an unresolved id keeps its own, with `catalog_asset_id: null` and `unlocalized: true`. The suffix patterns are the ones `assetKey` uses (one definition in `vehicle-catalog.ts`).
- **Rows stored before the table** keep their class names until the backfill: `pnpm db:dossier-reconcile --repair --retained-only` ([procedure](../../operations/dossier-repair.md#vehicle-ids-after-the-blueprint-table)). It rebuilds only the players whose whole history is still in `combat_events`; the rows of a player whose events are gone are not touched, and the reader resolves them anyway.

### Rules of the table

A blueprint belongs to a catalog vehicle when it is the same hull with the same weapon or role in another skin, faction or camouflage; another weapon or role is another vehicle and has no entry. `scripts/client-assets/vehicle_blueprints.py` applies the rules to two inputs committed in `scripts/client-assets/data/` and writes the file; a new game build is one run of the script. `scripts/vehicle-blueprints.test.ts` (part of `pnpm test:scripts`, so of `ci`) runs the script on the committed inputs and fails when the committed table differs from its output, so a hand edit of the table, the migration or an input cannot go unnoticed.

| Input | What it is | Where it comes from |
|---|---|---|
| `data/vehicles.tsv` | the columns `blueprint_class`, `display_name`, `vehicle_type`, `static_ui_data` of the 551 rows of `vehicles.tsv` | the `vehicles.tsv` of the data export ([reproducing](#reproducing-the-client-import)); `cut -f1,2,3,4` of it |
| `data/vehicle-turret-classes.txt` | the 351 blueprint classes under `Vehicles/` whose name contains "turret", one class per line | the package listing of the same build (`retoc list --path`, step 1 of the recipe): every `Vehicles/**/BP_*.uasset` whose name contains `turret`, without folder and extension, sorted by code point (re-deriving it from the same listing gives the same 351 classes) |

The inputs hold class names and the game's display names only, no game asset. The rules, in order:

1. The display name contains "Ural 375 Logistics Truck": `Ural375`. Any other display name that ends in "Logistics Truck": `Logi_Truck` (the trucks are per faction, 21 blueprints).
2. A display name that names the catalog vehicle although the class does not start with its id: "M2A3 IFV" (`BP_BFV*`) is `M2A3`, "Coyote Reconnaissance Vehicle" (`BP_LAV2_Coyote*`) `Coyote`, "M1126 M2HB APC" `M1126_CROWS_M2` (the M240 variants are another weapon), "M-ATV M2HB" and "M-ATV M2HB CROWS" `MRAP_M2` (the M240, Mk19 and TOW variants are other weapons), "Technical DShK" and "Armored Technical DShK" `Technical_DShK`.
3. The class name, split on `_`, starts with the catalog id split on `_` (`BP_BTR80_RUS` is `BTR80`; `BP_BMP1TS_AFU` is not `BMP1` because the token is `BMP1TS`), unless the blueprint is an anti-air variant (vehicle type `AntiAirTracked`: `BP_BMP1_INS_ZU23` is not the BMP-1 IFV). Rules 2 and 3 must agree when both apply.
4. A class that rule 2 named by display name and whose name has the token `m240` is another weapon and gets no entry: `BP_MATV_CROWS_M240` and `BP_MATV_CROWS_M240_Woodland` carry the inherited display name "M-ATV M2HB CROWS", but their weapon is `BP_CROWS_M240` ("M240B CROWS") and their turret `BP_CROWS_Turret_M240`. The M-ATV M240 variants are thereby out of `MRAP_M2` like the M1126 M240 ones. A class that starts with its catalog id keeps its entry whatever its weapon (`BP_RHIB_US_M240` is a RHIB).
5. A turret pawn class gets its hull's catalog id (see below).

6. Every other vehicle blueprint (ground vehicle, boat, helicopter; emplacements and mortars are not vehicles) is a new catalog vehicle: blueprints with one display name (ignoring case) are one vehicle, the asset id is the shortest class without `BP_`, the class follows the client's vehicle type (tank to `MBT`, APC types to `APC`, IFV types to `IFV`, jeeps to `Recon`, transport and logistics types to `Transport` and `Logi`, boats to `Boat`, anti-air and motorcycles to `Other`). Helicopters have no vehicle type; a `Helicopter*` value of `static_ui_data` tells them (`Heli`). A vehicle type outside this map stops the script.

Every catalog id is reached by at least one blueprint (the script stops otherwise). The reasons for single decisions are in [the client evidence](game-assets-client-evidence.md#vehicle-map-icons).

### Turret pawns

The vehicle a possessed player is credited with is the pawn class the log names (`Pawn=BP_M1A2_Turret_Woodland_C_<n>`, see [log-ingest flows](../workers/log-ingest/flows.md)), and a gunner sits in a turret pawn, which `vehicles.tsv` does not list (wrecks and turrets are left out). The client has the turret blueprints (`Vehicles/M1A2/Turrets/BP_M1A2_Turret.uasset`, `BP_M1A2_Turret_Woodland.uasset`), so the table lists the ones that name a catalog hull. What is client data and what is a rule:

- **From the client build:** which turret classes exist (`data/vehicle-turret-classes.txt`) and which hull classes exist and what they are called (`data/vehicles.tsv`). The client does not hand over a pairing of a turret to its hull in these inputs (the blueprint dump that would hold it is not kept), so the pairing is a rule.
- **The rule (rule 5, in the script, applied at generation time only):** remove the one token `turret` (any case) from the class name; when the remaining class is a hull of the table, the turret has that hull's catalog id. The result is written as an explicit entry (`BP_M1A2_Turret_Woodland: 'M1A2', // turret of BP_M1A2_Woodland`); at run time the lookup is an exact match like every other entry, in TypeScript and in the SQL of `reconcileDossierAggregates` alike. A name with no `turret` token, or with it twice, is not paired (`OpenTurret` and `BowTurret` are other tokens).
- **What stays unresolved on purpose:** a turret whose name has another shape or whose hull is not in the table: `BP_M1A2_Loaders_Turret` (the loader's M240), `BP_CROWS_Turret` and `BP_CROWS_Turret_M240` (the M-ATV remote weapon station), `BP_LAV25_Pintle_Turret_Woodland`, `BP_M1126_CROWS_Turret`, `BP_BTR82A_turret` (the hull is `BP_BTR82A_RUS`), `BP_FV510_CTAS40_Turret`, `BP_BMP1_Turret_Technical`, and every turret of a vehicle that has no catalog row. They keep their class name as the stored id and show as uncatalogued, which is better than a guessed vehicle. 107 of the turret classes are paired; the rest are `UNPAIRED_TURRET_CLASSES` (244). They are turret pawns of a vehicle, but the export does not say which hull, so they stay unresolved in the catalog.
- **Only vehicles are "the vehicle a player sits in" (#288).** `isVehiclePawnClass` accepts a hull of the table or an entry of `UNPAIRED_TURRET_CLASSES`. Any other non-soldier pawn (a deployable such as `SQDeployableChildActor_GEN_VARIABLE_BP_PP87Mortar_Baseplate_C_CAT`, an emplacement such as `BP_EmplacedDshk_Tripod`, a pawn the client lists as no vehicle) is not stored as `attacker_vehicle`; log-ingest keeps it raw as `attacker_pawn` in the event payload. Repair of old rows: [step I](../../operations/log-ingest-data-repair.md#i-deployables-and-other-non-vehicle-pawns-as-vehicles-288).
- **Not proven:** that the pawn class of a gunner's seat in a real log is the turret blueprint. The shapes in the tests are the ones of the SquadJS parser and the repository's fixtures; the `Asset Name = BP_M1A2_Woodland` that the `Entered Vehicle` line carries names the hull, which is in the table when it is a catalog vehicle. Capture one real line from the stand's log (#181) to settle it.

## Components

`GameAssetIcon` (`apps/web/src/components/GameAssetIcon.tsx`) renders a weapon or vehicle icon next to a name the caller prints as text. It is decorative (`alt=""`), `loading="lazy"`, with fixed `width`/`height` (32x16 for weapons, 20x20 for vehicles) so a late image does not shift the row, and renders nothing when there is no icon. Used wherever a weapon is printed: the dossier weapons and vehicles tabs, `CombatTable`, the match timeline (`MatchCard`), the teamkills of the player profile (`ActivityCard`) and the kills, deaths and teamkills of the player card on the server page (`player-card-panels.tsx`). For a weapon it shows, in this order: the weapon icon, the map symbol of a vehicle that is itself the cause (`vehicleCauseIconSrc`), the [family or cause glyph](#generic-family-glyphs). A vehicle never gets a glyph.

`MapArt` draws its procedural landscape and, when `mapImageSrc` finds a preview, a lazy decorative `<img>` over it. The landscape stays visible while the preview loads and when the file is missing; the map name is the caption the page passes as children.

## Classes without an icon on purpose

These stored weapon classes name a cause rather than a weapon, so they cannot have a weapon icon and are not gaps; each shows a cause glyph instead ([Generic family glyphs](#generic-family-glyphs)): a soldier pawn the bleed-out glyph, a generic projectile the bullet glyph (or the family its calibre settles), `Grenade` the grenade glyph, a wreck cause the wreck glyph. [`scripts/weapon-icon-coverage.ts`](../../../scripts/weapon-icon-coverage.ts) reads this table (the `Kind` and `Pattern` columns: one case-insensitive regular expression per row, with no `|` inside a pattern) and keeps these classes out of its gap list. A class that has an icon or alias is never treated as one of these. Keep one row per pattern, with the kind (`pawn` or `no-icon`) in the first column and the pattern in backticks in the second.

| Kind | Pattern | Classes |
|---|---|---|
| pawn | `^BP_Soldier` | Soldier pawns (`BP_Soldier_RU_Medic`, also `BP_Soldiers_*`). A `death` row carries the victim's own pawn class when a downed player bleeds out; live ingest and [step D of the data repair](../../operations/log-ingest-data-repair.md#d-weapon-of-bleed-out-deaths-184) replace it with the weapon of the wound, so what stays is a bleed-out whose wound the log does not name. The metrics M1 to M6 leave pawn classes out |
| no-icon | `^(BP_)?Projectile(_.*)?$` | Generic projectile classes (`BP_Projectile`, `BP_Projectile_7_62mm`): the weapon that fired them is unknown |
| no-icon | `^Grenade$` | The literal `Grenade` |
| no-icon | `_destroyed$` | Vehicle wreck cause (`kraz_6322_destroyed`) |
| no-icon | `_Burn$` | Vehicle wreck cause (`BP_M939Truck_Desert_Burn`) |
| no-icon | `_Obliterate$` | Vehicle wreck cause (`TAPV_obliterate`) |
| no-icon | `_Ammocook$` | Vehicle wreck cause (`T62_Mil_Ammocook`) |
| no-icon | `_Crash$` | Helicopter crash cause (`Z8G_Crash`) |

A projectile class of a known round (`BP_Projectile_30mm_HE`, `BP_Projectile_120mm_HEAT`) has an alias when every blueprint that fires it names one HUD texture ([Alias evidence](#alias-evidence)); the pattern only hides the rounds without one (`BP_Projectile_7_62mm`, which hundreds of weapons fire). A class that has an icon is never hidden by it.

## Generic family glyphs

A weapon class with no icon of its own shows a flat, dimmed silhouette of its **family** instead of an empty gap, so a row still says whether it was a rifle, a launcher or a mounted gun. A class that names a cause rather than a weapon shows a **cause** glyph the same way. The glyph is explicitly generic: it says what kind of weapon the class is, never which weapon, and it is never an alias (an alias is the same weapon in another loadout, rule 3 of [Adding an asset](#adding-an-asset)).

- Families (`WEAPON_FAMILIES` in `apps/web/src/lib/weapon-families.ts`): `rifle`, `smg`, `machine-gun`, `sniper`, `launcher` (rocket, missile and grenade-launcher rounds, `*_Proj`), `grenade` (hand and thrown, `*Frag`), `artillery` (mortar rounds, rocket artillery) and `vehicle-gun` (tank, coaxial, cupola, remote and emplaced guns), plus `melee` (a knife or bayonet without an icon, `Projectile_Melee`). The causes: `bleedout` (soldier pawn: a bleed-out whose wound the log does not name), `bullet` (a generic projectile of many guns, `BP_Projectile_7_62mm`), `wreck` (a vehicle that burns, explodes or crashes: `*_Destroyed`, `*_Burn`, `*_Ammocook`, `*_Crash`, `*_Knockedout`), `obstacle` (Hesco walls, towers, sandbags and razor wire without an icon) and `fire` (`BP_TireFire`). A generic projectile whose calibre settles the kind gets that family instead of `bullet`: an artillery shell or bomb `artillery`, `.338` `sniper`, a 23 to 40 mm round `vehicle-gun`, a rifle grenade `launcher`.
- `weaponFamily(engineId)` picks the family from the bare class name with two ordered lists of regular expressions: the causes (`CAUSE_RULES`) first, then the weapons (`FAMILY_RULES`); the first match wins. A rule names a weapon the game ships or a part of the name that only that kind of weapon has. A class that fits no rule gets no glyph; a wrong family is worse than none, so a weapon whose kind is not certain (`BP_TW_338_SWS`, `BP_UAR-10_Optic`, pistols, melee, helicopter and vehicle bodies) stays blank until a rule is added.
- Where the dump settles a family, the rules follow its folder under `Blueprints/Items/` (checked 2026-10-22 by running `weaponFamily` over every record there): `BP_C9A2*`, `BP_C6`, `BP_C6A1`, `BP_C6_Tripod` and `BP_Mag58` are machine guns, so they are not matched by the rifle prefix or the vehicle `c6` and `mag58` tokens (the vehicle mounts `BP_C16_C6`, `BP_C6_LUVW_*`, `BP_C6_Commander_Turret_Weapon`, `BP_*_Mag58*` stay `vehicle-gun`); `*_UGL_*` classes, `BP_M320_HE`, `BP_MGL_HE`, `BP_M3MAAWS_Heat`, `BP_M3MDFSW_Heat` and `BP_FNFAL_GL_HEAT` are `launcher`, not `vehicle-gun` through their `HE` or `HEAT` token. Where the dump disagrees with itself, the class gets no family: `BP_HK416_SDO` ("HK416 + SDO") sits in `Items/MachineGuns` with the LMG suppression profile, but its HUD texture is in `UI/HUD/Inventory/Weapons/Rifles` (`T_M27_Optic_Bipod`) and its static info is `Items/Rifles/StaticInfo/BP_M27_Optic_Bipod_StaticInfo`; `BP_G3A3_Drum*` ("G3A4 + Drum Mag") sits in `MachineGuns` with the same suppression as the G3A3 rifle and a Rifles HUD texture. A wrong family is worse than none, so these three stay blank.
- Never a glyph: logistics trucks as a cause (`*Logi*`) when they are not a vehicle of the client build; a vehicle of the build shows its map symbol instead. `weapon-icon-coverage.test.ts` fails if any class of the snapshot shows nothing at all.
- The icon always wins: `GameAssetIcon` asks `weaponIconSrc` first and draws the glyph (`WeaponFamilyGlyph`, an inline SVG, no files and no cache or proxy changes) only when there is none. Adding a real icon or alias for a class therefore replaces its glyph with no other change.
- The glyphs are original artwork drawn for this project (flat shapes on a 64x32 canvas); no part of them comes from the game or the icon archive, so they raise no licence question. Each carries a Russian tooltip ("Общий значок: ..." for a weapon family, the cause for a cause glyph: "Кровотечение: ранение в логе не найдено", "Пуля: из какого оружия, по логу не определить", "Взрыв или пожар техники", "Заграждение", "Огонь") and is decorative like the icons (`aria-hidden`).
- A glyph does not move **M1**. The [coverage report](#coverage-report) counts it separately in **M6** (non-pawn rows) and **M7** (every row).

To add a family rule, put the weapon name or name part into the matching regular expression (mind the order: a mounted variant such as `M240H_..._DoorGun` must reach `vehicle-gun` before the infantry prefixes), add the class to `weapon-families.test.ts`, run the [coverage report](#coverage-report) on the snapshot and raise the floors of `weapon-icon-coverage.test.ts`.

## Coverage report

`pnpm weapon-icon-coverage` prints how many stored weapon classes resolve to an icon and which frequent ones do not. It resolves every class as `GameAssetIcon` does (`weaponIconSrc`, then `vehicleCauseIconSrc`), so the figures change exactly when the manifest or the vehicle table does.

```bash
DATABASE_URL=postgres://... pnpm weapon-icon-coverage [--top <n>]            # one read-only SELECT on combat_events
pnpm weapon-icon-coverage --csv scripts/fixtures/weapon-icon-coverage.csv    # the frozen snapshot, no database
```

The metric to track is **M1**: `combat_events` rows with a resolving class divided by all rows with a non-pawn class. M2 is the same by class, M3 counts pawn rows too (legacy headline, do not quote), M4 removes the rows of the intentionally iconless classes above from the denominator, M5 is the ceiling of M1, **M6** adds the rows of the non-pawn classes that show a [family or cause glyph](#generic-family-glyphs) to M1's numerator, and **M7** is the same over every row, pawn rows included: the share of rows the user sees an image for (the target is 100 %). The report also prints the glyph rows per family and marks each top gap with its family. `scripts/fixtures/weapon-icon-coverage.csv` is the output of the report's SELECT on the stand data (one server, 2026-09-08 to 2026-09-15; class names and counts only, no player data). Compare a change against it, not against live data: the live numbers move with the log source and with how deaths are attributed to weapons.

On that snapshot (2026-10-27, after the `client-default`, `round`, `object` and `ammo` aliases, the vehicle weapons the client export skipped and the vehicle symbols): M1 92.3 % (17,207 / 18,647), M2 82.9 % (471 / 568), M6 100.0 % (18,647 / 18,647), M7 100.0 % (33,438 / 33,438), M5 ceiling 92.9 %. On 2026-10-25, after the import from the game client: M1 84.6 % (15,767 / 18,647), M2 68.1 % (387 / 568), M6 88.9 % (16,585 / 18,647), M5 ceiling 90.0 %. Before the import (2026-10-23): M1 52.4 % (9,775 rows), M2 25.4 % (144 classes), M6 84.6 % (15,779 rows), M5 88.8 %. M1 rose by 5,992 rows: the HUD textures of 17 replaced and 257 added icons, 1,204 aliases that the client proves (583 by the class's own texture, 502 through a parent blueprint, 42 through a generic base that passes the rule, 22 placed deployables and 55 launcher rounds), and the 10 stale files that no longer shadow a class. M6 rose less because a class that gets an icon stops showing its glyph and was counted either way. The 2026-10-22 and 2026-10-23 figures and the reasons for the earlier drops are in the history of this file (issue #174, #241). `scripts/weapon-icon-coverage.test.ts` holds the figures as floors (a ratchet): it runs in CI with `pnpm test:scripts` and fails when a change lowers M1, M2, M6 or M7, and the `ci` job prints the report into the run summary. Raise the floors in the change that improves coverage.

### What is still missing, and why

What the gap bucket holds now (snapshot, 2026-10-27: 54 classes, 123 rows) and why none of it can get a weapon icon. Every class of the snapshot shows an image (M7 100 %): the classes below show a family or cause glyph.

- **Wreck causes (about 45 classes, 70 rows):** the burning or exploding body of a vehicle under another name than its blueprint (`btr_82_Destroy`, `2a6_Knockedout`, `Raven_Crash_WPMC`). They show the wreck glyph.
- **Commander strikes (`BP_Heavy_Mortarround4`, `BP_S8_Proj2`, 29 rows):** the blueprints that fire them are commander actors (`BP_CommandActor_Mortar_Radius`, `BP_CommandActor_SU25_Rockets_Strafe`) that name no HUD texture in the dedicated server build. They show the artillery and launcher glyphs.
- **Classes the current build no longer has (`BP_M249_Pip_M145`, `BP_M249_Pip_SDO`, 12 rows)** and rounds that different weapons fire (`BP_Konkurs_Proj2`, `BP_40MM_Smoke_Blue_Proj2`). They show their family glyph.

On the stand data of 2026-09-08 to 2026-10-27 (91,018 rows) one class showed nothing: `BP_MTLB_INS` (3 rows). It is a vehicle of the table (`MTLB_AFU`), but its blueprint names no `StaticUIData`; its map symbol comes from an inherited `SQMapIconComponent`. `exports.py` reads that component as the fallback when `StaticUIData` names no `MapIcon`; the committed tables show it from the next regeneration of the export ([#297](https://github.com/seregatipich/squad-admin-panel/issues/297)). `pnpm weapon-icon-coverage --csv scripts/fixtures/weapon-icon-coverage.csv --top 150` prints every remaining gap.

### Reproducing the client import

Everything below runs on a Linux host with Docker and about 90 GB of free disk; no step needs `sudo` or touches a game server. The game client is a licensed download, so the first step needs a Steam account that owns Squad; the work after it is deterministic, and `scripts/client-assets/` holds every script.

**Tools and versions**

| Tool | Version | Verified by |
|---|---|---|
| `steamcmd` | Docker image `steamcmd/steamcmd:latest`, app 393380, platform `windows` | the depot manifest below, listed in the client's `steamapps/appmanifest_393380.acf` |
| `retoc_cli` | 0.1.5, `x86_64-unknown-linux-gnu` release of [trumank/retoc](https://github.com/trumank/retoc) | archive sha256 `3c309a4aea0c6d0a5c6ee31b1d1b32768eb86ac67e3a1890d677eabe6ce26b36` |
| CUE4Parse | [FabianFG/CUE4Parse](https://github.com/FabianFG/CUE4Parse) at commit `77b94fa26cde08d34e80be2ced29c8f8885ff0a7` (Apache-2.0), engine `GAME_Squad` (Unreal Engine 5.7) | the commit id of a `git clone --recursive` checkout |
| .NET SDK | `mcr.microsoft.com/dotnet/sdk:10.0` (10.0.403), image digest `sha256:afd0ccff9d306812a69ef0f47458376b6acb544ae866cfc4b8d28ff0eef35ea7` | the digest |
| Oodle | `liboodle-data-shared.so` of [WorkingRobot/OodleUE](https://github.com/WorkingRobot/OodleUE) release `2026-06-04-1357`, fetched by CUE4Parse at its first run | the release page |
| `sharp` | 0.35.5 (`pnpm add sharp@0.35.5` in a scratch folder; it is not a dependency of the workspace) | the lockfile of that folder |
| Node 26, Python 3.12 | Python uses the standard library only | `node -v`, `python3 --version` |

**The client.** Build `26005399`, depot `393381`, manifest `6133854141110418572` (about 79 GB):

```bash
docker run --rm -it -v "$CLIENT:/game" -v "$STEAM_HOME:/root/Steam" steamcmd/steamcmd:latest \
  +@sSteamCmdForcePlatformType windows +force_install_dir /game +login "<steam login>" +app_update 393380 validate +quit
```

**Environment.**

```bash
export CLIENT_PAKS="$CLIENT/SquadGame/Content/Paks"      # the pakchunk*-Windows.utoc files; no AES key is needed
export CLIENT_ASSETS_WORK=~/client-work                  # scratch folder, outside the repository
export CLIENT_ASSETS_EXPORT=~/squad-data-export          # where the TSV exports go
export CLIENT_ASSETS_BASE_REF=7195743e8                  # the repository state the plan is computed against (before the import)
export RETOC=~/tools/retoc/retoc                         # the retoc binary; its liboo2corelinux64.so.9 sits next to it
export LD_LIBRARY_PATH="$(dirname "$RETOC")"
export SHARP_DIR=~/sharp-scratch                         # the folder where `pnpm add sharp@0.35.5` ran
mkdir -p "$CLIENT_ASSETS_WORK"/{out,lists} "$CLIENT_ASSETS_EXPORT"
```

**1. Read the containers.** The listings give every package path with its container and chunk id (`retoc list`); `extract.sh` builds `scripts/client-assets/SquadExtract` (CUE4Parse in the .NET container) and runs it:

```bash
for f in "$CLIENT_PAKS"/*.utoc; do "$RETOC" list --path --size "$f" > "$CLIENT_ASSETS_WORK/lists/$(basename "$f" .utoc).txt"; done
cd scripts/client-assets && ./extract.sh build
./extract.sh json /paks /out/json '(/Blueprints/[^.]+\.uasset$)|(/Vehicles/[^.]+\.uasset$)|Settings/|Gameplay_Layer_Data|UIStaticDataAssets|MapMarkerDataAssets|DeployableIcons'
./extract.sh json /paks /out/json 'LayerTable|Layer_Table|Level_Table|/Coop/Layers/|/Coop/Maps/.*(_Layer|Layers/)|Automation/'
python3 index.py && python3 texrefs.py          # the compact index and the list of referenced textures
```

The `/Vehicles/` pattern also matches assets that are not blueprints (meshes, materials, animations), so the first run with it starts as a dry run: count the `.uasset` files the new pattern matches in the `retoc` listings, compare the count with that of the previous `BP_[^/]+\.uasset` pattern, and extract only when the growth is what the vehicle folders explain.

**2. Decode the textures.** `tex` writes a PNG per texture and `_report.tsv` (path, size, pixel format, sha256 of the decoded pixels):

```bash
./extract.sh tex /paks /out/tex-weapons 'UI/HUD/Inventory/Weapons/'
./extract.sh tex /paks /out/tex-ui '(UI/HUD/Roles/|UI/HUD/DeployableIcons/|UI/Widgets/Vehicles/|UI/RadialMenu/SelectRole/|UI/Widgets/Units/|FactionSetups/.*UnitIcons/|UI/HUD/Weapon/)'
./extract.sh texlist /paks /out/tex-refs /out/texlist-refs.txt
```

**3. Plan, check, build.** The plan is computed against the repository as it was before the import (`CLIENT_ASSETS_BASE_REF`; `git archive "$CLIENT_ASSETS_BASE_REF" apps/web/public/weapons | tar -x -C "$CLIENT_ASSETS_WORK/base"` gives the old files):

```bash
python3 weapons.py                                     # every blueprint with a HUD texture along its chain -> weapon-rows.json
node compare-icons.mjs "$CLIENT_ASSETS_WORK/base/apps/web/public/weapons" "$CLIENT_ASSETS_WORK/out/tex-weapons" > "$CLIENT_ASSETS_WORK/cmp-existing.tsv"
python3 plan.py && python3 simulate.py && python3 emit.py   # aliases, stale files, build plan; simulate.py re-resolves every class against the final icon set
node build-icons.mjs "$CLIENT_ASSETS_WORK/build-plan.tsv" ../../apps/web/public "$CLIENT_ASSETS_WORK/build-results.tsv"
python3 chunkhash.py                                    # sha256 of the source chunks (retoc get)
python3 gen-manifest.py && python3 gen-docs.py          # asset-manifest.ts blocks and game-assets-client-evidence.md
```

`weapons.py` reads the blueprints; `plan.py` applies the rule of [Alias evidence](#alias-evidence) and prints what it excluded; `simulate.py` reports a class that would resolve to another icon than its blueprint names (it found the ten stale files). The slug of an icon is the texture's asset name without a leading `T_` (and `+` replaced by `_`); an existing file of the same normalised name keeps its name.

**4. The data export.** The same JSON gives the lists other tools need, written to `$CLIENT_ASSETS_EXPORT`:

```bash
python3 layers.py && python3 exports.py   # layers.tsv, weapons.tsv, vehicles.tsv, roles.tsv, factions.tsv, faction-setups.tsv
```

**5. Check.** The tests that read the documents and the files:

```bash
pnpm --filter @squad/web exec vitest run src/lib/asset-manifest.test.ts src/lib/squad-assets.test.ts
pnpm exec tsx --test scripts/weapon-alias-evidence.test.ts scripts/weapon-icon-provenance.test.ts scripts/weapon-icon-coverage.test.ts
pnpm weapon-icon-coverage --csv scripts/fixtures/weapon-icon-coverage.csv
```

The first run of step 1 needs network access (the CUE4Parse checkout, the NuGet packages, the Oodle library). Deleting the client afterwards does not affect the repository: the committed files and the evidence tables are the result; only a re-run of the steps needs the client again.

### History: how the first icons were sourced (option C, wiki route)
Evaluated on 2026-10-23 for #241, before the game client was available. The client route above replaced it; this is the record of why the wiki route was chosen then. Reproduce each step without access to any game server.

| Route | Result |
|---|---|
| Dedicated server through `steamcmd` (app 403240, Linux depot 403242, 14.6 GB) | Works anonymously, but only after `+app_info_update 1` in the same session (without it: `Missing configuration`), with `+@sSteamCmdForcePlatformType linux +@sSteamCmdForcePlatformBitness 64`; the 32-bit client needs 32-bit libraries, so it ran in the `steamcmd/steamcmd` Docker image. **Holds no icon pixels:** the build is cooked for a server, the 382 HUD weapon texture assets (`/Game/UI/HUD/Inventory/Weapons/**`) are 647 to 1,160 bytes each (the header only), and the whole build has two `BulkData` chunks, both map data. It is still the primary source of the texture names and of the blueprint references used above. |
| Game client through `steamcmd` (app 393380) | Anonymous login downloads only the 15 KiB DLC stub; the game depots need a licence. |
| Squad SDK | Distributed through the Epic Games Launcher (Windows, an Epic account): not reachable headless and not tried. It would hold the textures of the weapons that have one; it would not give an icon to a weapon the game gives none. |
| Community wiki (`squad.fandom.com`) with the Internet Archive | **The route used.** The wiki holds 394 PNG files of 256x128 pixels, and 290 of the 381 HUD weapon textures of the dedicated server build have a same-named one. 20 of 21 icons already in the repository are pixel-identical to their same-named wiki file, so the files are the game's art. |

Steps of the import, per class: read `hud_selected_texture` in the dump; confirm the blueprint (or its parent) of that class references the same texture in the server build (`retoc list --path` over `pakchunk*-LinuxServer.utoc` finds the blueprint, `retoc get <utoc> <chunk id>` dumps it, `strings` shows its references); find the wiki file with the texture's name in `https://squad.fandom.com/api.php?action=query&list=allimages` (size 256x128, `image/png`, with its `sha1`); take the Internet Archive snapshot whose SHA-1 equals it (`http://web.archive.org/cdx/search/cdx?url=<CDN address>*`, then `https://web.archive.org/web/<timestamp>id_/<address>`); convert and compare with `sharp`; add the slug to the manifest, the alias, the provenance row and the test case; run the coverage report. The scratch work (download, extraction, conversion) stays outside the repository.

To settle a weapon the game gives no texture (`QBZ-191` and the others above) the Owner can show what the game draws: a screenshot of the in-game inventory of a character carrying it, taken on Training, with the class name from the log. Without that, a family glyph is the honest answer.

Alias review: a class in the top 40 of the report, or with 50 or more rows over the retention window, becomes a work item. State the class, the evidence that it is the same weapon (the game's display name, or an in-game observation on a non-production server; never probe production), the icon or alias, and the provenance row above. A similar name is not evidence: the rule of [Alias evidence](#alias-evidence) accepts a record or a launcher record, and nothing else.

### History: reproducing check 1 (dedicated server build)
Tool: `retoc_cli` 0.1.5 (`retoc --version`), the `x86_64-unknown-linux-gnu` release of [trumank/retoc](https://github.com/trumank/retoc) (archive sha256 `3c309a4aea0c6d0a5c6ee31b1d1b32768eb86ac67e3a1890d677eabe6ce26b36`). Input: the dedicated server depot of Steam app 403240 downloaded as described above (build `26005357`, manifest `8331940709159798163`), `SquadGame/Content/Paks/`. No AES key is needed. For each class:

```bash
PAKS=<depot>/SquadGame/Content/Paks
for f in "$PAKS"/pakchunk*-LinuxServer.utoc; do
  retoc list --path "$f" | grep -H --label="$(basename "$f")" -E '/<BP_Class>\.uasset'      # which container holds the blueprint, and its chunk id
done
retoc get "$PAKS/<container>.utoc" <chunk id> - | strings | grep '/Game/UI/HUD/Inventory/Weapons/'   # the texture the blueprint references
```

The same `list --path` with the pattern `UI/HUD/Inventory/Weapons/<dir>/<texture>\.uasset` shows the texture itself, as a header-only asset. A worked run of both commands on an older server install (build `23797339`, which still has `BP_MG3` and `mg3`; the build of the table is no longer on disk, see below):

```text
pakchunk2-LinuxServer          38bf96f78094af5b00000001 ExportBundleData     ../../../SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/mg3.uasset
pakchunk299-LinuxServer        c17fe1a17d99e73a00000001 ExportBundleData     ../../../SquadGame/Content/Blueprints/Items/MachineGuns/BP_MG3.uasset
...,/Game/Art/Items/MG3/MG3/Game/UI/HUD/Inventory/Weapons/MachineGuns/mg3/Game/Blueprints/Items/MachineGuns/BP_GenericMachineGun...
```

What was recorded for build `26005357`, and what was not. The build was downloaded to a scratch directory, read, and deleted; the raw `retoc` output was not kept, and the build's depot is not on any host now. Kept is the per-class verdict of the script that ran the two commands over every class in the table (`REF-OK <texture>`: the blueprint of that class references the texture in the second column; `REF-ABSENT <texture>`: it does not reference it; the texture is the one the dump names). The 27 lines for the 26 rows of the table (`BP_M16_Wormpool_M150` and `BP_M16_Wormpool_M150_Semi` share a texture) are:

```text
BP_M16_Wormpool_M150 REF-OK T_M16_Wormpool_M150_Foregrip
BP_M16_Wormpool_M150_Semi REF-OK T_M16_Wormpool_M150_Foregrip
BP_EF88_ET552_Foregrip REF-OK T_EF88_Eotech
BP_M4_SimonOffense_EXPS REF-OK T_M4_SimonOffense_EXPS_Foregrip
BP_M4_Wormpool_EXPS REF-OK T_M4_Wormpool_EXPS_Foregrip
BP_M16_Wormpool_T800 REF-OK T_M16_Wormpool_T800_Foregrip
BP_M4_SimonOffense_T800 REF-OK T_M4_SimonOffense_T800_Foregrip
BP_M4_Wormpool_T800 REF-OK T_M4_Wormpool_T800
BP_Mosin_M1891 REF-OK mosinm1891
BP_MP5A3 REF-OK T_mp5a3
BP_M4_Wormpool_M150 REF-OK T_M4_Wormpool_M150_Foregrip
BP_HK417_Optic REF-OK HK417
BP_C7A2_C79A2_M203A1 REF-OK C7A2_c79a2_m203a1
BP_M16_Wormpool_EXPS REF-OK T_M16_Wormpool_EXPS_Foregrip
BP_EF88_Specter_Grippod REF-OK EF88_Grippod
BP_M16_Wormpool_Meupold REF-OK T_M16_Wormpool_Meupold_Bipod
BP_M14_M68 REF-OK T_m14_m68
BP_RPD REF-OK rpd
BP_MG3 REF-OK mg3
BP_EF88_ET552_Grippod REF-OK T_EF88_Eotech_Grippod
BP_F89_Specter REF-OK T_f89_specter
BP_EF88_Specter_SL40 REF-OK EF88_SL40
BP_AUG REF-OK F88
BP_M16A4_M150_Foregrip REF-OK M16A4_acog_foregrip
BP_MPT76_HNA REF-OK T_mpt76_hna
BP_M4_Wormpool_Ironsights REF-ABSENT T_M4_Wormpool_Ironsights_Foregrip
BP_MP5A3_T800_9Mag REF-ABSENT T_MP5A3_T800
```

The two `REF-ABSENT` lines are the classes the [Alias evidence](#alias-evidence) rows mark: their blueprints carry no `HUDSelectedTexture` of their own in this build, and the texture is named by the parent blueprint (`BP_M4_Wormpool_Parent`, `BP_MP5A3_T800`). The parent check is recorded in those rows only as prose; no verdict line of it was kept. Repeating the check needs the depot again (about 14.6 GB; the steps and flags are in the table above) and takes minutes with the commands here. The listing of every container of that build (`retoc list`, no paths) is the only raw `retoc` output still on the machine that ran the import, and it does not name the textures.

## Converting the images

The sources are small PNG or JPEG files (or, for the client, the 256x128 or 128x128 textures decoded from the game's containers), so none is resized. Convert with `sharp` from a script kept outside the repository (it is not a dependency of the workspace):

| Folder | Option |
|---|---|
| `maps` | `.webp({ quality: 78 })` |
| `weapons` | `.webp({ lossless: true })` (white icons on a transparent background) |
| `vehicles` | `.webp({ quality: 85 })` |
| `kits` | `.png({ compressionLevel: 9 })` (128x128, RGBA) |

The 14 icons from the `black` folder are shaded renders (dark grey RGBA), unlike the silhouettes of the `white` folder, whose image lives entirely in the alpha channel of a flat white. They were converted with this rule, per pixel with alpha above zero: RGB becomes white, and alpha becomes `alpha * (0.3 + 0.7 * (1 - L / L98) ^ 0.7)`, where `L` is the pixel luminance (`0.299 R + 0.587 G + 0.114 B`) and `L98` the 98th percentile of the luminance of that icon's visible pixels. Dark areas become the dense, bright areas of the white style, the way an upstream black and white pair of one icon share one alpha channel. Check the result on the UI's dark background (`#1a1d24`), not on a white preview, then save it as lossless webp.

Check the real format with `file` before converting: some upstream `.png` files are JPEG data, and the converted file takes the name of its content, never a false extension. Drop byte-identical duplicates (`md5sum`) instead of committing both.

The client's HUD textures are white or light grey on a transparent background, some with a flat colour accent (the smoke grenades, the ammunition symbols); they are saved as they are and need none of the conversion above, which only applied to the archive's black-only icons. `scripts/client-assets/build-icons.mjs` checks every lossless file pixel by pixel against its source before it writes it.

## Adding an asset

1. Convert the image as above and put `<slug>.webp` into the matching `public/` folder. A texture of the game client is imported with the scripts of [Reproducing the client import](#reproducing-the-client-import), which also write the manifest blocks and the evidence tables.
2. Add the slug to the tuple in `asset-manifest.ts`, in case-insensitive alphabetical order.
3. If logs or the catalog name it differently, add an alias with the exact engine id (weapons), layer name (maps) or catalog `asset_id` (vehicles). Alias only the same weapon in another loadout, or the round a launcher fires; do not alias a different weapon to a similar-looking icon.
4. Add a case to `squad-assets.test.ts` for every new weapon alias (and whenever the matching changes behaviour), and run `pnpm --filter @squad/web exec vitest run src/lib`. Add the alias to the table in [game-assets-client-evidence.md](game-assets-client-evidence.md#alias-evidence) with its evidence (`client` or `launcher`) and run `pnpm exec tsx --test scripts/weapon-alias-evidence.test.ts`.
5. For a weapon icon, add its row to [Provenance of the client icons](game-assets-client-evidence.md#provenance-of-the-client-icons) (`scripts/weapon-icon-provenance.test.ts` checks it) and run the [coverage report](#coverage-report) on the snapshot to see M1 move; raise the floors of `weapon-icon-coverage.test.ts`.

To add a new folder under `public/` (another asset type, or sounds in `audio/`), also add it to `staticAssetCacheHeaders` in `apps/web/next.config.mjs` and to the exclusion in the `matcher` of `apps/web/src/proxy.ts`, and extend `test/headers.test.ts` and `test/proxy.test.ts`.
