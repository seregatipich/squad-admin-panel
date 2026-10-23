# Game assets

The images the web UI shows for Squad content: weapon and vehicle icons and map previews. They are static files in `apps/web/public/{weapons,vehicles,maps}`, listed in a typed manifest and matched to the names the panel stores by `apps/web/src/lib/squad-assets.ts`. Cache headers and the proxy exclusion for these folders: [configuration.md](configuration.md#static-files-in-public).

| Folder | Files | Size | Source dimensions | Shown for |
|---|---|---|---|---|
| `public/weapons` | 249 | 828 KiB | 256x128 (two 128x128, `l7a2` 340x170) | combat log rows, player dossier weapons and destroyed-vehicle tables |
| `public/vehicles` | 24 | 32 KiB | 128x128 | player dossier vehicle tables |
| `public/maps` | 22 | 253 KiB | 375x211 | server cards on the dashboard and the server list (`MapArt`) |

Every file is `.webp`, named after its real format. The names of weapon and map files keep the case of the upstream archive (`M4_acog`, `Al_Basrah`); matching ignores case, so the case only matters on disk.

## Provenance and licence

223 of the 249 weapon icons come from the public GitHub archive [`daeks-archive/squad-assets`](https://github.com/daeks-archive/squad-assets) (head commit `19e0cbf79665b5768ac999c238aa41dcefe5f659`, "update to v2", 2021-03-27; the repository is archived and has no licence; its README says the images are "fetched from Squad SDK, squadmaps.com or collected over the internet"). 209 files are the `weapons/256x128/white` folder of that commit; 14 more are the black-only icons described below. The archive predates later game updates, so it has no image for newer weapons (PLA `QBZ`/`QBU`/`QCW`, `EF88`, `M16`, `MP5`, `Malyuk`, `AK101` and others); option C below sources those the game gives a texture and the wiki carries, and [What is still missing, and why](#what-is-still-missing-and-why) lists the rest.

Owner decision, 2026-10-17: using and extending the icons from this archive is acceptable. No licence text is attached to that decision; the archive grants none, and the repository's MIT licence covers the code, not these images.

Owner decision, 2026-10-23 (issue #241, option C of #174): using the game's own art for the weapon icons the archive lacks is acceptable, and no permission request to the publisher is needed (the Owner's words in chat: "Лицензия по ней нет вопросов никаких все круто"). No licence text is attached to this decision either; the repository's MIT licence covers the code, not these images. The project's rule is unchanged: a wrong or approximated icon is forbidden, so an icon is imported only with the evidence described below, and a class whose game data names no icon texture gets none.

What the rights position rests on, and what it does not. The rights holder of the game's textures is the game's publisher or developer; no licence text from it exists in this repository's reach. The wiki's own statement is the `{{Copyright Game}}` tag on the file pages (checked through `https://squad.fandom.com/api.php?action=query&titles=File:<file>&prop=revisions&rvprop=content&rvslots=main` on 2026-10-23): 24 of the 26 wiki files carry it, under a `== Licensing ==` heading, and the two others, `M16_Wormpool_Meupold_Bipod.png` and `Mpt76_hna.png`, have a page with no licensing text at all. The template ([`Template:Copyright Game`](https://squad.fandom.com/wiki/Template:Copyright_Game)) says the image comes from the video game, "the copyright of which is held by the publisher or developer of the game", and that its use to illustrate articles about the game is "believed to qualify as fair use under United States copyright law". That is the wiki's assertion for its own articles, not a grant to this project, and the CC BY-NC-SA 3.0 licence of the wiki's [copyright notice](https://squad.fandom.com/wiki/Squad_Wiki:Copyrights) covers only what the wiki may lawfully license, which excludes the game's content. The Owner decision above is therefore the whole basis for use here.

The 26 icons imported for option C are the game's own HUD inventory textures (256x128, white on transparent, the style of the archive icons). The game's dedicated server build holds no pixel data of any texture, so they come from the community wiki, which publishes those textures under the texture's name ([How the route was chosen](#how-the-icons-were-sourced-option-c)). Each row is verified three ways:

1. **The game names the texture.** The blueprint dump (`hud_selected_texture` of the class) and the blueprint of that very class in the current dedicated server build (Steam app 403240, build `26005357`, manifest `8331940709159798163`; for `BP_MP5A3_T800_9Mag` and `BP_M4_Wormpool_Ironsights` the parent blueprint, as the rows of [Alias evidence](#alias-evidence) say) both reference `/Game/UI/HUD/Inventory/Weapons/<Game texture>`. The second check lists the texture and reads the blueprint with [`retoc`](https://github.com/trumank/retoc) `list --path` and `get` on the `pakchunk*-LinuxServer.utoc` containers (not encrypted); the commands and what was recorded are under [Reproducing check 1](#reproducing-check-1).
2. **The file is the texture.** The wiki file has the texture's name (case, spaces and the `T_` prefix apart) and 256x128 pixels. Of the 21 icons already in the repository whose same-named wiki file was downloaded as a control, 20 are pixel-identical to it (the alpha channel of both differs by 0.0000), so the wiki files and the archive icons are the same game art; the 21st is `c6a1`, which this repository converted itself from the shaded upstream render.
3. **The bytes are the wiki's.** The Fandom CDN answers scripted downloads with a Cloudflare challenge, which is not bypassed. Each file is the [Internet Archive](https://web.archive.org/) snapshot whose SHA-1 equals the SHA-1 the wiki's own API records for the file's current revision (`https://squad.fandom.com/api.php?action=query&titles=File:<file>&prop=imageinfo&iiprop=sha1`); `sha1sum` of the downloaded file must print that value. A file without such a snapshot is not imported. The snapshot of a row is `https://web.archive.org/web/<snapshot>id_/https://static.wikia.nocookie.net/squad_gamepedia/images/<archived CDN address>`, with the address and the snapshot timestamp from the table. The address is the `url` field of the same API call with `iiprop=url` (`https://squad.fandom.com/api.php?action=query&titles=File:<file>&prop=imageinfo&iiprop=url|sha1|size`); the archive holds some files only under the address without the `?cb=<upload time>` suffix, so the table gives the address exactly as archived.

The PNG is converted to lossless webp with `sharp` (`webp({ lossless: true })`; the visible pixels are compared before saving). The wiki page of a file is `https://squad.fandom.com/wiki/File:<file>`.

| Slug | Game texture (under `/Game/UI/HUD/Inventory/Weapons/`) | Wiki file and its SHA-1 | Archived CDN address and snapshot (UTC) | sha256 of the committed `.webp` |
|---|---|---|---|---|
| `M16_Wormpool_M150_Foregrip` | `Rifles/T_M16_Wormpool_M150_Foregrip` | `M16_Wormpool_M150_Foregrip.png`<br>`d074243daefffc0ef8a7334af6e8809608a2a69b` | `8/83/M16_Wormpool_M150_Foregrip.png/revision/latest?cb=20241208113224`<br>20250210170214 | `96acd0026c0f59608e55eee4734173bbd1c6fabd5bb4635e42f0d56ffb1de656` |
| `EF88_Eotech` | `Rifles/T_EF88_Eotech` | `EF88_Eotech.png`<br>`c66b4cc30eda0d7cd0c946e9cd2ded8e60d0579c` | `c/c4/EF88_Eotech.png/revision/latest?cb=20231107160027`<br>20250823200815 | `b782ac1d7a21e837fedbebd70f25917d88d71afb0a767fed4074a858c82e0e36` |
| `M4_SimonOffense_EXPS_Foregrip` | `Rifles/T_M4_SimonOffense_EXPS_Foregrip` | `M4_SimonOffense_EXPS_Foregrip.png`<br>`faa2bff71130633fd6cda3c0433290ea41e2e92d` | `8/8f/M4_SimonOffense_EXPS_Foregrip.png/revision/latest`<br>20241228075822 | `db4a438b86d0966ffadbb90843ace135ff66f62fe46919105b60ae289a2aff72` |
| `M4_Wormpool_EXPS_Foregrip` | `Rifles/T_M4_Wormpool_EXPS_Foregrip` | `M4_Wormpool_EXPS_Foregrip.png`<br>`c192983f1299577c5d84604cc01df58de63e75ea` | `d/d8/M4_Wormpool_EXPS_Foregrip.png/revision/latest?cb=20241208112635`<br>20241227163800 | `7f27267271488488406bdc8948864b3edde172eb6e3c8654de76f7447adb0116` |
| `M16_Wormpool_T800_Foregrip` | `Rifles/T_M16_Wormpool_T800_Foregrip` | `M16_Wormpool_T800_Foregrip.png`<br>`8280282260ad5deca9948993f0568f6ce2531060` | `1/10/M16_Wormpool_T800_Foregrip.png/revision/latest`<br>20241227044451 | `6fe5633908e863ca869ea577b4e25e86ac4e61efd111b3666ae956b7f0c6da61` |
| `M4_SimonOffense_T800_Foregrip` | `Rifles/T_M4_SimonOffense_T800_Foregrip` | `M4_SimonOffense_T800_Foregrip.png`<br>`f368ff69f82cfa368020cf9581f88f66d8a1b3de` | `9/9e/M4_SimonOffense_T800_Foregrip.png/revision/latest`<br>20241228002841 | `52321cbee03810d5f3c52b14bb41d69ef683114822aa69b76c53305a932a71a2` |
| `M4_Wormpool_T800` | `Rifles/T_M4_Wormpool_T800` | `M4_Wormpool_T800.png`<br>`f6b4e60d2997a286e26319455c40ed4573e52048` | `f/f0/M4_Wormpool_T800.png/revision/latest?cb=20241208112756`<br>20241227121508 | `57942fae33ceb4b7eb80c2a70ca16b541f9e0254ea8966501f133e7c975ce03d` |
| `mosinm1891` | `Rifles/mosinm1891` | `Mosinm1891.png`<br>`e8bdde0d834ae52c3a3098aa92e6e98eb5a241dd` | `4/46/Mosinm1891.png/revision/latest?cb=20231120175959`<br>20251101171311 | `becd082f59460e4e9651ec92e4a6b9ea9ab9cb3c74b22f182c427a9efdfb6497` |
| `mp5a3` | `SubmachineGuns/T_mp5a3` | `Mp5a3.png`<br>`1f325d2329330edfb95c0e14e8999d96dd288c4e` | `4/4c/Mp5a3.png/revision/latest?cb=20241208114132`<br>20241227170759 | `1f4e3444ab8ba4ca840c191adc2692e64d51c95206ed6f6ebf9aa065399ff1ea` |
| `M4_Wormpool_M150_Foregrip` | `Rifles/T_M4_Wormpool_M150_Foregrip` | `M4_Wormpool_M150_Foregrip.png`<br>`8cfff8e6745f19c5846463b529c066522e981bfd` | `9/99/M4_Wormpool_M150_Foregrip.png/revision/latest`<br>20241226172045 | `6919683605d1e8dce29a6ee775eddf2f5c454e51149b0e2e0a575d6127852c7b` |
| `HK417` | `Rifles/HK417` | `HK417.png`<br>`94272af4f5cc1ac36a6ec9ff13f145c4e4f31315` | `c/c7/HK417.png/revision/latest`<br>20250827100355 | `fccaf746a69d48d9b59bc227a1dbb5babaa854d20d7450805e505cfb74122d16` |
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

## Alias evidence

Every entry of `WEAPON_ALIASES` is the same weapon in another loadout or the round a launcher fires, under the loose reading of the owner decision of 2026-10-17: an optic, magazine or foregrip variant of one weapon shares its icon (as `AK74_EXPS_Pro` shares `ak74`). The 17 last rows (issue #241; they cover 18 ids, `M16_Wormpool_M150` and `M16_Wormpool_M150_Semi` share one) are not a loose reading: the class is not a variant of another icon's weapon, the game's own HUD texture for that very class is the icon and has its own file, and the class only differs from the file name. The table below is the second source for each one, next to the first (the upstream archive or the game's HUD texture has the icon, the log has the class).

**The rule (acceptance criterion 5 of #174).** An alias is kept only when the blueprint dump has a record under the very id and either its `display_name` names the weapon of the icon or the game's own HUD texture for that class is the icon (`record`), or a launcher record whose `projectile_class` is the round and whose display name and HUD texture are the icon, with no other record in the dump firing the same round under a different display name or HUD texture (`launcher`); a name shared by the id and the icon, an id the dump lacks (vehicle weapons, deployables), a record without a display name, a different calibre or variant, and a round that launchers with different icons share are not evidence. An id that fails the rule has no alias and is listed in the second table below, where the glyph of its [family](#generic-family-glyphs) is all it shows.

`scripts/weapon-alias-evidence.test.ts` fails when an alias has no row, a row names an id that is no longer an alias, a row's icon differs from the manifest, or a row has any kind but the two above, so a new alias cannot be merged without its evidence. It checks that the manifest and this document agree with each other, not the facts against the blueprint dump: whether a cited record, display name, HUD texture or `projectile_class` really is in the dump is reviewed by hand, by fetching the records at the commit named below.

Source of the game facts: the **blueprint dump**, a public and unlicensed third-party extract of the game's item blueprints, [`flaviusgud/squad-git`](https://github.com/flaviusgud/squad-git) at commit `201b912b7cdf3a8f41870c7d2c8fad8855f21447` (2026-04-25). It is consulted for facts only; nothing from it is copied into the repository. A record is `Blueprints/Items/<folder>/BP_<id>.json`; its `display_name` is the in-game weapon name, `hud_selected_texture` the game's own inventory icon of that class, and for a launcher `projectile_class` is the round it fires. The dump holds hand-held items and projectiles; it has no deployables, no vehicle weapons and no emplacements.

| Kind | Meaning |
|---|---|
| `record` | The dump has a record with this id. Its `display_name` names the weapon of the icon (the optic or grip is added to the name). Where the game's own HUD texture is the icon itself, the row says so |
| `launcher` | The id is a round. Every record whose `projectile_class` is this round carries the display name of one weapon and a HUD texture equal to the icon; a round that records with different display names or HUD textures share is excluded |

The game draws one HUD texture per loadout (`c7a2_irons`, `c7a2_eotech_foregrip`); the 2021 archive has one image per weapon, so every loadout without its own upstream icon takes the base icon. That is the loose reading, not a claim that the images are identical.

| Engine ids | Icon | Kind | Second source |
|---|---|---|---|
| `AK74_Pro`, `AK74_1mag`, `AK74_Pro_1mag` | `ak74` | `record` | "AK-74"; HUD texture `ak74` |
| `AK74_EXPS_Pro`, `AK74_Yoloson_Pro`, `AK74_OKP7_Pro` | `ak74` | `record` | "AK-74 + EXPS", "AK-74 + Yoloson", "AK-74 + OKP-7": the AK-74 with another optic |
| `AK74M_1mag` | `ak74m` | `record` | "AK-74M"; HUD texture `ak74m` |
| `AK74GP25_Pro_Rifle` | `ak74gp25` | `record` | "AK-74 GP-25"; HUD texture `ak74gp25` |
| `AK74GP25_Rifle_EXPS_Pro` | `ak74gp25` | `record` | "AK-74 GP-25 + EXPS": the AK-74 GP-25 with another optic |
| `AK74GP25_Rifle_1P63` | `ak74mgp25_1p63` | `record` | "AK-74 GP-25 + 1P63"; the game's own HUD texture for this class is `ak74mgp25_1p63` (the AK-74M GP-25 + 1P63 image), the icon itself: kept on the HUD texture alone |
| `AK74MGP25_Rifle_1P63` | `ak74mgp25_1p63` | `record` | "AK-74M GP-25 + 1P63"; HUD texture `ak74mgp25_1p63` |
| `AK74MGP25_Rifle_1P78` | `ak74mgp25_1p78` | `record` | "AK-74M GP-25 + 1P78"; HUD texture `ak74mgp25_1p78` |
| `AKMGP25_Rifle` | `akmgp25` | `record` | "AKM GP-25"; HUD texture `akmgp25` |
| `AKM_IMF`, `AKM_1mag` | `akm` | `record` | "AKM"; HUD texture `akm` |
| `AKS74_Pro_4Mags`, `AKS74_1P63`, `AKS74_PSO-1_Pro` | `aks74` | `record` | "AKS-74" (HUD texture `aks74`), "AKS-74 + 1P63", "AKS-74 + PSO-1" |
| `AKS74U_4mags`, `AKS74U_Yoloson` | `aks74u` | `record` | "AKS-74U" (HUD texture `aks74u`), "AKS-74U + Yoloson" |
| `AKS74U_Pro_45Rnd` | `aks74u_45rnd` | `record` | "AKS-74U + Extended Mag"; HUD texture `aks74u_45rnd` |
| `RPK74_Pro`, `RPK74_M150_Pro`, `RPK74_1P29` | `rpk74` | `record` | "RPK-74" (HUD texture `rpk74`), "RPK-74 + TA31", "RPK-74 + 1P29" |
| `RPK_Yoloson` | `rpk` | `record` | "RPK + Yoloson": the RPK with another optic |
| `PKM_1P29`, `PKM_M150_Tracer` | `pkm` | `record` | "PKM + 1p29", "PKM + TA31 + Tracer": the PKM with another optic and ammunition |
| `M240` | `m240b` | `record` | "M240B"; HUD texture `m240b` |
| `M240_M145` | `m240b_m145` | `record` | "M240B + M145"; HUD texture `m240b_m145` |
| `M249_Pip_M68` | `m249pip_aimpoint` | `record` | "M249 PIP + M68"; HUD texture `m249pip_aimpoint` |
| `M110_Optic` | `m110` | `record` | "M110 SASS"; HUD texture `m110` |
| `M110_Optic_Suppressed` | `m110_suppressor` | `record` | "M110 SASS + Suppressor"; HUD texture `m110_suppressor` |
| `M4_Carryhandle_4Mags` | `M4_Carryhandle` | `record` | "M4"; HUD texture `M4_Carryhandle` |
| `M4_Classic_Semi` | `M4_Classic` | `record` | "AR15"; HUD texture `M4_Classic` |
| `M4_Classic_M68_Semi` | `M4_Classic_M68` | `record` | "AR15 + M68"; HUD texture `M4_Classic_M68` |
| `M4_M68` | `M4_aimpoint` | `record` | "M4 + M68" (the M68 is the Aimpoint optic); HUD texture `M4_aimpoint`, the icon itself |
| `M4_M68_Foregrip` | `m4_aimpoint_foregrip` | `record` | "M4 + M68 + Foregrip"; HUD texture `m4_aimpoint_foregrip`, the icon itself |
| `C7A2_C79A2`, `C7A2_C79A2_Foregrip`, `C7A2_ET552_Foregrip`, `C7A2_Ironsights`, `C7A2_Ironsights_Foregrip`, `C7A2_1mag` | `c7a2` | `record` | "C7A2 + C79A2", "C7A2 + C79A2 + Foregrip", "C7A2 + ET552 + Foregrip", "C7A2", "C7A2 + Foregrip": one rifle, a texture per loadout (`c7a2_standard`, `c7a2_irons`, ...) that the archive lacks. Upstream `c7a2` and `c7a2_c79a2` are the same blob |
| `C8A3_C79A2_Foregrip` | `c8a3_c79a2` | `record` | "C8A3 + C79A2 + Foregrip"; the base record `BP_C8A3_C79A2` is "C8A3 + C79A2" |
| `C8A3_ET552_Foregrip`, `C8A3_Ironsights_4mags`, `C8A3_Ironsights_Foregrip` | `c8a3` | `record` | "C8A3 + ET552 + Foregrip", "C8A3", "C8A3 + Foregrip": the C8A3 with another optic or grip |
| `C8A3_ET552_M203` | `c8a3_m203` | `record` | "C8A3 M203A1 + ET552": the C8A3 with the M203 launcher |
| `C9A2_C79A2` | `c9a2` | `record` | "C9A2 + C79A2"; HUD texture `C9A2` |
| `C9A2_Foregrip` | `c9a2` | `record` | "C9A2 CQB + Foregrip": the C9A2 with a grip |
| `BrowningHP_ADF` | `browninghp` | `record` | "Self-Loading Pistol Mk3", the ADF's Hi-Power; kept on the HUD texture `Browning_HiPower`, the icon itself, not on the display name. The CAF record `BP_BrowningHP` is "Hi-Power" |
| `SVD_Optic` | `svd` | `record` | "SVD"; HUD texture `svd` |
| `FNFAL_GL_Rifle`, `FNFAL_GL_HEAT_Rifle` | `fnfal` | `record` | "FN FAL"; HUD texture `fnfal` (the rifle grenades are separate records) |
| `M9A1` | `m9a1beretta` | `record` | "M9A1"; HUD texture `m9a1beretta` |
| `G17`, `G17_5Mags` | `glock17` | `record` | "G17"; HUD texture `glock17` |
| `G17_ExtendedMag_33rd`, `G17_ExtendedMag_33rd_4Mags` | `glock17` | `record` | "G17 + Extended Mag": the G17 with a larger magazine |
| `Vz61_5mags` | `vz61` | `record` | "Vz. 61 Škorpion" (as `BP_Vz61`) |
| `M67Frag` | `m67` | `record` | "M67 Fragmentation"; HUD texture `m67` |
| `F1Frag`, `F1Frag_au` | `f1` | `record` | "F1 Fragmentation"; HUD texture `f1` (the ADF record uses `adff1frag`) |
| `RGD5Frag`, `RGD5Frag_Brown` | `rgd5` | `record` | "RGD-5 Fragmentation"; HUD texture `rgd5` |
| `RPG29_Tandem_Heat_Proj2` | `rpg29` | `launcher` | `BP_RPG29`: "RPG-29 (PG-29V Tandem)"; HUD texture `rpg29`. `BP_RPG29_Optic` fires the same round under the same display name with HUD texture `rpg29_1p38`: the RPG-29 with an optic |
| `RPG26_Rocket_Proj2` | `rpg26` | `launcher` | `BP_RPG26`: "RPG-26"; HUD texture `rpg26` |
| `AT4_Rocket_Proj2` | `at4` | `launcher` | `BP_M136AT4`: "M136 AT4"; HUD texture `at4` |
| `M72A5_Rocket_Proj`, `M72A6_Rocket_Proj` | `m72law` | `launcher` | `M72A5_Rocket_Proj` is fired by `BP_M72A7_M72A5` and `BP_M72A7_M72A5_2mags` ("M72A5-C1", HUD texture `m72law`) only; `M72A6_Rocket_Proj` by `BP_M72A7_LASM` ("L72A9 LASM") and `BP_M72A7_SRAAW` ("M72 SRAAW"), both HUD texture `m72law` |
| `M3MAAWS_Tandem_Heat_Proj2` | `m3maaws_tandem` | `launcher` | `M3MAAWS/BP_M3MAAWS_Tandem`: "M3 MAAWS (FFV751 Tandem)"; HUD texture `m3maaws_tandem`. `BP_M3MDFSW_Tandem` ("M3 MDFSW (FFV751 Tandem)") fires the same round with the same HUD texture and the same icon, so the shared round is accepted |
| `M16_Wormpool_M150`, `M16_Wormpool_M150_Semi` | `M16_Wormpool_M150_Foregrip` | `record` | "M16 Wormpool + M150 + Foregrip", "AR15 Wormpool + M150 + Foregrip"; HUD texture `T_M16_Wormpool_M150_Foregrip`, the icon itself |
| `M16_Wormpool_EXPS` | `M16_Wormpool_EXPS_Foregrip` | `record` | "M16 Wormpool + EXPS + Foregrip"; HUD texture `T_M16_Wormpool_EXPS_Foregrip`, the icon itself |
| `M16_Wormpool_T800` | `M16_Wormpool_T800_Foregrip` | `record` | "M16 Wormpool + T800 + Foregrip"; HUD texture `T_M16_Wormpool_T800_Foregrip`, the icon itself |
| `M16_Wormpool_Meupold` | `M16_Wormpool_Meupold_Bipod` | `record` | "M16 Wormpool + Meupold"; HUD texture `T_M16_Wormpool_Meupold_Bipod`, the icon itself |
| `M16A4_M150_Foregrip` | `M16A4_acog_foregrip` | `record` | "M16A4 + M150 + Foregrip"; HUD texture `M16A4_acog_foregrip`, the icon itself |
| `M4_SimonOffense_EXPS` | `M4_SimonOffense_EXPS_Foregrip` | `record` | "M4 Simon Offense + EXPS"; HUD texture `T_M4_SimonOffense_EXPS_Foregrip`, the icon itself |
| `M4_SimonOffense_T800` | `M4_SimonOffense_T800_Foregrip` | `record` | "M4 Simon Offense + T800 + Foregrip"; HUD texture `T_M4_SimonOffense_T800_Foregrip`, the icon itself |
| `M4_Wormpool_EXPS` | `M4_Wormpool_EXPS_Foregrip` | `record` | "M4 Wormpool + EXPS + Foregrip"; HUD texture `T_M4_Wormpool_EXPS_Foregrip`, the icon itself |
| `M4_Wormpool_M150` | `M4_Wormpool_M150_Foregrip` | `record` | "M4 Wormpool + M150 + Foregrip"; HUD texture `T_M4_Wormpool_M150_Foregrip`, the icon itself |
| `M4_Wormpool_Ironsights` | `M4_Wormpool_Ironsights_Foregrip` | `record` | "M4 Wormpool + Foregrip" (`BP_M4_Wormpool_Ironsights` has no `HUDSelectedTexture` of its own in the current build; its parent `BP_M4_Wormpool_Parent` names `T_M4_Wormpool_Ironsights_Foregrip`); the icon itself |
| `MP5A3_T800_9Mag` | `MP5A3_T800` | `record` | "MP5A3 + T800" (`BP_MP5A3_T800_9Mag` has no `HUDSelectedTexture` of its own in the current build; its parent `BP_MP5A3_T800` names `T_MP5A3_T800`); the icon itself |
| `EF88_ET552_Foregrip` | `EF88_Eotech` | `record` | "EF88 + ET552"; HUD texture `T_EF88_Eotech`, the icon itself |
| `EF88_ET552_Grippod` | `EF88_Eotech_Grippod` | `record` | "EF88 + ET552 + Grippod"; HUD texture `T_EF88_Eotech_Grippod`, the icon itself |
| `EF88_Specter_Grippod` | `EF88_Grippod` | `record` | "EF88 + Specter + Grippod"; HUD texture `EF88_Grippod`, the icon itself |
| `EF88_Specter_SL40` | `EF88_SL40` | `record` | "EF88 SL40 + Specter"; HUD texture `EF88_SL40`, the icon itself |
| `HK417_Optic` | `HK417` | `record` | "HK417"; HUD texture `HK417`, the icon itself |
| `AUG` | `F88` | `record` | "AUG"; HUD texture `F88`, the icon itself |

Open verification, `AUG`: the only row of the table above whose icon is named after another weapon than the class. `BP_AUG` ("AUG") references the HUD texture `/Game/UI/HUD/Inventory/Weapons/Rifles/F88`, and nothing else ties the class to the F88 art: no second record, no launcher, no in-game observation. The evidence is the HUD texture alone. Not verified: that a kill with the AUG draws the F88 rifle in the game. A kill with the AUG on Training (`squad2`, once the Owner has said to test there) with the combat-log class `BP_AUG` and a screenshot of the kill feed or inventory would settle it; if the game draws something else, the row and the alias are removed.

Left without an icon because the rule above is not met. Add one only with a record that names the same weapon or an in-game observation on Training turned into a record row, as the [alias review](#what-is-still-missing-and-why) requires. `scripts/weapon-alias-evidence.test.ts` fails if any of these resolves to an icon without moving to the table above.

| Engine id | Why it stays excluded |
|---|---|
| `M72A7_Rocket_Proj2` | `BP_M72A7` ("M72A7 LAW", HUD texture `m72law`) and `BP_M72A7_2Rounds` fire it, but so do `BP_HAR66` and `BP_HAR66_2mags` ("HAR-66", HUD texture `T_HAR66`): a HAR-66 kill would show the M72 icon. The log names the round, not the launcher |
| `RPG7_Frag_Proj2`, `RPG7_Heat_Proj2`, `RPG7_Tandem_Heat_Proj2` | One round per type is fired by `BP_RPG7_*` ("RPG-7", HUD textures `rpg7frag`, `rpg7heat`, `rpg7tandem`), `BP_RPG7V2_*` ("RPG-7v2", the same textures) and `BP_RPG7V1_*` ("RPG-7V1", HUD textures `rpg7v2frag`, `rpg7v2heat`, `rpg7v2tandem`): the round does not say which launcher was fired, and the repository has an icon for each texture |
| `Kornet_Proj2`, `TOW_Proj`, `S5_Proj2` | The records exist in the dump (`Projectiles/Rockets/...`) without a `display_name`, and no launcher record names them as its `projectile_class`. The icons `kornet`, `bgm71_tow` and `s5rocket` are named after the weapon, which the round id does not prove |
| `Kornet_Safir_Weapon`, `DShK_Technical_Shield`, `M1126_CROWS_M2` | Vehicle weapons: not in the dump (it has no vehicle weapons), so nothing shows they are drawn like `kornet`, `dshk` or `CROWS_M2_Stryker` |
| `Projectile_30mm_HE`, `Projectile_30mm_HE_Green`, `Projectile_30mm_HE_Red` | The records exist without a `display_name`; which gun fires the round is not recorded |
| `BMP2_2A42_AP`, `BMP2_2A42_AP_Desert`, `BTR82A_RUS_2A72_AP`, `BTR82A_RUS_2A72_AP_Desert`, `BTR4_ZTM1_AP`, `BMP1TS_ZTM1_AP`, `BTR80_RUS_KPVT`, `BTR80_RUS_KPVT_Desert`, `BRDM2_INS_KPVT`, `BRDM2_AFU_KPVT` | Vehicle weapons, not in the dump; the calibre in the name (30 mm, 14.5 mm) is the only link to `30mm_ap` and `14_5mm_ap` |
| `Projectile_115mm_HEAT`, `Projectile_120mm_HEAT`, `Projectile_125mm_HEAT`, `Projectile_100mm_Frag`, `Projectile_125mm_Frag` | The records exist in the dump without a `display_name`. One icon for several calibres (`tank_heat`, `tank_frag`) is a similar icon, not the same round |
| `Deployable_IED`, `Deployable_TM62Mine`, `Deployable_M15Mine`, `Deployable_TNT_1lb_Explosive_Timed`, `Deployable_TNT_600g_Explosive_Timed`, `Deployable_M112_C4Explosive`, `Deployable_M112_C4Explosive_Timed`, `Deployable_SZ1_Explosives_Timed`, `Razorwire_Dirty_2`, `InfantryRazorwire` | Deployables: not in the dump, so the name shared with the icon is the only link |
| `AK74_45rnd` | No record under this id, which is enough; the nearest, `BP_AK74_45rnd_Foregrip` ("AK-74 + Foregrip + Extended Mag"), is the record of another id |
| `C6A1_DoorGun` | The dump has the C6A1 ("C6A1 FLEX", icon `c6a1`) but no door-gun record: the mount is a vehicle variant and nothing shows it is drawn like the infantry gun |
| `Kord_Tigr` | The Kord on the Tigr is a vehicle weapon, not in the dump; nothing shows that it is drawn like the emplaced `EmplacedKord_SPP` |
| `Mortarround4` | The dump's `BP_Mortarround4` carries the 82 mm mortar suppression profile; the icon `81mm_mortar_he` is the 81 mm round. A different calibre is not the same weapon |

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

A projectile class of a known round (`BP_Projectile_30mm_HE`, `BP_Projectile_120mm_HEAT`) has no alias, because the dump does not say which gun fires it ([Alias evidence](#alias-evidence)), so the pattern hides it like the generic ones. Narrow the pattern when an identifiable round such as `BP_Projectile_155mm_Artillery` gets an icon of its own.

## Generic family glyphs

A weapon class with no icon of its own shows a flat, dimmed silhouette of its **family** instead of an empty gap, so a row still says whether it was a rifle, a launcher or a mounted gun. The glyph is explicitly generic: it says what kind of weapon the class is, never which weapon, and it is never an alias (an alias is the same weapon in another loadout, rule 3 of [Adding an asset](#adding-an-asset)).

- Families (`WEAPON_FAMILIES` in `apps/web/src/lib/weapon-families.ts`): `rifle`, `smg`, `machine-gun`, `sniper`, `launcher` (rocket, missile and grenade-launcher rounds, `*_Proj`), `grenade` (hand and thrown, `*Frag`), `artillery` (mortar rounds, rocket artillery) and `vehicle-gun` (tank, coaxial, cupola, remote and emplaced guns).
- `weaponFamily(engineId)` picks the family from the bare class name with an ordered list of regular expressions (`FAMILY_RULES`; the first match wins). A rule names a weapon the game ships or a part of the name that only that kind of weapon has. A class that fits no rule gets no glyph; a wrong family is worse than none, so a weapon whose kind is not certain (`BP_TW_338_SWS`, `BP_UAR-10_Optic`, pistols, melee, helicopter and vehicle bodies) stays blank until a rule is added.
- Where the dump settles a family, the rules follow its folder under `Blueprints/Items/` (checked 2026-10-22 by running `weaponFamily` over every record there): `BP_C9A2*`, `BP_C6`, `BP_C6A1`, `BP_C6_Tripod` and `BP_Mag58` are machine guns, so they are not matched by the rifle prefix or the vehicle `c6` and `mag58` tokens (the vehicle mounts `BP_C16_C6`, `BP_C6_LUVW_*`, `BP_C6_Commander_Turret_Weapon`, `BP_*_Mag58*` stay `vehicle-gun`); `*_UGL_*` classes, `BP_M320_HE`, `BP_MGL_HE`, `BP_M3MAAWS_Heat`, `BP_M3MDFSW_Heat` and `BP_FNFAL_GL_HEAT` are `launcher`, not `vehicle-gun` through their `HE` or `HEAT` token. Where the dump disagrees with itself, the class gets no family: `BP_HK416_SDO` ("HK416 + SDO") sits in `Items/MachineGuns` with the LMG suppression profile, but its HUD texture is in `UI/HUD/Inventory/Weapons/Rifles` (`T_M27_Optic_Bipod`) and its static info is `Items/Rifles/StaticInfo/BP_M27_Optic_Bipod_StaticInfo`; `BP_G3A3_Drum*` ("G3A4 + Drum Mag") sits in `MachineGuns` with the same suppression as the G3A3 rifle and a Rifles HUD texture. A wrong family is worse than none, so these three stay blank.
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

On that snapshot (2026-10-23): M1 52.4 % (9,775 / 18,647), M2 25.4 % (144 / 568), M6 84.6 % (15,779 / 18,647), M5 ceiling 88.8 %. M1 rose from 41.6 % (7,763 rows, 2026-10-22) with the 26 game HUD textures of option C (28 classes, 2,012 rows); M6 did not move because a class that gets an icon stops showing its glyph and was counted either way. The 2026-10-22 figures were lower than the 48.8 %, 89.6 % and 92.6 % of 2026-10-19 because 35 aliases without a second source (1,105 snapshot rows, most of them the 30 mm and tank rounds that the intentionally-iconless pattern now hides, which no glyph covers) were removed from the manifest for criterion 5, and the review of #174 removed four more rounds that launchers with different icons share (`M72A7_Rocket_Proj2`, three `RPG7` rounds; 232 rows, which now show the launcher glyph) and took `BP_HK416_SDO` (53 rows) out of the rifle family; the floors were lowered to those measured values and moved up again only with evidence-backed icons. `scripts/weapon-icon-coverage.test.ts` holds these as floors (a ratchet): it runs in CI with `pnpm test:scripts` and fails when a change lowers M1, M2 or M6, and the `ci` job prints the report into the run summary. Raise the floors in the change that improves coverage.

### What is still missing, and why

What the gap bucket holds now (snapshot of 2026-10-23, 368 gap classes, 6,782 rows) and what each part needs:

- **The game sets no icon texture for the weapon (PLA `QBZ-191`/`QBZ-192`/`QBU-191`/`QCW-05`/`QJ*`, `SVDM`; about 2,100 rows).** The dump has `hud_selected_texture` null for them, and their blueprints in the current dedicated server build, parents included, leave `HUDSelectedTexture` unset (`BP_QBZ191_Parent`, `BP_QBU-191_DMR_Parent`, `BP_QBZ192_Parent` carry the property without a value). There is no icon of the weapon to import, so they keep the family glyph. A wiki file of an older sibling (`Qbz95-1.png`) is not evidence: no game data ties it to the class.
- **The game has an icon texture for the weapon that neither the dump nor the wiki carries (`Malyuk`, 14 textures in `Art/Items/Malyuk/UI/`; `UAR-10`, `uar10` and `uar10_iron` in `Art/Items/UAR-10/UI/`; 375 + 94 rows).** The dump reports no texture for them, but the current build's blueprints reference these ones (`BP_Malyuk_545_M150` names `/Game/Art/Items/Malyuk/UI/malyuk_545_m150`, `BP_UAR-10_Optic` names `/Game/Art/Items/UAR-10/UI/uar10`), and the dedicated server holds only their headers. The pixels need the game client's files (the Squad SDK or a licensed Steam install); only the Owner can supply them.
- **The dump names a HUD texture and no icon is imported yet (72 classes, 1,642 rows).** Of these, the wiki files of nine textures are not in the Internet Archive, and the Fandom CDN refuses scripted downloads, so the bytes could not be verified: `Ak101_hna.png` (`BP_AK101_PushCO_EXPS`, 162 rows), `T_TW_338_SWS.PNG` (`BP_TW_338_SWS`, 158), `AK101_T800_Foregrip.png` (102), `AK101_M150_Foregrip.png` (76), `M16A2_3x20.png` (53), `M16A4_acog.png` (44), `Mosin_sniper.png` (44), `M16A2_M203.png` (19), `SKSTazco_T800.PNG` (19). Opening the file page in a browser and saving the file gives the missing bytes; `sha1sum` must equal the SHA-1 the wiki API records, and the import then follows the steps below. Four classes name a texture the current build does not confirm (`BP_EF88_Specter_Foregrip` 169 rows, `BP_C13Frag` 71, `BP_HK416_SDO` 53, `BP_AK101_PushCO_Foregrip` 26): they stay out until a record agrees. The rest is the tail below the 100 most frequent classes, which the import did not process.
- **No record in the dump (176 classes, 1,406 rows) or no icon on a round (27 classes, 833 rows).** Vehicle weapons, deployables, mortar and rocket rounds: the rule of [Alias evidence](#alias-evidence) is unchanged.

### How the icons were sourced (option C)

Evaluated on 2026-10-23 for #241. Reproduce each step without access to any game server.

| Route | Result |
|---|---|
| Dedicated server through `steamcmd` (app 403240, Linux depot 403242, 14.6 GB) | Works anonymously, but only after `+app_info_update 1` in the same session (without it: `Missing configuration`), with `+@sSteamCmdForcePlatformType linux +@sSteamCmdForcePlatformBitness 64`; the 32-bit client needs 32-bit libraries, so it ran in the `steamcmd/steamcmd` Docker image. **Holds no icon pixels:** the build is cooked for a server, the 382 HUD weapon texture assets (`/Game/UI/HUD/Inventory/Weapons/**`) are 647 to 1,160 bytes each (the header only), and the whole build has two `BulkData` chunks, both map data. It is still the primary source of the texture names and of the blueprint references used above. |
| Game client through `steamcmd` (app 393380) | Anonymous login downloads only the 15 KiB DLC stub; the game depots need a licence. |
| Squad SDK | Distributed through the Epic Games Launcher (Windows, an Epic account): not reachable headless and not tried. It would hold the textures of the weapons that have one; it would not give an icon to a weapon the game gives none. |
| Community wiki (`squad.fandom.com`) with the Internet Archive | **The route used.** The wiki holds 394 PNG files of 256x128 pixels, and 290 of the 381 HUD weapon textures of the dedicated server build have a same-named one. 20 of 21 icons already in the repository are pixel-identical to their same-named wiki file, so the files are the game's art. |

Steps of the import, per class: read `hud_selected_texture` in the dump; confirm the blueprint (or its parent) of that class references the same texture in the server build (`retoc list --path` over `pakchunk*-LinuxServer.utoc` finds the blueprint, `retoc get <utoc> <chunk id>` dumps it, `strings` shows its references); find the wiki file with the texture's name in `https://squad.fandom.com/api.php?action=query&list=allimages` (size 256x128, `image/png`, with its `sha1`); take the Internet Archive snapshot whose SHA-1 equals it (`http://web.archive.org/cdx/search/cdx?url=<CDN address>*`, then `https://web.archive.org/web/<timestamp>id_/<address>`); convert and compare with `sharp`; add the slug to the manifest, the alias, the provenance row and the test case; run the coverage report. The scratch work (download, extraction, conversion) stays outside the repository.

To settle a weapon the game gives no texture (`QBZ-191` and the others above) the Owner can show what the game draws: a screenshot of the in-game inventory of a character carrying it, taken on Training, with the class name from the log. Without that, a family glyph is the honest answer.

Alias review: a class in the top 40 of the report, or with 50 or more rows over the retention window, becomes a work item. State the class, the evidence that it is the same weapon (the game's display name, or an in-game observation on a non-production server; never probe production), the icon or alias, and the provenance row above. A similar name is not evidence: the rule of [Alias evidence](#alias-evidence) accepts a record or a launcher record, and nothing else.

### Reproducing check 1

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
3. If logs or the catalog name it differently, add an alias with the exact engine id (weapons), layer name (maps) or catalog `asset_id` (vehicles). Alias only the same weapon in another loadout, or the round a launcher fires; do not alias a different weapon to a similar-looking icon.
4. Add a case to `squad-assets.test.ts` for every new weapon alias (and whenever the matching changes behaviour), and run `pnpm --filter @squad/web exec vitest run src/lib`. Add the alias to the table in [Alias evidence](#alias-evidence) with its second source and run `pnpm exec tsx --test scripts/weapon-alias-evidence.test.ts`.
5. For a weapon icon, add its row to [Provenance and licence](#provenance-and-licence) and run the [coverage report](#coverage-report) on the snapshot to see M1 move.

To add a new folder under `public/` (another asset type, or sounds in `audio/`), also add it to `staticAssetCacheHeaders` in `apps/web/next.config.mjs` and to the exclusion in the `matcher` of `apps/web/src/proxy.ts`, and extend `test/headers.test.ts` and `test/proxy.test.ts`.
