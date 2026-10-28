# Game assets: evidence from the game client

Evidence for the icons imported from the Squad game client (Steam app 393380, build `26005399`) for issue #174, option C of #241: the alias evidence, the vehicle map icons, the cross-check of the icons imported earlier, and the provenance of every imported file. The rules, the matching code and the commands that reproduce all of this are in [game-assets.md](game-assets.md); this file only holds the tables, which are long, and `scripts/weapon-alias-evidence.test.ts` and `scripts/weapon-icon-provenance.test.ts` read them next to the ones in that file.

Owner decision, 2026-10-23 (issue #241): using the game's own art is acceptable ([Provenance and licence](game-assets.md#provenance-and-licence)). The icons are the game's HUD textures, converted without any change of the visible pixels (lossless webp for `weapons`, quality 85 webp for `vehicles`, lossless PNG for `kits`).

| What | Count |
|---|---|
| HUD, map and role textures decoded from the client | 879 (every texture under `UI/HUD/Inventory/Weapons`, `UI/HUD/Roles`, `UI/HUD/DeployableIcons`, `UI/Widgets/Vehicles`, the unit icons and the textures that the exported blueprints and widgets reference) |
| Engine ids aliased to an icon | 1,204: 583 by the class's own texture, 502 through a parent blueprint, 42 through a `BP_Generic*` base, 22 placed deployables, 55 launcher rounds |
| Files added to `public/weapons` | 257 |
| Files of `public/weapons` replaced by the client texture | 17 |
| Files of `public/weapons` removed (they showed another weapon than the client names for the class) | 10 |
| Files added to `public/vehicles` | 47 |
| Files added to `public/kits` | 6 |

## Alias evidence

Every engine id of `WEAPON_ALIASES`. A row names the icon and the evidence: the blueprint of the class (`Blueprints/Items/**`, `Vehicles/**`) in the client build sets `HUDSelectedTexture` itself or inherits it from a parent blueprint (kind `client`), a placed deployable (mine, charge, razorwire) is the actor that an item's static info places (kind `client`), or a round is fired only by blueprints that all name one HUD texture (kind `launcher`). A texture that a blueprint inherits from a `BP_Generic*` base counts only when the class also inherits its display name from that base, or the texture name is part of the class name, or the alias was accepted before on the 2026-10-17 evidence and the client agrees. The ids that fail this stay in the table of [Ids that stay without an icon](#ids-that-stay-without-an-icon).

| Engine ids | Icon | Kind | Source |
|---|---|---|---|
| `BRDM2_AFU_KPVT`, `BRDM2_GFI_KPVT`, `BRDM2_INS_KPVT`, `BRDM2_KPVT_Insurgents`, `BRDM2_MIL_KPVT`, `BRDM2_RUS_Desert_KPVT`, `BRDM2_RUS_KPVT`, `BTR80_GFI_KPVT`, `BTR80_INS_KPVT`, `BTR80_Militia_KPVT`, `BTR80_RUS_KPVT_Desert` | `14_5mm_ap` | `client` | "KPVT BZT Armor-Piercing Incendiary"; HUD texture `VehicleWeapons/14_5mm_ap` inherited from `BP_BTR80_RUS_KPVT` |
| `BTR80_RUS_KPVT` | `14_5mm_ap` | `client` | "KPVT BZT Armor-Piercing Incendiary"; HUD texture `VehicleWeapons/14_5mm_ap` set by the class itself |
| `Projectile_14_5mm` | `14_5mm_ap` | `launcher` | every blueprint that fires the round (`BP_BRDM2_AFU_KPVT`, `BP_BRDM2_GFI_KPVT`, `BP_BRDM2_INS_KPVT`, `BP_BRDM2_KPVT_Insurgents`, `BP_BRDM2_MIL_KPVT`, `BP_BRDM2_RUS_Desert_KPVT`, `BP_BRDM2_RUS_KPVT`, `BP_BTR80_GFI_KPVT`, `BP_BTR80_INS_KPVT`, `BP_BTR80_Militia_KPVT`, `BP_BTR80_RUS_KPVT`, `BP_BTR80_RUS_KPVT_Desert`) names HUD texture `VehicleWeapons/14_5mm_ap`; display names "KPVT BZT Armor-Piercing Incendiary" |
| `BMP1TS_ZTM1_AP`, `BMP2_2A42_AP`, `BMP2_2A42_AP_Desert`, `BMP2_AFU_2A42_AP`, `BMP2_GFI_2A42_AP`, `BMP2M_2A42_AP`, `BMP2M_2A42_AP_Desert`, `BTR4_ZTM1_AP`, `BTR82A_RUS_2A72_AP_Desert` | `30mm_ap` | `client` | "3UBR8 30mm Armor Piercing Discarding Sabot", "3UBR6 30mm Armor Piercing"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_BTR82A_RUS_2A72_AP` |
| `Scimitar_Rarden_AP_Woodland` | `30mm_ap` | `client` | "NM225 30mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_Scimitar_Rarden_AP` |
| `Warrior_CTAS_AP_Woodland` | `30mm_ap` | `client` | "Telescoped 40mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_Warrior_CTAS_AP` |
| `Warrior_Rarden_AP_Tan` | `30mm_ap` | `client` | "NM225 30mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_Warrior_Rarden_AP` |
| `ZBD05_ZPT-99_AP`, `ZBD05_ZPT-99_AP_Woodland`, `ZBD05_ZPT-99_APFSDS`, `ZBD05_ZPT-99_APFSDS_Woodland`, `ZBL08_ZPT-99_APFSDS`, `ZBL08_ZPT-99_APFSDS_Desert` | `30mm_ap` | `client` | "DTC10-30 30mm Armor Piercing", "DTC041A-30 30mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_ZBL08_ZPT-99_AP` |
| `ZSL92_ZPT90_AP_Desert`, `ZSL92_ZPT90_AP_Naval` | `30mm_ap` | `client` | "25mm Armor Piercing Discarding Sabot"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_ZSL92_ZPT90_AP` |
| `BMD4M_2A72_AP`, `BMP3M_2A72_AP`, `BTR82A_RUS_2A72_AP`, `MTLB_30mm_AP_gun`, `Scimitar_Rarden_AP`, `Warrior_CTAS_AP`, `Warrior_Rarden_AP`, `ZBD04A_ZPT99_AP`, `ZBL08_ZPT-99_AP`, `ZSL92_ZPT90_AP` | `30mm_ap` | `client` | "3UBR8 30mm Armor Piercing Discarding Sabot", "3UBR6 30mm Armor Piercing", "NM225 30mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` set by the class itself |
| `Projectile_30mm_AP` | `30mm_ap` | `launcher` | every blueprint that fires the round (`BP_BMD4M_2A72_AP`, `BP_BMP1TS_ZTM1_AP`, `BP_BMP3M_2A72_AP`, `BP_BTR4_ZTM1_AP`, `BP_BTR82A_RUS_2A72_AP`, `BP_BTR82A_RUS_2A72_AP_Desert`, `BP_MTLB_30mm_AP_gun`, `BP_Scimitar_Rarden_AP`, `BP_Scimitar_Rarden_AP_Woodland`, `BP_Warrior_CTAS_AP`, `BP_Warrior_CTAS_AP_Woodland`, `BP_Warrior_Rarden_AP`, `BP_Warrior_Rarden_AP_Tan`, `BP_ZBD04A_ZPT99_AP`, `BP_ZBD05_ZPT-99_AP`, `BP_ZBD05_ZPT-99_AP_Woodland`, `BP_ZBL08_ZPT-99_AP`, `BP_ZSL92_ZPT90_AP`, `BP_ZSL92_ZPT90_AP_Desert`, `BP_ZSL92_ZPT90_AP_Naval`) names HUD texture `VehicleWeapons/30mm_ap`; display names "25mm Armor Piercing Discarding Sabot", "3UBR6 30mm Armor Piercing", "3UBR8 30mm Armor Piercing Discarding Sabot" |
| `BMP2_2A42_HE_Desert`, `BMP2_AFU_2A42_HE`, `BMP2M_2A42_HE`, `BMP2M_2A42_HE_Desert` | `30mm_he` | `client` | "3UOR6 30mm Fragmentation Tracer"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_BMP2_2A42_HE` |
| `BMP1TS_ZTM1_HE`, `BTR4_ZTM1_HE`, `BTR82A_RUS_2A72_HE_Desert` | `30mm_he` | `client` | "3UOR6 30mm Fragmentation Tracer"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_BTR82A_RUS_2A72_HE` |
| `Emplaced_ZU23-2_Antiaircannon_Weapon_INS` | `30mm_he` | `client` | "ZU-23 OFZT Fragmentation Tracer"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_Emplaced_ZU23-2_Antiaircannon_Weapon` |
| `Emplaced_ZU23-2_Antiaircannon_Weapon_Deployable_INS` | `30mm_he` | `client` | "ZU-23 OFZT Fragmentation Tracer"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_Emplaced_ZU23-2_Antiaircannon_Weapon_Deployable` |
| `Scimitar_Rarden_HE_Woodland` | `30mm_he` | `client` | "NM232 30mm High Explosive Tracer"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_Scimitar_Rarden_HE` |
| `Warrior_CTAS_HE_Woodland` | `30mm_he` | `client` | "Telescoped 40mm General-Purpose Tracer"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_Warrior_CTAS_HE` |
| `Warrior_Rarden_HE_Tan` | `30mm_he` | `client` | "NM232 30mm High Explosive Tracer"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_Warrior_Rarden_HE` |
| `ZBD05_ZPT-99_HE_Woodland` | `30mm_he` | `client` | "DTB02-30 30mm High Explosive Fragmentation"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_ZBD05_ZPT-99_HE` |
| `ZBL08_ZPT-99_HEFrag_Desert` | `30mm_he` | `client` | "DTB02-30 30mm High Explosive Fragmentation"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_ZBL08_ZPT-99_HEFrag` |
| `ZSL92_ZPT90_HE_Desert`, `ZSL92_ZPT90_HE_Naval` | `30mm_he` | `client` | "25mm Fragmentation Tracer"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_ZSL92_ZPT90_HE` |
| `BMD4M_2A72_HE`, `BMP2_2A42_HE`, `BMP2_GFI_2A42_HE`, `BMP3M_2A72_HE`, `BTR82A_RUS_2A72_HE`, `Emplaced_ZU23-2_Antiaircannon_Weapon`, `Emplaced_ZU23-2_Antiaircannon_Weapon_Deployable`, `MTLB_30mm_HE_gun`, `Scimitar_Rarden_HE`, `Warrior_CTAS_HE`, `Warrior_Rarden_HE`, `ZBD04A_ZPT99_HEFrag`, `ZBD05_ZPT-99_HE`, `ZBL08_ZPT-99_HEFrag`, `ZSL92_ZPT90_HE` | `30mm_he` | `client` | "3UOR6 30mm Fragmentation Tracer", "ZU-23 OFZT Fragmentation Tracer", "3UOR6 High Explosive Fragmentation"; HUD texture `VehicleWeapons/30mm_he` set by the class itself |
| `Projectile_23mm_HE`, `Projectile_30mm_HE`, `Projectile_30mm_HE_Red_Rarden`, `Projectile_40mm_GPR` | `30mm_he` | `launcher` | every blueprint that fires the round (`BP_BMD4M_2A72_HE`, `BP_BMP1TS_ZTM1_HE`, `BP_BMP2M_2A42_HE`, `BP_BMP2M_2A42_HE_Desert`, `BP_BMP2_2A42_HE`, `BP_BMP2_2A42_HE_Desert`, `BP_BMP2_AFU_2A42_HE`, `BP_BMP2_GFI_2A42_HE`, `BP_BMP3M_2A72_HE`, `BP_BTR4_ZTM1_HE`, `BP_BTR82A_RUS_2A72_HE`, `BP_BTR82A_RUS_2A72_HE_Desert`, `BP_Emplaced_ZU23-2_Antiaircannon_Weapon`, `BP_Emplaced_ZU23-2_Antiaircannon_Weapon_Deployable`, `BP_Emplaced_ZU23-2_Antiaircannon_Weapon_Deployable_INS`, `BP_Emplaced_ZU23-2_Antiaircannon_Weapon_INS`, `BP_MTLB_30mm_HE_gun`, `BP_Scimitar_Rarden_HE`, `BP_Scimitar_Rarden_HE_Woodland`, `BP_Warrior_CTAS_HE`, `BP_Warrior_CTAS_HE_Woodland`, `BP_Warrior_Rarden_HE`, `BP_Warrior_Rarden_HE_Tan`, `BP_ZBD04A_ZPT99_HEFrag`, `BP_ZBD05_ZPT-99_HE`, `BP_ZBD05_ZPT-99_HE_Woodland`, `BP_ZBL08_ZPT-99_HEFrag`, `BP_ZBL08_ZPT-99_HEFrag_Desert`, `BP_ZSL92_ZPT90_HE`, `BP_ZSL92_ZPT90_HE_Desert`, `BP_ZSL92_ZPT90_HE_Naval`) names HUD texture `VehicleWeapons/30mm_he`; display names "25mm Fragmentation Tracer", "3UOR6 30mm Fragmentation Tracer", "3UOR6 High Explosive Fragmentation" |
| `AAVP7A1_MK19_Woodland` | `40mmhedp` | `client` | "MK19"; HUD texture `VehicleWeapons/40mmhedp` inherited from `BP_AAVP7A1_MK19` |
| `C16_MK19_Desert` | `40mmhedp` | `client` | "Protector C16"; HUD texture `VehicleWeapons/40mmhedp` inherited from `BP_C16_MK19` |
| `SancakRWS_MK19_Desert` | `40mmhedp` | `client` | "RWS MK19"; HUD texture `VehicleWeapons/40mmhedp` inherited from `BP_SancakRWS_MK19` |
| `AAVP7A1_MK19`, `C16_MK19`, `M1117_MK19`, `SancakRWS_MK19` | `40mmhedp` | `client` | "MK19", "Protector C16", "RWS MK19"; HUD texture `VehicleWeapons/40mmhedp` set by the class itself |
| `81mmMortar`, `L16mortar` | `81mm_mortar_he` | `client` | "C70A2 81mm High Explosive", "L15A4 81mm High Explosive"; HUD texture `VehicleWeapons/81mm_mortar_he` inherited from `BP_M252mortar` |
| `2b14podnosmortar`, `Emplaced_HellCannon`, `M1937mortar`, `M252mortar`, `PP87Mortar` | `81mm_mortar_he` | `client` | "VO-832DU 82mm High Explosive", "Blessed Propane Tank", "M821A1 81mm High Explosive"; HUD texture `VehicleWeapons/81mm_mortar_he` set by the class itself |
| `Mortarround4`, `Projectile_Hell_Cannon` | `81mm_mortar_he` | `launcher` | every blueprint that fires the round (`BP_2b14podnosmortar`, `BP_81mmMortar`, `BP_Emplaced_HellCannon`, `BP_L16mortar`, `BP_M1937mortar`, `BP_M252mortar`, `BP_PP87Mortar`, `BP_Technical_M1937mortar`, `BP_Technical_M252mortar`) names HUD texture `VehicleWeapons/81mm_mortar_he`; display names "Blessed Propane Tank", "C70A2 81mm High Explosive", "L15A4 81mm High Explosive" |
| `L16mortar_Smoke` | `81mm_mortar_smoke` | `client` | "L19A1 81mm Smoke"; HUD texture `VehicleWeapons/81mm_mortar_smoke` inherited from `BP_M252mortar_Smoke` |
| `2b14podnosmortar_Smoke`, `M1064A3_M121mortar_Smoke`, `M1937mortar_Smoke`, `M252mortar_Smoke`, `PP87Mortar_Smoke`, `Technical_M1937mortar_Smoke`, `Technical_M252mortar_Smoke` | `81mm_mortar_smoke` | `client` | "D-832DU 82mm Smoke", "M929 120mm White Smoke", "M819 81mm Smoke"; HUD texture `VehicleWeapons/81mm_mortar_smoke` set by the class itself |
| `Mortarround_SMOKE2`, `Mortarround_SMOKE_120mm` | `81mm_mortar_smoke` | `launcher` | every blueprint that fires the round (`BP_2b14podnosmortar_Smoke`, `BP_81mmMortar_Smoke`, `BP_L16mortar_Smoke`, `BP_M1064A3_M121mortar_Smoke`, `BP_M1937mortar_Smoke`, `BP_M252mortar_Smoke`, `BP_PP87Mortar_Smoke`, `BP_Technical_M1937mortar_Smoke`, `BP_Technical_M252mortar_Smoke`) names HUD texture `VehicleWeapons/81mm_mortar_smoke`; display names "81mm Smoke", "D-832DU 82mm Smoke", "L19A1 81mm Smoke" |
| `F1Frag_au` | `adff1frag` | `client` | "F1 Fragmentation"; HUD texture `Grenades/adff1frag` set by the class itself |
| `L85A2AG36_ACOG_UGL_Smoke_Blue`, `L85A2AG36_LDS_UGL_DarkEarth_Smoke_Blue`, `L85A2AG36_LDS_UGL_Smoke_Blue`, `L85A2AG36_UGL_DarkEarth_Smoke_Blue`, `L85A2AG36_UGL_Smoke_Blue` | `ag36_bluesmoke` | `client` | "L123A2 Smoke Marker Blue", "L123A2 Smoke (Blue)"; HUD texture `GrenadeLaunchers/ag36_bluesmoke` set by the class itself |
| `L85A2AG36_LDS_UGL_DarkEarth_HE`, `L85A2AG36_LDS_UGL_DarkEarth_Parent`, `L85A2AG36_UGL_DarkEarth_HE` | `ag36_gl` | `client` | "L123A2 High Explosive Dual Purpose", "L123A2"; HUD texture `GrenadeLaunchers/ag36_gl` inherited from `BP_L85A2AG36_UGL_DarkEarth_Parent` |
| `L85A2AG36_ACOG_UGL_HE`, `L85A2AG36_ACOG_UGL_Parent`, `L85A2AG36_LDS_UGL_HE`, `L85A2AG36_LDS_UGL_Parent`, `L85A2AG36_UGL_HE` | `ag36_gl` | `client` | "L123A2 High Explosive Dual Purpose", "L123A2", "L123A2 High Explosive"; HUD texture `GrenadeLaunchers/ag36_gl` inherited from `BP_L85A2AG36_UGL_Parent` |
| `L85A2AG36_UGL_DarkEarth_Parent`, `L85A2AG36_UGL_Parent` | `ag36_gl` | `client` | "L123A2"; HUD texture `GrenadeLaunchers/ag36_gl` set by the class itself |
| `L85A2AG36_ACOG_UGL_Smoke_Red`, `L85A2AG36_LDS_UGL_DarkEarth_Smoke_Red`, `L85A2AG36_LDS_UGL_Smoke_Red`, `L85A2AG36_UGL_DarkEarth_Smoke_Red`, `L85A2AG36_UGL_Smoke_Red` | `ag36_redsmoke` | `client` | "L123A2 Smoke Marker Red", "L123A2 Smoke (Red)"; HUD texture `GrenadeLaunchers/ag36_redsmoke` set by the class itself |
| `L85A2AG36_ACOG_UGL_Smoke`, `L85A2AG36_LDS_UGL_DarkEarth_Smoke`, `L85A2AG36_LDS_UGL_Smoke`, `L85A2AG36_UGL_DarkEarth_Smoke`, `L85A2AG36_UGL_Smoke` | `ag36_whitesmoke` | `client` | "L123A2 Smoke Marker White", "L123A2 Smoke (White)"; HUD texture `GrenadeLaunchers/ag36_whitesmoke` set by the class itself |
| `AK101_PushCO_EXPS_Foregrip` | `AK101_HNA` | `client` | "AK-101 PushCo + EXPS"; HUD texture `Rifles/T_AK101_HNA` inherited from `BP_AK101_PushCO_EXPS` |
| `AK101_PushCO_EXPS` | `AK101_HNA` | `client` | "AK-101 PushCo + EXPS"; HUD texture `Rifles/T_AK101_HNA` set by the class itself |
| `AK101_PushCO_Foregrip` | `AK101_Ironsights` | `client` | "AK-101 PushCo + Foregrip"; HUD texture `Rifles/T_AK101_Ironsights` inherited from `BP_AK101_PushCO_Parent` |
| `AK101_PushCO_Parent` | `AK101_Ironsights` | `client` | "AK101 PushCo"; HUD texture `Rifles/T_AK101_Ironsights` set by the class itself |
| `AK101_PushCO_M150` | `AK101_M150` | `client` | "AK-101 PushCo + TA31"; HUD texture `Rifles/T_AK101_M150` set by the class itself |
| `AK101_PushCO_M150_Foregrip` | `AK101_M150_Foregrip` | `client` | "AK-101 PushCo + TA31 + Foregrip"; HUD texture `Rifles/T_AK101_M150_Foregrip` set by the class itself |
| `AK101_PushCO_T800_Foregrip` | `AK101_T800_Foregrip` | `client` | "AK-101 PushCo + T800 + Foregrip"; HUD texture `Rifles/T_AK101_T800_Foregrip` set by the class itself |
| `AK12_1mags`, `AK12_2mags`, `AK12_4mags` | `ak12` | `client` | "AK-12"; HUD texture `Rifles/T_ak12` inherited from `BP_AK12` |
| `AK12_1P78Picatinny` | `ak12_1p78` | `client` | "AK-12 + 1P78"; HUD texture `Rifles/T_ak12_1p78` set by the class itself |
| `AK12_Foregrip_1P78Picatinny` | `ak12_foregrip_1p78` | `client` | "AK-12 + 1P78 + Foregrip"; HUD texture `Rifles/T_ak12_foregrip_1p78` set by the class itself |
| `AK12GP25_Rifle` | `ak12gp25` | `client` | "AK-12 GP-25"; HUD texture `Rifles/T_ak12gp25` set by the class itself |
| `AK12GP25_Rifle_1P78Picatinny` | `ak12gp25_1p78` | `client` | "AK-12 GP-25 + 1P78"; HUD texture `Rifles/T_ak12gp25_1p78` set by the class itself |
| `AK12GP25_Rifle_Reddot` | `ak12gp25_reddot` | `client` | "AK-12 GP-25 + 1P87"; HUD texture `Rifles/T_ak12gp25_reddot` set by the class itself |
| `MPT76_AK40GL_A940_UGL_Smoke_Blue`, `MPT76_AK40GL_UGL_Smoke_Blue` | `ak40gl_bluesmoke` | `client` | "AK-40GL Smoke (Blue)"; HUD texture `Art/Items/MPT-76_AK40GL/UI/T_ak40gl_bluesmoke` set by the class itself |
| `MPT76_AK40GL_A940_UGL_HE`, `MPT76_AK40GL_A940_UGL_Parent`, `MPT76_AK40GL_UGL_HE` | `ak40gl_he` | `client` | "AK-40GL Fragmentation", "AK-40GL"; HUD texture `Art/Items/MPT-76_AK40GL/UI/T_ak40gl_he` inherited from `BP_MPT76_AK40GL_UGL_Parent` |
| `MPT76_AK40GL_UGL_Parent` | `ak40gl_he` | `client` | "AK-40GL"; HUD texture `Art/Items/MPT-76_AK40GL/UI/T_ak40gl_he` set by the class itself |
| `MPT76_AK40GL_A940_UGL_Smoke_Red`, `MPT76_AK40GL_UGL_Smoke_Red` | `ak40gl_redsmoke` | `client` | "AK-40GL Smoke (Red)"; HUD texture `Art/Items/MPT-76_AK40GL/UI/T_ak40gl_redsmoke` set by the class itself |
| `MPT76_AK40GL_A940_UGL_Smoke`, `MPT76_AK40GL_UGL_Smoke` | `ak40gl_whitesmoke` | `client` | "AK-40GL Smoke (White)"; HUD texture `Art/Items/MPT-76_AK40GL/UI/T_ak40gl_whitesmoke` set by the class itself |
| `AK74_1mag`, `AK74_Pro`, `AK74_Pro_1mag`, `AK74_Tracer`, `AKS74_Rus` | `ak74` | `client` | "AK-74", "AK-74 + Irons + Tracer", "AKS-74"; HUD texture `Rifles/ak74` inherited from `BP_AK74` |
| `AK74_EXPS_Pro` | `ak74_exps` | `client` | "AK-74 + EXPS"; HUD texture `Rifles/ak74_exps` set by the class itself |
| `AK74_M68_Pro` | `ak74_m68` | `client` | "AK-74 + M68 CCO"; HUD texture `Rifles/ak74_m68` set by the class itself |
| `AK74_OKP7_Pro` | `ak74_okp7` | `client` | "AK-74 + OKP-7"; HUD texture `Rifles/ak74_okp7` inherited from `BP_AK74_OKP7` |
| `AK74_Yoloson_Pro` | `ak74_Yoloson` | `client` | "AK-74 + Yoloson"; HUD texture `Rifles/ak74_Yoloson` set by the class itself |
| `AK74GP25_Pro_Rifle`, `AK74GP25_Rifle_Founders`, `AK74MGP25_Rifle`, `AK74MGP25_Rifle_Desert` | `ak74gp25` | `client` | "AK-74 GP-25", "AK-74M GP-25"; HUD texture `Rifles/ak74gp25` inherited from `BP_AK74GP25_Rifle` |
| `AK74GP25_Rifle` | `ak74gp25` | `client` | "AK-74 GP-25"; HUD texture `Rifles/ak74gp25` set by the class itself |
| `AK74GP25_Rifle_1P63` | `ak74gp25_1p63` | `client` | "AK-74 GP-25 + 1P63"; HUD texture `Rifles/T_ak74gp25_1p63` set by the class itself |
| `AK74GP25_Rifle_EXPS_Pro` | `ak74gp25_exps` | `client` | "AK-74 GP-25 + EXPS"; HUD texture `Rifles/ak74gp25_exps` set by the class itself |
| `AK74M_1mag`, `AK74M_4Mags`, `AK74M_Tracer` | `ak74m` | `client` | "AK-74M", "AK-74M + Irons + Tracer"; HUD texture `Rifles/ak74m` inherited from `BP_AK74M` |
| `AK74M_1P63_Tracer` | `ak74m_1p63` | `client` | "AK-74M + 1P63 + Tracer"; HUD texture `Rifles/ak74m_1p63` inherited from `BP_AK74M_1P63` |
| `AK74M_1P78_4Mags`, `AK74M_1P78_Tracer` | `ak74m_1p78` | `client` | "AK-74M + 1P78", "AK-74M + 1P78 + Tracer"; HUD texture `Rifles/ak74m_1p78` inherited from `BP_AK74M_1P78` |
| `AK74MGP25_Rifle_1P63_Desert` | `ak74mgp25_1p63` | `client` | "AK-74M GP-25 + 1P63"; HUD texture `Rifles/ak74mgp25_1p63` inherited from `BP_AK74MGP25_Rifle_1P63` |
| `AK74MGP25_Rifle_1P63` | `ak74mgp25_1p63` | `client` | "AK-74M GP-25 + 1P63"; HUD texture `Rifles/ak74mgp25_1p63` set by the class itself |
| `AK74MGP25_Rifle_1P78_Desert` | `ak74mgp25_1p78` | `client` | "AK-74M GP-25 + 1P78"; HUD texture `Rifles/ak74mgp25_1p78` inherited from `BP_AK74MGP25_Rifle_1P78` |
| `AK74GP25_Rifle_1P78`, `AK74MGP25_Rifle_1P78` | `ak74mgp25_1p78` | `client` | "AK-74 GP-25 + 1P78", "AK-74M GP-25 + 1P78"; HUD texture `Rifles/ak74mgp25_1p78` set by the class itself |
| `AKM_1mag`, `AKM_IMF` | `akm` | `client` | "AKM"; HUD texture `Rifles/akm` inherited from `BP_AKM` |
| `KLS` | `akm` | `client` | "KLS"; HUD texture `Rifles/akm` set by the class itself |
| `AKMGP25_Rifle` | `akmgp25` | `client` | "AKM GP-25"; HUD texture `Rifles/akmgp25` set by the class itself |
| `AKMS_2mags`, `AKMS_Recruit`, `KLF` | `akms` | `client` | "AKMS", "KLF"; HUD texture `Rifles/akms` inherited from `BP_AKMS` |
| `AKS74_4mags`, `AKS74_Pro`, `AKS74_Pro_4Mags` | `aks74` | `client` | "AKS-74"; HUD texture `Rifles/aks74` inherited from `BP_AKS74` |
| `AKS74_PGO7` | `aks74_1p29` | `client` | "AKS-74 + PGO7"; HUD texture `Rifles/aks74_1p29` set by the class itself |
| `AKS74_1P63_Pro` | `aks74_1p63` | `client` | "AKS-74 + 1P63"; HUD texture `Rifles/aks74_1p63` inherited from `BP_AKS74_1P63` |
| `AKS74_PSO-1_Pro` | `aks74_PSO1` | `client` | "AKS-74 + PSO-1"; HUD texture `Rifles/aks74_PSO1` set by the class itself |
| `AKS74_1P78` | `aks74m_1p78` | `client` | "AKS-74 + 1P78"; HUD texture `Rifles/aks74m_1p78` set by the class itself |
| `AKS74U_2mags`, `AKS74U_4mags`, `AKS74U_RUS_4mags` | `aks74u` | `client` | "AKS-74U"; HUD texture `Rifles/aks74u` inherited from `BP_AKS74U` |
| `AKS74U_Pro_45Rnd` | `aks74u_45rnd` | `client` | "AKS-74U + Extended Mag"; HUD texture `Rifles/aks74u_45rnd` inherited from `BP_AKS74U_45Rnd` |
| `Infantry_Ammobag_ADF`, `Infantry_Ammobag_BAF`, `Infantry_Ammobag_CAF`, `Infantry_Ammobag_GFI`, `Infantry_Ammobag_IMF`, `Infantry_Ammobag_MEI`, `Infantry_Ammobag_PLA`, `Infantry_Ammobag_RGF`, `Infantry_Ammobag_TLF`, `Infantry_Ammobag_USA`, `Infantry_Ammobag_USMC_Woodland`, `Infantry_Ammobag_WPMC` | `ammobag` | `client` | "Ammo Bag"; HUD texture `Equipment/ammobag` inherited from `BP_GenericEquippableAmmobag`, which also gives the class its display name |
| `InfantryAmmobag_INS` | `ammobag` | `client` | placed by `BP_Infantry_Ammobag_MEI`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/ammobag` of that item |
| `Projectile_Subsonic` | `asval` | `launcher` | every blueprint that fires the round (`BP_ASVAL`) names HUD texture `Rifles/T_asval`; display names "AS-VAL" |
| `ILAWAT4` | `at4` | `client` | "L2A1 ILAW"; HUD texture `RocketLaunchers/at4` inherited from `BP_M136AT4` |
| `M136AT4` | `at4` | `client` | "M136 AT4"; HUD texture `RocketLaunchers/at4` set by the class itself |
| `AT4_HighPenetration_Rocket_Proj2`, `AT4_Rocket_Proj2` | `at4` | `launcher` | every blueprint that fires the round (`BP_ILAWAT4`, `BP_M136AT4`) names HUD texture `RocketLaunchers/at4`; display names "L2A1 ILAW", "M136 AT4" |
| `Deployable_SensitiveExplosives_Bangerite` | `Bangerite` | `client` | placed by `BP_GenericEquippableItem_Deployable_Bangerite`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/Bangerite` of that item |
| `GenericEquippableItem_Deployable_Bangerite` | `Bangerite` | `client` | "Bangerite IED"; HUD texture `Equipment/Bangerite` set by the class itself |
| `BFV_vehicleTOW_Woodland` | `bgm71_tow` | `client` | "BGM-71 TOW High Explosive Anti-Tank"; HUD texture `VehicleWeapons/bgm71_tow` inherited from `BP_BFV_vehicleTOW` |
| `BTR4_StugnaP` | `bgm71_tow` | `client` | "RK-2M-K Skif High Explosive Anti-Tank"; HUD texture `VehicleWeapons/bgm71_tow` inherited from `BP_BMP1TS_StugnaP` |
| `BMP2_AFU_Konkurs`, `BMP2_GFI_Konkurs`, `BMP2_Konkurs_Desert` | `bgm71_tow` | `client` | "9M113 Konkurs Guided Missile"; HUD texture `VehicleWeapons/bgm71_tow` inherited from `BP_BMP2_Konkurs` |
| `BMP2M_Kornet_Desert` | `bgm71_tow` | `client` | "9M133 Kornet High Explosive Anti-Tank"; HUD texture `VehicleWeapons/bgm71_tow` inherited from `BP_BMP2M_Kornet` |
| `BGM71TOW_MATV`, `EmplacedBGM71TOW` | `bgm71_tow` | `client` | "BGM-71 TOW High Explosive Anti-Tank"; HUD texture `VehicleWeapons/bgm71_tow` inherited from `BP_GenericDeployableGuidedMissileWeapon`, which also gives the class its display name |
| `ZBD05_HJ73C_ATGM`, `ZBD05_HJ73C_ATGM_Woodland`, `ZBL08_HJ73C_ATGM_Desert` | `bgm71_tow` | `client` | "HJ-73C Red Arrow Guided Missile"; HUD texture `VehicleWeapons/bgm71_tow` inherited from `BP_ZBL08_HJ73C_ATGM` |
| `BFV_vehicleTOW`, `BMP1_AT3`, `BMP1TS_StugnaP`, `BMP2_Konkurs`, `BMP2M_Kornet`, `RemoteDeployableGuidedMissileWeapon`, `ZBL08_HJ73C_ATGM` | `bgm71_tow` | `client` | "BGM-71 TOW High Explosive Anti-Tank", "9M14P Malyutka-P High Explosive Anti-Tank", "RK-2M-K Skif High Explosive Anti-Tank"; HUD texture `VehicleWeapons/bgm71_tow` set by the class itself |
| `AT3_Proj2`, `HJ73_Proj2`, `TOW_Proj` | `bgm71_tow` | `launcher` | every blueprint that fires the round (`BP_BFV_vehicleTOW`, `BP_BFV_vehicleTOW_Woodland`, `BP_BMP1_AT3`, `BP_GenericDeployableGuidedMissileWeapon`, `BP_RemoteDeployableGuidedMissileWeapon`, `BP_ZBD05_HJ73C_ATGM`, `BP_ZBD05_HJ73C_ATGM_Woodland`, `BP_ZBL08_HJ73C_ATGM`, `BP_ZBL08_HJ73C_ATGM_Desert`) names HUD texture `VehicleWeapons/bgm71_tow`; display names "9M14P Malyutka-P High Explosive Anti-Tank", "BGM-71 TOW High Explosive Anti-Tank", "HJ-73C Red Arrow Guided Missile" |
| `Surrender` | `Blank` | `client` | "Unarmed"; HUD texture `Blank` set by the class itself |
| `BrowningHP_ADF` | `Browning_HiPower` | `client` | "Self-Loading Pistol Mk3"; HUD texture `Pistols/Browning_HiPower` set by the class itself |
| `BrowningHP` | `browningHP_CAF` | `client` | "Hi-Power"; HUD texture `Pistols/browningHP_CAF` set by the class itself |
| `Browning_P35_5Mags` | `browninghp_tex` | `client` | "Hi-Power"; HUD texture `Pistols/browninghp` inherited from `BP_Browning_P35` |
| `Browning_P35` | `browninghp_tex` | `client` | "Hi-Power"; HUD texture `Pistols/browninghp` set by the class itself |
| `C7A2_ET552` | `c7a2_eotech` | `client` | "C7A2 + ET552"; HUD texture `Rifles/c7a2_eotech` set by the class itself |
| `C7A2_ET552_Foregrip` | `c7a2_eotech_foregrip` | `client` | "C7A2 + ET552 + Foregrip"; HUD texture `Rifles/c7a2_eotech_foregrip` set by the class itself |
| `C7A2_ET552_M203A1` | `C7A2_eotech_m203a1` | `client` | "C7A2 M203A1 + ET"; HUD texture `Rifles/C7A2_eotech_m203a1` set by the class itself |
| `C7A2_1mag` | `c7a2_irons` | `client` | "C7A2"; HUD texture `Rifles/c7a2_irons` inherited from `BP_C7A2_Ironsights` |
| `C7A2_Ironsights` | `c7a2_irons` | `client` | "C7A2"; HUD texture `Rifles/c7a2_irons` set by the class itself |
| `C7A2_Ironsights_Foregrip` | `c7a2_irons_foregrip` | `client` | "C7A2 + Foregrip"; HUD texture `Rifles/c7a2_irons_foregrip` set by the class itself |
| `C7A2_C79A2` | `c7a2_standard` | `client` | "C7A2 + C79A2"; HUD texture `Rifles/c7a2_standard` set by the class itself |
| `C8A3_ET552_Foregrip` | `C8A3_Eotech_Foregrip` | `client` | "C8A3 + ET552 + Foregrip"; HUD texture `Rifles/C8A3_Eotech_Foregrip` set by the class itself |
| `C8A3_Ironsights_4mags` | `C8A3_Ironsight` | `client` | "C8A3"; HUD texture `Rifles/C8A3_Ironsight` set by the class itself |
| `C8A3_Ironsights_Foregrip` | `C8A3_Ironsight_Foregrip` | `client` | "C8A3 + Foregrip"; HUD texture `Rifles/C8A3_Ironsight_Foregrip` set by the class itself |
| `C8A3_ET552` | `C8A3EoTech` | `client` | "C8A3 + ET552"; HUD texture `Rifles/C8A3EoTech` set by the class itself |
| `C8A3_ET552_M203` | `C8A3M203EoTech` | `client` | "C8A3 M203A1 + ET552"; HUD texture `Rifles/C8A3M203EoTech` set by the class itself |
| `C90CR_2mags` | `C90CR` | `client` | "C90-CR"; HUD texture `Art/Items/C90/Meshes/Textures/C90CR` inherited from `BP_C90CR` |
| `C90_Rocket_Proj` | `C90CR` | `launcher` | every blueprint that fires the round (`BP_C90CR`) names HUD texture `Art/Items/C90/Meshes/Textures/C90CR`; display names "C90-CR" |
| `C9A2_Foregrip` | `c9a2_foregrip_irons` | `client` | "C9A2 CQB + Foregrip"; HUD texture `MachineGuns/T_c9a2_foregrip_irons` set by the class itself |
| `C9A2` | `C9A2_Irons` | `client` | "C9A2"; HUD texture `MachineGuns/C9A2_Irons` set by the class itself |
| `C9A2_C79A2` | `c9a2_tex` | `client` | "C9A2 + C79A2"; HUD texture `MachineGuns/C9A2` set by the class itself |
| `Infantry_Camonet_Desert` | `camonet` | `client` | "Infantry Camo Net"; HUD texture `Equipment/camonet` inherited from `BP_Infantry_Camonet_Forest` |
| `Infantry_Camonet_Forest` | `camonet` | `client` | "Infantry Camo Net"; HUD texture `Equipment/camonet` set by the class itself |
| `CarlGustavM2_2x_FFV551_No78Mk1`, `CarlGustavM2_FFV441D_No78Mk1`, `CarlGustavM2_FFV441D_No78Mk1_2`, `CarlGustavM2_FFV551_No78Mk1`, `CarlGustavM2_FFV751_No78Mk1`, `CarlGustavM2_FFV751_No78Mk1_2mags` | `carlgustavm2_no78mk1` | `client` | "M2 Carl Gustav (FFV551 HEAT)", "M2 Carl Gustav (FFV441D HE)", "M2 Carl Gustav (FFV751 Tandem)"; HUD texture `RocketLaunchers/carlgustavm2+no78mk1` inherited from `BP_CarlGustavM2_Parent` |
| `CarlGustavM2_Parent` | `carlgustavm2_no78mk1` | `client` | "Carl Gustav M2 High Explosive Anti Tank"; HUD texture `RocketLaunchers/carlgustavm2+no78mk1` set by the class itself |
| `FFV441D_Rocket_Proj`, `FFV551_Rocket_Proj2`, `FFV751_Tandem_Heat_Proj2` | `carlgustavm2_no78mk1` | `launcher` | every blueprint that fires the round (`BP_CarlGustavM2_FFV441D_No78Mk1`, `BP_CarlGustavM2_FFV551_No78Mk1`, `BP_CarlGustavM2_FFV751_No78Mk1`, `BP_CarlGustavM2_Parent`) names HUD texture `RocketLaunchers/carlgustavm2+no78mk1`; display names "Carl Gustav M2 High Explosive Anti Tank", "M2 Carl Gustav (FFV441D HE)", "M2 Carl Gustav (FFV551 HEAT)" |
| `2A20_coax`, `2A45_coax`, `2A46_coax`, `2A46_T72A_coax`, `2A46_T72S_coax`, `2A46M_coax`, `BMD1M_Bow_PKT`, `BMD1M_PKT`, `BMD4M_2A70_coax`, `BMP1_PKT`, `BMP3M_2A70_coax`, `BMP3M_BowGun_PKT`, `BRDM2_AFU_PKT`, `BRDM2_GFI_PKT`, `BRDM2_INS_PKT`, `BRDM2_MIL_PKT`, `BRDM2_PKT_Insurgents`, `BRDM2_RUS_Desert_PKT`, `BRDM2_RUS_PKT`, `BTR80_GFI_PKT`, `BTR80_Militia_PKT`, `BTR80_RUS_PKT_Desert`, `BTRMDM_Bow_PKT`, `KBA3_coax`, `Technical_BMP1_PKT`, `ZBD04A_2A70_coax`, `ZPT-98_coax`, `ZTD05_coax` | `coaxialmachinegun` | `client` | "PKT Coaxial Machine Gun", "PKT Machine Gun", "PKTM Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun` inherited from `BP_BTR80_RUS_PKT` |
| `BMP1TS_KT762`, `BMP2_AFU_PKT`, `BMP2_GFI_PKT`, `BMP2_PKT`, `BMP2_PKT_Desert`, `BMP2M_PKT`, `BMP2M_PKT_Desert`, `BTR4_KT762`, `BTR82A_PKT_desert` | `coaxialmachinegun` | `client` | "KT-7.62 Coaxial Machine Gun", "PKT Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun` inherited from `BP_BTR82A_PKT` |
| `ZBD05_QTJ02`, `ZBD05_QTJ02_Woodland`, `ZBL08_QTJ02_Desert` | `coaxialmachinegun` | `client` | "QTJ-02 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun` inherited from `BP_ZBL08_QTJ02` |
| `ZSL92_Type86_Desert`, `ZSL92_Type86_Naval` | `coaxialmachinegun` | `client` | "Type 86 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun` inherited from `BP_ZSL92_Type86` |
| `BTR80_INS_PKT`, `BTR80_RUS_PKT`, `BTR82A_PKT`, `MTLB30mm_PKT`, `MTLB_PKT`, `PK_RWS_Gun`, `Sprut_RWS_PKT`, `ZBL08_QTJ02`, `ZSL92_Type86` | `coaxialmachinegun` | `client` | "PKT Coaxial Machine Gun", "PKT 7.62 RWS Machine Gun", "PKT Remote Weapon Station"; HUD texture `VehicleWeapons/coaxialmachinegun` set by the class itself |
| `ACV_762_Desert`, `IFV25_762`, `IFV25_762_Desert` | `coaxialmachinegun_m240c` | `client` | "M240C Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` inherited from `BP_ACV_762` |
| `BFV_762_Woodland`, `Coyote_762_Desert`, `Coyote_762_Woodland`, `LAV_762`, `LAV_762_Desert` | `coaxialmachinegun_m240c` | `client` | "M240C Coaxial Machine Gun", "C6 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` inherited from `BP_BFV_762` |
| `L55_coax`, `M256A1_coax_ADF` | `coaxialmachinegun_m240c` | `client` | "M240 Coaxial Machine Gun", "Mag58 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` inherited from `BP_M256A1_coax` |
| `Scimitar_762_Woodland` | `coaxialmachinegun_m240c` | `client` | "L94A1 EX-34 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` inherited from `BP_Scimitar_762` |
| `TLAV_M240_Desert` | `coaxialmachinegun_m240c` | `client` | "C6 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` inherited from `BP_TLAV_M240` |
| `Warrior_762_Tan`, `Warrior_CTAS_762`, `Warrior_CTAS_762_Woodland` | `coaxialmachinegun_m240c` | `client` | "L94A1 EX-34 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` inherited from `BP_Warrior_762` |
| `ACV_762`, `BFV_762`, `L94A1_coax`, `M256A1_coax`, `M68A2_coax`, `MG253_coax`, `MG253_coax_WPMC`, `Scimitar_762`, `TLAV_M240`, `Warrior_762` | `coaxialmachinegun_m240c` | `client` | "M240C Coaxial Machine Gun", "L94A1 Coaxial Machine Gun", "M240 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` set by the class itself |
| `Deployable_CompB_Explosive` | `COMPB` | `client` | placed by `BP_CompB_Explosive`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/COMPB` of that item |
| `CompB_Explosive` | `COMPB` | `client` | "CompB Explosive"; HUD texture `Equipment/COMPB` set by the class itself |
| `DShK_Technical_Shield`, `M1151_Technical_DShK_Shield` | `dshk` | `client` | "Dshk"; HUD texture `VehicleWeapons/dshk` inherited from `BP_DShK_Technical` |
| `EmplacedDshk_Shield` | `dshk` | `client` | "DShK"; HUD texture `VehicleWeapons/dshk` inherited from `BP_EmplacedDshk` |
| `DShK_Technical`, `EmplacedDshk`, `Kord_Safir_Weapon` | `dshk` | `client` | "Dshk", "DShK", "NSV"; HUD texture `VehicleWeapons/dshk` set by the class itself |
| `DZJ-08_Heat_Proj` | `dzj08` | `launcher` | every blueprint that fires the round (`BP_DZJ-08`) names HUD texture `Art/Items/DZJ-08/dzj08`; display names "DZJ-08" |
| `EF88_Parent`, `EF88_Specter_Foregrip` | `EF88` | `client` | "EF88 + Specter"; HUD texture `Rifles/EF88` inherited from `BP_F88_Parent` |
| `F88_Parent` | `EF88` | `client` | "EF88 + Specter"; HUD texture `Rifles/EF88` set by the class itself |
| `EF88_ET552_Foregrip` | `EF88_Eotech` | `client` | "EF88 + ET552"; HUD texture `Rifles/T_EF88_Eotech` set by the class itself |
| `EF88_ET552_Grippod` | `EF88_Eotech_Grippod` | `client` | "EF88 + ET552 + Grippod"; HUD texture `Rifles/T_EF88_Eotech_Grippod` set by the class itself |
| `EF88_Specter_Grippod` | `EF88_Grippod` | `client` | "EF88 + Specter + Grippod"; HUD texture `Rifles/EF88_Grippod` set by the class itself |
| `EF88_Ironsight_Foregrip_1mag` | `EF88_IronSight` | `client` | "EF88"; HUD texture `Rifles/T_EF88_IronSight` inherited from `BP_EF88_Ironsight_Foregrip` |
| `EF88_Ironsight_Foregrip` | `EF88_IronSight` | `client` | "EF88"; HUD texture `Rifles/T_EF88_IronSight` set by the class itself |
| `EF88_Specter_SL40` | `EF88_SL40` | `client` | "EF88 SL40 + Specter"; HUD texture `Rifles/EF88_SL40` set by the class itself |
| `EF88C_ET552_Foregrip_4Mags` | `EF88C_Eotech` | `client` | "EF88C + ET552"; HUD texture `Rifles/T_EF88C_Eotech` inherited from `BP_EF88C_ET552_Foregrip` |
| `EF88C_ET552_Foregrip` | `EF88C_Eotech` | `client` | "EF88C + ET552"; HUD texture `Rifles/T_EF88C_Eotech` set by the class itself |
| `EF88C_Parent` | `EF88C_IronSight` | `client` | "EF88C"; HUD texture `Rifles/T_EF88C_IronSight` set by the class itself |
| `EF88C_Specter_Foregrip` | `EF88C_Specter` | `client` | "EF88C + Specter"; HUD texture `Rifles/T_EF88C_Specter` set by the class itself |
| `EntrenchingTool_Engineer` | `entrenchingtool` | `client` | "Engineer Entrenching Tool"; HUD texture `Equipment/entrenchingtool` inherited from `BP_GenericShovel`; accepted because the texture name is part of the class name |
| `F1Frag` | `f1` | `client` | "F1 Fragmentation"; HUD texture `Grenades/f1` set by the class itself |
| `AUG` | `F88` | `client` | "AUG"; HUD texture `Rifles/F88` set by the class itself |
| `F89_ET552` | `f89_eotech` | `client` | "F89 + ET552"; HUD texture `MachineGuns/T_f89_eotech` set by the class itself |
| `ADF_FieldDressing`, `ADF_FieldDressing_Medic` | `fielddressing` | `client` | "Field Dressing"; HUD texture `Equipment/fielddressing` inherited from `BP_Generic_FieldDressing`, which also gives the class its display name |
| `FNFAL_GL_HEAT_Rifle`, `FNFAL_GL_Rifle` | `fnfal` | `client` | "FN FAL"; HUD texture `Rifles/fnfal` inherited from `BP_FNFAL` |
| `Projectile_RifleGrenade_FNFAL_Frag` | `FNFAL_GL_Frag` | `launcher` | every blueprint that fires the round (`BP_FNFAL_GL_Frag`) names HUD texture `Rifles/FNFAL_GL_Frag`; display names "Rifle Grenade (Fragmentation)" |
| `Projectile_RifleGrenade_FNFAL_HEAT` | `FNFAL_GL_HEAT` | `launcher` | every blueprint that fires the round (`BP_FNFAL_GL_HEAT`) names HUD texture `Rifles/FNFAL_GL_HEAT`; display names "Rifle Grenade (HEAT)" |
| `G17_ExtendedMag_33rd_4Mags` | `G17_ExtendedMag` | `client` | "G17 + Extended Mag"; HUD texture `Pistols/T_G17_ExtendedMag` inherited from `BP_G17_ExtendedMag_33rd` |
| `G17_ExtendedMag_33rd`, `G18_ExtendedMag_33rd` | `G17_ExtendedMag` | `client` | "G17 + Extended Mag", "G18 + Extended Mag"; HUD texture `Pistols/T_G17_ExtendedMag` set by the class itself |
| `G3A3_1mag` | `g3a3` | `client` | "G3A3"; HUD texture `Rifles/g3a3` inherited from `BP_G3` |
| `G3` | `g3a3` | `client` | "Generic Rifle"; HUD texture `Rifles/g3a3` set by the class itself |
| `G3A3_Drum_Optic` | `g3a3_drum_zf1` | `client` | "G3A4 + ZF1 + Drum Mag"; HUD texture `Rifles/g3a3_drum_zf1` set by the class itself |
| `G3A3HK79_Rifle` | `g3a3hk79` | `client` | "G3A3 HK79"; HUD texture `Rifles/g3a3hk79` set by the class itself |
| `G3A3HK79_Optic_Rifle` | `g3a3hk79_zf1` | `client` | "G3A3 HK79 + ZF1"; HUD texture `Rifles/g3a3hk79_zf1` set by the class itself |
| `G3A7_Foregrip` | `g3a4_foregrip` | `client` | "G3A7 + Foregrip"; HUD texture `Rifles/g3a4_foregrip` inherited from `BP_G3A4_Foregrip` |
| `G3A4_Optic_Foregrip` | `g3a4_foregrip_zf1` | `client` | "G3A4 + ZF1 + Foregrip"; HUD texture `Rifles/g3a4_foregrip_zf1` set by the class itself |
| `G3A7_ZPoint_Foregrip` | `g3a4_foregrip_zpoint` | `client` | "G3A7 + Z-Point + Foregrip"; HUD texture `Rifles/g3a4_foregrip_zpoint` inherited from `BP_G3A4_ZPoint_Foregrip` |
| `G3A4_ZPoint_Foregrip` | `g3a4_foregrip_zpoint` | `client` | "G3A4 + Z-Point + Foregrip"; HUD texture `Rifles/g3a4_foregrip_zpoint` set by the class itself |
| `G3A4_Optic` | `g3a4_zf1` | `client` | "G3A4 + ZF1"; HUD texture `Rifles/g3a4_zf1` set by the class itself |
| `G3KA4_ZPoint_Foregrip` | `g3ka4_foregrip_zpoint` | `client` | "G3KA4 + Z-Point + Foregrip"; HUD texture `Rifles/g3ka4_foregrip_zpoint` set by the class itself |
| `G3SG1_Optic` | `g3sg1` | `client` | "G3SG/1"; HUD texture `Rifles/g3sg1` set by the class itself |
| `BMP1TS_KBA117`, `BMP2M_AGS30_Desert`, `BTR4_KBA117` | `gdp30_frag` | `client` | "GPD-30 Fragmentation"; HUD texture `VehicleWeapons/gdp30_frag` inherited from `BP_BMP2M_AGS30` |
| `BMP2M_AGS30` | `gdp30_frag` | `client` | "GPD-30 Fragmentation"; HUD texture `VehicleWeapons/gdp30_frag` set by the class itself |
| `AGS30_40MM_VOG_Proj` | `gdp30_frag` | `launcher` | every blueprint that fires the round (`BP_BMP2M_AGS30`, `BP_BMP2M_AGS30_Desert`) names HUD texture `VehicleWeapons/gdp30_frag`; display names "GPD-30 Fragmentation" |
| `G17`, `G17_5Mags` | `glock17` | `client` | "G17"; HUD texture `Pistols/glock17` inherited from `BP_GenericPistol`; the icon was already accepted on the 2026-10-17 evidence and the client agrees |
| `AK12GP25_UGL_1P78Picatinny_HE`, `AK12GP25_UGL_1P78Picatinny_HE_2rnds`, `AK12GP25_UGL_1P78Picatinny_Parent`, `AK12GP25_UGL_HE`, `AK12GP25_UGL_HE_2rnds`, `AK12GP25_UGL_Reddot_HE`, `AK12GP25_UGL_Reddot_HE_2rnds`, `AK12GP25_UGL_Reddot_Parent` | `gp25` | `client` | "GP-25 High Explosive", "AK-12 GP-25 UGL", "GP-25 Fragmentation"; HUD texture `GrenadeLaunchers/gp25` inherited from `BP_AK12GP25_UGL_Parent` |
| `AK74GP25_1P63_UGL_HE_10Rnds`, `AK74GP25_1P63_UGL_HE_2Rnds`, `AK74GP25_1P78_UGL_HE_2Rounds`, `AK74GP25_EXPS_UGL_HE_10Rnds`, `AK74GP25_EXPS_UGL_HE_2Rnds`, `AK74GP25_UGL_HE`, `AK74GP25_UGL_HE_2Rnds`, `AK74GP25_UGL_HE_Founders`, `AK74MGP25_1P63_UGL_Desert_HE`, `AK74MGP25_1P63_UGL_Desert_Parent`, `AK74MGP25_1P63_UGL_HE`, `AK74MGP25_1P63_UGL_Parent`, `AK74MGP25_1P78_UGL_Desert_HE`, `AK74MGP25_1P78_UGL_Desert_Parent`, `AK74MGP25_1P78_UGL_HE`, `AK74MGP25_1P78_UGL_Parent`, `AK74MGP25_UGL_Desert_HE`, `AK74MGP25_UGL_Desert_Parent`, `AK74MGP25_UGL_HE`, `AK74MGP25_UGL_Parent`, `AKMGP25_UGL_HE`, `AKMGP25_UGL_Parent` | `gp25` | `client` | "GP-25 Fragmentation", "GP-25 High Explosive"; HUD texture `GrenadeLaunchers/gp25` inherited from `BP_AK74GP25_UGL_Parent` |
| `AK12GP25_UGL_Parent`, `AK74GP25_UGL_Parent` | `gp25` | `client` | "AK-12 GP-25 UGL"; HUD texture `GrenadeLaunchers/gp25` set by the class itself |
| `AK74GP25_UGL_Smoke_Blue_Founders` | `gp25_bluesmoke` | `client` | "GP-25 Smoke (Blue)"; HUD texture `GrenadeLaunchers/gp25_bluesmoke` inherited from `BP_AK74GP25_UGL_Smoke_Blue` |
| `AK74GP25_1P63_UGL_Smoke_Blue`, `AK74GP25_1P78_UGL_Smoke_Blue`, `AK74GP25_EXPS_UGL_Smoke_Blue`, `AK74GP25_UGL_Smoke_Blue`, `AK74MGP25_1P63_UGL_Desert_Smoke_Blue`, `AK74MGP25_1P63_UGL_Smoke_Blue`, `AK74MGP25_1P78_UGL_Desert_Smoke_Blue`, `AK74MGP25_1P78_UGL_Smoke_Blue`, `AK74MGP25_UGL_Desert_Smoke_Blue`, `AK74MGP25_UGL_Smoke_Blue`, `AKMGP25_UGL_Smoke_Blue` | `gp25_bluesmoke` | `client` | "GP-25 Smoke (Blue)", "GP-25 Smoke Marker Blue"; HUD texture `GrenadeLaunchers/gp25_bluesmoke` set by the class itself |
| `AK74GP25_UGL_Smoke_Red_Founders` | `gp25_redsmoke` | `client` | "GP-25 Smoke (Red)"; HUD texture `GrenadeLaunchers/gp25_redsmoke` inherited from `BP_AK74GP25_UGL_Smoke_Red` |
| `AK74GP25_1P63_UGL_Smoke_Red`, `AK74GP25_1P78_UGL_Smoke_Red`, `AK74GP25_EXPS_UGL_Smoke_Red`, `AK74GP25_UGL_Smoke_Red`, `AK74MGP25_1P63_UGL_Desert_Smoke_Red`, `AK74MGP25_1P63_UGL_Smoke_Red`, `AK74MGP25_1P78_UGL_Desert_Smoke_Red`, `AK74MGP25_1P78_UGL_Smoke_Red`, `AK74MGP25_UGL_Desert_Smoke_Red`, `AK74MGP25_UGL_Smoke_Red`, `AKMGP25_UGL_Smoke_Red` | `gp25_redsmoke` | `client` | "GP-25 Smoke (Red)", "GP-25 Smoke Marker Red"; HUD texture `GrenadeLaunchers/gp25_redsmoke` set by the class itself |
| `AK74GP25_UGL_Smoke_Founders` | `gp25_whitesmoke` | `client` | "GP-25 Smoke (White)"; HUD texture `GrenadeLaunchers/gp25_whitesmoke` inherited from `BP_AK74GP25_UGL_Smoke` |
| `AK12GP25_UGL_1P78Picatinny_Smoke`, `AK12GP25_UGL_Reddot_Smoke`, `AK12GP25_UGL_Smoke`, `AK74GP25_1P63_UGL_Smoke`, `AK74GP25_1P78_UGL_Smoke`, `AK74GP25_EXPS_UGL_Smoke`, `AK74GP25_UGL_Smoke`, `AK74MGP25_1P63_UGL_Desert_Smoke`, `AK74MGP25_1P63_UGL_Smoke`, `AK74MGP25_1P78_UGL_Desert_Smoke`, `AK74MGP25_1P78_UGL_Smoke`, `AK74MGP25_UGL_Desert_Smoke`, `AK74MGP25_UGL_Smoke`, `AKMGP25_UGL_Smoke` | `gp25_whitesmoke` | `client` | "GP-25 Smoke (White)", "GP-25 Smoke Marker White"; HUD texture `GrenadeLaunchers/gp25_whitesmoke` set by the class itself |
| `Deployable_DroneItem_Recoverable`, `Deployable_DroneItem_WPMC` | `handhelddrone` | `client` | "Recon Drone", "Drone"; HUD texture `Equipment/handhelddrone` inherited from `BP_Deployable_DroneItem` |
| `Deployable_DroneSpawner`, `Deployable_DroneSpawner_Recoverable`, `Deployable_DroneSpawner_WPMC` | `handhelddrone` | `client` | placed by `BP_Deployable_DroneItem`, `BP_Deployable_DroneItem_Recoverable`, `BP_Deployable_DroneItem_WPMC`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/handhelddrone` of that item |
| `Deployable_DroneItem` | `handhelddrone` | `client` | "Handheld Drone"; HUD texture `Equipment/handhelddrone` set by the class itself |
| `HAR66_2mags` | `HAR66` | `client` | "HAR-66"; HUD texture `RocketLaunchers/T_HAR66` inherited from `BP_HAR66` |
| `HK417_Optic` | `HK417` | `client` | "HK417"; HUD texture `Rifles/HK417` set by the class itself |
| `G3A3HK79_Optic_UGL_HE`, `G3A3HK79_UGL_HE`, `G3A3HK79_UGL_Parent` | `hk79_gl` | `client` | "HK79 High Explosive", "HK79"; HUD texture `GrenadeLaunchers/hk79_gl` inherited from `BP_G3A3HK79_Optic_UGL_Parent` |
| `G3A3HK79_Optic_UGL_Parent` | `hk79_gl` | `client` | "HK79"; HUD texture `GrenadeLaunchers/hk79_gl` set by the class itself |
| `G3A3HK79_Optic_UGL_Smoke_Blue`, `G3A3HK79_UGL_Smoke_Blue` | `hk79_gl_bluesmoke` | `client` | "HK79 Smoke (Blue)", "HK79 Smoke Marker Blue"; HUD texture `GrenadeLaunchers/hk79_gl_bluesmoke` set by the class itself |
| `G3A3HK79_Optic_UGL_Smoke_Red`, `G3A3HK79_UGL_Smoke_Red` | `hk79_gl_redsmoke` | `client` | "HK79 Smoke (Red)", "HK79 Smoke Marker Red"; HUD texture `GrenadeLaunchers/hk79_gl_redsmoke` set by the class itself |
| `G3A3HK79_Optic_UGL_Smoke`, `G3A3HK79_UGL_Smoke` | `hk79_gl_whitesmoke` | `client` | "HK79 Smoke (White)", "HK79 Smoke Marker White"; HUD texture `GrenadeLaunchers/hk79_gl_whitesmoke` set by the class itself |
| `Hydra_Loach_Small_Single`, `Hydra_Loach_Small_Single_Right` | `Hydra70_HE` | `client` | "M151 HEDP"; HUD texture `VehicleWeapons/T_Hydra70_HE` inherited from `BP_Hydra_Loach_Single_Generic` |
| `Hydra_Loach_Single_Generic` | `Hydra70_HE` | `client` | "M151 HEDP"; HUD texture `VehicleWeapons/T_Hydra70_HE` set by the class itself |
| `Hydra70_Proj2` | `Hydra70_HE` | `launcher` | every blueprint that fires the round (`BP_Hydra_Loach_Single_Generic`, `BP_Hydra_Loach_Small_Single`) names HUD texture `VehicleWeapons/T_Hydra70_HE`; display names "M151 HEDP" |
| `Hydra_Loach_Small_Smoke_Single_Left` | `Hydra70_Smoke` | `client` | "M156 Smoke"; HUD texture `VehicleWeapons/T_Hydra70_Smoke` set by the class itself |
| `Hydra70_Smoke_Proj2` | `Hydra70_Smoke` | `launcher` | every blueprint that fires the round (`BP_Hydra_Loach_Small_Smoke_Single_Left`) names HUD texture `VehicleWeapons/T_Hydra70_Smoke`; display names "M156 Smoke" |
| `Deployable_IED` | `IED` | `client` | placed by `BP_IED`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/IED` of that item |
| `ANM14_Incendiary` | `incendiarygrenade` | `client` | "AN-M14 Thermite Grenade"; HUD texture `Grenades/incendiarygrenade` set by the class itself |
| `KNT76_KESKIN` | `knt76_keskin3-12x50` | `client` | "KNT-76"; HUD texture `Art/Items/KNT-76/UI/T_knt76_keskin3-12x50` set by the class itself |
| `9M119MRefleks_ATGM_Sprut`, `9M119MRefleks_ATGM_T90A` | `kornet` | `client` | "9M119M Refleks Guided Missile"; HUD texture `VehicleWeapons/kornet` inherited from `BP_9M119MRefleks_ATGM` |
| `MG253_LAHAT_ATGM_WPMC` | `kornet` | `client` | "LAHAT Guided Missile"; HUD texture `VehicleWeapons/kornet` inherited from `BP_MG253_LAHAT_ATGM` |
| `Spandrel_9M113_Konkurs_Tan`, `Spandrel_GFI_9M113_Konkurs` | `kornet` | `client` | "9M113 Konkurs Guided Missile"; HUD texture `VehicleWeapons/kornet` inherited from `BP_Spandrel_9M113_Konkurs` |
| `9M117M1BastionATGM`, `9M119MRefleks_ATGM`, `APS201-125_ATGM`, `BMD4M_APS03-100ATGM`, `EmplacedKornet`, `EmplacedStugna`, `Kombat_ATGM`, `MG253_LAHAT_ATGM`, `Spandrel_9M113_Konkurs`, `ZBD04A_APS03-100ATGM` | `kornet` | `client` | "9M117M1 Bastion Guided Missile", "9M119M Refleks Guided Missile", "APS201-125 Anti Tank Guided Missile"; HUD texture `VehicleWeapons/kornet` set by the class itself |
| `Refleks_Proj2`, `StugnaP_Proj` | `kornet` | `launcher` | every blueprint that fires the round (`BP_9M117M1BastionATGM`, `BP_9M119MRefleks_ATGM`, `BP_9M119MRefleks_ATGM_Sprut`, `BP_9M119MRefleks_ATGM_T90A`, `BP_APS201-125_ATGM`, `BP_BMD4M_APS03-100ATGM`, `BP_EmplacedStugna`, `BP_Kombat_ATGM`, `BP_MG253_LAHAT_ATGM`, `BP_MG253_LAHAT_ATGM_WPMC`, `BP_ZBD04A_APS03-100ATGM`) names HUD texture `VehicleWeapons/kornet`; display names "9M117M1 Bastion Guided Missile", "9M119M Refleks Guided Missile", "APS03-100 Anti-Tank Guided Missile" |
| `L109A1Frag` | `l109a1` | `client` | "L109A1 Fragmentation"; HUD texture `Grenades/l109a1` set by the class itself |
| `L119A1_ET552_Foregrip` | `L119A1_Eotech_Foregrip` | `client` | "L119A1 + ET552 + Foregrip"; HUD texture `Rifles/L119A1_Eotech_Foregrip` set by the class itself |
| `L129A1_Optic` | `l129a1` | `client` | "L129A1"; HUD texture `Rifles/l129a1` set by the class itself |
| `L132A1Smoke_Parent` | `l132a1_smoke` | `client` | "L132A1 Smoke Grenade"; HUD texture `Grenades/l132a1_smoke` set by the class itself |
| `L22A2_Foregrip` | `l22a2` | `client` | "L22A2 + Foregrip"; HUD texture `Rifles/l22a2` set by the class itself |
| `L22A2_SUSAT_Foregrip` | `l22a2_susat` | `client` | "L22A2 + SUSAT + Foregrip "; HUD texture `Rifles/l22a2_susat` set by the class itself |
| `L68A1Smoke_Green` | `l83A1_smoke_green` | `client` | "L68A1 Smoke Grenade (Green)"; HUD texture `Art/Items/L83A1_Smoke/Icons/T_l83A1_smoke_green` set by the class itself |
| `L69A1Smoke_Orange` | `l83A1_smoke_orange` | `client` | "L69A1 Smoke Grenade (Orange)"; HUD texture `Art/Items/L83A1_Smoke/Icons/T_l83A1_smoke_orange` set by the class itself |
| `L70A1Smoke_Red` | `l83A1_smoke_red` | `client` | "L70A1 Smoke Grenade (Red)"; HUD texture `Art/Items/L83A1_Smoke/Icons/T_l83A1_smoke_red` set by the class itself |
| `L100A1Smoke_Yellow` | `l83A1_smoke_yellow` | `client` | "L100A1 Smoke Grenade (Yellow)"; HUD texture `Art/Items/L83A1_Smoke/Icons/T_l83A1_smoke_yellow` set by the class itself |
| `L85A2_4Mags` | `l85a2` | `client` | "L85A2"; HUD texture `Rifles/l85a2` inherited from `BP_L85A2` |
| `L85A2_M150` | `l85a2_acog` | `client` | "L85A2 + M150"; HUD texture `Rifles/l85a2_acog` set by the class itself |
| `L85A2_M150_Foregrip_Tracer` | `l85a2_acog_grippod` | `client` | "L85A2 + M150 + Foregrip Bipod + Tracer"; HUD texture `Rifles/l85a2_acog_grippod` inherited from `BP_L85A2_M150_Foregrip` |
| `L85A2_M150_Foregrip` | `l85a2_acog_grippod` | `client` | "L85A2 + ACOG + Foregrip Bipod"; HUD texture `Rifles/l85a2_acog_grippod` set by the class itself |
| `L85A2_1mag` | `l85a2_classic` | `client` | "L85A2"; HUD texture `Rifles/l85a2_classic` inherited from `BP_L85A2_Classic` |
| `L85A2_DarkEarth_LDS`, `L85A2_LDS_4Mags` | `l85a2_elcanlds` | `client` | "L85A2 + LDS"; HUD texture `Rifles/l85a2_elcanlds` inherited from `BP_L85A2_LDS` |
| `L85A2_LDS` | `l85a2_elcanlds` | `client` | "L85A2 + LDS"; HUD texture `Rifles/l85a2_elcanlds` set by the class itself |
| `L85A2_DarkEarth_LDS_Foregrip` | `l85a2_elcanlds_grippod` | `client` | "L85A2 + LDS + Grippod"; HUD texture `Rifles/l85a2_elcanlds_grippod` inherited from `BP_L85A2_LDS_Grippod` |
| `L85A2_LDS_Grippod` | `l85a2_elcanlds_grippod` | `client` | "L85A2 + LDS + Grippod"; HUD texture `Rifles/l85a2_elcanlds_grippod` set by the class itself |
| `L85A2_DarkEarth_Foregrip`, `L85A2_DarkEarth_Foregrip_Tracer`, `L85A2_Foregrip_Tracer` | `l85a2_grippod` | `client` | "L85A2 + Grippod", "L85A2 + Irons + Foregrip Bipod + Tracer"; HUD texture `Rifles/l85a2_grippod` inherited from `BP_L85A2_Grippod` |
| `L85A2_DarkEarth_SUSAT`, `L85A2_DarkEarth_SUSAT_4mags`, `L85A2_DarkEarth_SUSAT_Tracer`, `L85A2_SUSAT_4mags` | `l85a2_susat` | `client` | "L85A2 + SUSAT"; HUD texture `Rifles/l85a2_susat` inherited from `BP_L85A2_SUSAT` |
| `L85A2_Classic_DarkEarth_SUSAT` | `l85a2_susat_classic` | `client` | "L85A2 Classic + SUSAT"; HUD texture `Rifles/l85a2_susat_classic` inherited from `BP_L85A2_Classic_SUSAT` |
| `L85A2_Classic_SUSAT` | `l85a2_susat_classic` | `client` | "L85A2 Classic + SUSAT"; HUD texture `Rifles/l85a2_susat_classic` set by the class itself |
| `L85A2_DarkEarth_SUSAT_Foregrip`, `L85A2_DarkEarth_SUSAT_Foregrip_Tracer` | `l85a2_susat_grippod` | `client` | "L85A2 + SUSAT + Grippod"; HUD texture `Rifles/l85a2_susat_grippod` inherited from `BP_L85A2_SUSAT_Grippod` |
| `L85A2AG36_DarkEarth_Rifle` | `l85a2ag36` | `client` | "L85A2 L123A2"; HUD texture `Rifles/l85a2ag36` inherited from `BP_L85A2AG36_Rifle` |
| `L85A2AG36_Rifle` | `l85a2ag36` | `client` | "L85A2 L123A2"; HUD texture `Rifles/l85a2ag36` set by the class itself |
| `L85A2AG36_M150_Rifle` | `l85a2ag36_acog` | `client` | "L85A2 L123A2 + ACOG"; HUD texture `Rifles/l85a2ag36_acog` set by the class itself |
| `L85A2AG36_DarkEarth_LDS_Rifle` | `l85a2ag36_elcanlds` | `client` | "L85A2 L123A2 + LDS"; HUD texture `Rifles/l85a2ag36_elcanlds` inherited from `BP_L85A2AG36_LDS_Rifle` |
| `L85A2AG36_LDS_Rifle` | `l85a2ag36_elcanlds` | `client` | "L85A2 L123A2 + LDS"; HUD texture `Rifles/l85a2ag36_elcanlds` set by the class itself |
| `L86A2LSW` | `l86a2` | `client` | "L86A2 LSW"; HUD texture `Rifles/l86a2` set by the class itself |
| `L86A2LSW_SUSAT` | `l86a2_susat` | `client` | "L86A2 LSW + SUSAT"; HUD texture `Rifles/l86a2_susat` set by the class itself |
| `M110_Optic_Training` | `m110` | `client` | "M110 SASS"; HUD texture `Rifles/m110` inherited from `BP_M110_Optic` |
| `M110_Optic` | `m110` | `client` | "M110 SASS"; HUD texture `Rifles/m110` set by the class itself |
| `M110_Optic_Suppressed` | `m110_suppressor` | `client` | "M110 SASS + Suppressor"; HUD texture `Rifles/m110_suppressor` set by the class itself |
| `M112_C4Explosive_Timed_NoQuadBikes`, `M112_C4Explosive_Timed_Tutorial` | `m112_c4explosive_remote` | `client` | "M112 C4 Explosive (30s Fuse)", "M112 C4 Explosive (30s Fuze)"; HUD texture `Equipment/T_m112_c4explosive_remote` inherited from `BP_M112_C4Explosive` |
| `Deployable_M112_C4Explosive` | `m112_c4explosive_remote` | `client` | placed by `BP_M112_C4Explosive`, `BP_M112_C4Explosive_WPMC`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/T_m112_c4explosive_remote` of that item |
| `M112_C4Explosive`, `M112_C4Explosive_WPMC` | `m112_c4explosive_remote` | `client` | "M112 C4 Explosive (Remote Detonated)"; HUD texture `Equipment/T_m112_c4explosive_remote` set by the class itself |
| `M134_UH60_DoorGun`, `M134_Weapon`, `M134_Weapon_CPV` | `M134` | `client` | "GAU-17/A Minigun", "M134 Minigun"; HUD texture `VehicleWeapons/T_M134` inherited from `BP_M134_DoorGun` |
| `M134_DoorGun` | `M134` | `client` | "GAU-17/A Minigun"; HUD texture `VehicleWeapons/T_M134` set by the class itself |
| `Projectile_Red_762mm` | `M134` | `launcher` | every blueprint that fires the round (`BP_M134_Weapon`, `BP_M134_Weapon_CPV`) names HUD texture `VehicleWeapons/T_M134`; display names "GAU-17/A Minigun", "M134 Minigun" |
| `M134_Loach_Single` | `M134_Mounted_Heli` | `client` | "GAU-17/A Minigun"; HUD texture `VehicleWeapons/T_M134_Mounted_Heli` set by the class itself |
| `M134_Loach_Dual` | `M134_Mounted_Heli_Dual` | `client` | "GAU-17/A Minigun"; HUD texture `VehicleWeapons/T_M134_Mounted_Heli_Dual` set by the class itself |
| `M14_M1A` | `m14` | `client` | "M1A"; HUD texture `Rifles/T_m14` set by the class itself |
| `M14_M68_M1A` | `m14_m68` | `client` | "M1A + M68"; HUD texture `Rifles/T_m14_m68` inherited from `BP_M14_M68` |
| `Deployable_M15Mine` | `m15_mine` | `client` | placed by `BP_M15_Antitank_Mine`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/m15_mine` of that item |
| `M15_Antitank_Mine` | `m15_mine` | `client` | "M15 Anti-Tank Mine"; HUD texture `Equipment/m15_mine` set by the class itself |
| `M16_Wormpool_EXPS` | `M16_Wormpool_EXPS_Foregrip` | `client` | "M16 Wormpool + EXPS + Foregrip"; HUD texture `Rifles/T_M16_Wormpool_EXPS_Foregrip` set by the class itself |
| `M16_Wormpool_Ironsights_Cmag` | `M16_Wormpool_Ironsights_CMag_Bipod` | `client` | "M16 Wormpool + C-mag"; HUD texture `Rifles/T_M16_Wormpool_Ironsights_CMag_Bipod` set by the class itself |
| `M16_Wormpool_Ironsights` | `M16_Wormpool_Ironsights_Foregrip` | `client` | "M16 Wormpool + Foregrip"; HUD texture `Rifles/T_M16_Wormpool_Ironsights_Foregrip` set by the class itself |
| `M16_Wormpool_M150`, `M16_Wormpool_M150_Semi` | `M16_Wormpool_M150_Foregrip` | `client` | "M16 Wormpool + M150 + Foregrip", "AR15 Wormpool + M150 + Foregrip"; HUD texture `Rifles/T_M16_Wormpool_M150_Foregrip` set by the class itself |
| `M16_Wormpool_Meupold`, `M16_Wormpool_Meupold_Semi` | `M16_Wormpool_Meupold_Bipod` | `client` | "M16 Wormpool + Meupold", "AR15 Wormpool + Meupold"; HUD texture `Rifles/T_M16_Wormpool_Meupold_Bipod` set by the class itself |
| `M16_Wormpool_T800` | `M16_Wormpool_T800_Foregrip` | `client` | "M16 Wormpool + T800 + Foregrip"; HUD texture `Rifles/T_M16_Wormpool_T800_Foregrip` set by the class itself |
| `M16A2_Optic`, `M16A2_Optic_Semi` | `M16A2_3x20` | `client` | "M16A2 + 3x20 Optic", "AR15 + 3x20 Optic"; HUD texture `Rifles/T_M16A2_3x20` set by the class itself |
| `M16A2M203_Rifle` | `M16A2_M203` | `client` | "M16A2 M203"; HUD texture `Rifles/T_M16A2_M203` set by the class itself |
| `M16_Wormpool_Parent`, `M16A4_1mag`, `M16A4_4Mags`, `M16A4_Semi` | `M16A4` | `client` | "M16 Wormpool", "M16A4 + Irons", "AR15"; HUD texture `Rifles/M16A4` inherited from `BP_M16A4` |
| `M16A4_M150` | `M16A4_acog` | `client` | "M16A4 + M150"; HUD texture `Rifles/M16A4_acog` set by the class itself |
| `M16A4_M150_Foregrip`, `M16A4_M150_Foregrip_Tracer` | `M16A4_acog_foregrip` | `client` | "M16A4 + M150 + Foregrip", "M16A4 + M150 + Vertical Grip + Tracer"; HUD texture `Rifles/M16A4_acog_foregrip` set by the class itself |
| `M16A4_Foregrip_Tracer` | `M16A4_foregrip` | `client` | "M16A4 + Irons + Vertical Grip + Tracer"; HUD texture `Rifles/M16A4_foregrip` inherited from `BP_M16A4_Foregrip` |
| `M16A4M203_Rifle` | `m16a4_m203` | `client` | "M16A4 M203"; HUD texture `GrenadeLaunchers/m16a4_m203` set by the class itself |
| `M16A4M203_Rifle_M150` | `m16a4_m203_acog` | `client` | "M16A4 M203 + M150"; HUD texture `GrenadeLaunchers/m16a4_m203_acog` set by the class itself |
| `M17MHS_Training`, `M18` | `m17mhs` | `client` | "M17", "M18"; HUD texture `Pistols/m17mhs` inherited from `BP_M17MHS` |
| `M18Smoke_Parent`, `M18Smoke_Training` | `m18_smoke` | `client` | "M18 Smoke Grenade"; HUD texture `Grenades/m18_smoke` inherited from `BP_GenericSmokeGrenade`; accepted because the texture name is part of the class name |
| `DSF161Smoke_Blue` | `m18_smoke_blue` | `client` | "DSF-161 Smoke (Blue)"; HUD texture `Grenades/m18_smoke_blue` set by the class itself |
| `DSF161Smoke_Red` | `m18_smoke_red` | `client` | "DSF-161 Smoke (Red)"; HUD texture `Grenades/m18_smoke_red` set by the class itself |
| `M1Carbine_Ironsights` | `M1Carbine` | `client` | "M1 Carbine"; HUD texture `Rifles/T_M1Carbine` set by the class itself |
| `C7A2_M203A1_C79A2_UGL_HE`, `C7A2_M203A1_ET_UGL_HE`, `C8A3_M203_ET_UGL_HE`, `M4M203_M150_UGL_HE` | `m203_gl` | `client` | "M203A1 High Explosive", "M203A1 High Explosive Dual Purpose", "M203 High Explosive Dual Purpose"; HUD texture `GrenadeLaunchers/m203_gl` inherited from `BP_M4M203_M150_UGL_Parent` |
| `M4M203_M150_UGL_HE_Founders` | `m203_gl` | `client` | "M203 High Explosive Dual Purpose"; HUD texture `GrenadeLaunchers/m203_gl` inherited from `BP_M4M203_M150_UGL_Parent_Founders` |
| `M4M203_M150_UGL_Woodland_HE` | `m203_gl` | `client` | "M203 High Explosive Dual Purpose"; HUD texture `GrenadeLaunchers/m203_gl` inherited from `BP_M4M203_M150_UGL_Woodland_Parent` |
| `M4M203_M68_UGL_HE`, `M4M203_M68_UGL_HE_Founders`, `M4M203_M68_UGL_Parent_Founders`, `M4M203_M68_UGL_Woodland_HE`, `M4M203_M68_UGL_Woodland_Parent`, `M4M203_UGL_Woodland_HE`, `M4M203_UGL_Woodland_Parent` | `m203_gl` | `client` | "M203 High Explosive Dual Purpose", "M203"; HUD texture `GrenadeLaunchers/m203_gl` inherited from `BP_M4M203_M68_UGL_Parent` |
| `M16A2M203_UGL_10Mag`, `M16A2M203_UGL_HE`, `M16A2M203_UGL_HE_3mags`, `M16A2M203_UGL_Parent`, `M16A4M203_M150_UGL_HE`, `M16A4M203_M150_UGL_Parent`, `M16A4M203_UGL_HE`, `M16A4M203_UGL_HE_3rounds`, `M16A4M203_UGL_Parent`, `M4M203_UGL_HE`, `M4M203_UGL_HE_3rounds`, `M4M203_UGL_HE_Training` | `m203_gl` | `client` | "M203", "M203 High Explosive"; HUD texture `GrenadeLaunchers/m203_gl` inherited from `BP_M4M203_UGL_Parent` |
| `M4M203_M150_UGL_Parent`, `M4M203_M150_UGL_Parent_Founders`, `M4M203_M150_UGL_Woodland_Parent`, `M4M203_M68_UGL_Parent`, `M4M203_UGL_Parent` | `m203_gl` | `client` | "M203"; HUD texture `GrenadeLaunchers/m203_gl` set by the class itself |
| `C7A2_M203A1_C79A2_UGL_Smoke_Blue`, `C7A2_M203A1_ET_UGL_Smoke_Blue`, `C8A3_M203_ET_UGL_Smoke_Blue`, `M16A2M203_UGL_Smoke_Blue`, `M16A4M203_M150_UGL_Smoke_Blue`, `M16A4M203_UGL_Smoke_Blue`, `M4M203_M150_UGL_Smoke_Blue`, `M4M203_M150_UGL_Smoke_Blue_Founders`, `M4M203_M150_UGL_Woodland_Smoke_Blue`, `M4M203_M68_UGL_Smoke_Blue`, `M4M203_M68_UGL_Smoke_Blue_Founders`, `M4M203_M68_UGL_Woodland_Smoke_Blue`, `M4M203_UGL_Smoke_Blue` | `m203_gl_bluesmoke` | `client` | "M203A1 Smoke (Blue)", "M203A1 Smoke Marker Blue", "M203 Smoke Blue"; HUD texture `GrenadeLaunchers/m203_gl_bluesmoke` set by the class itself |
| `C7A2_M203A1_C79A2_UGL_Smoke_Red`, `C7A2_M203A1_ET_UGL_Smoke_Red`, `C8A3_M203_ET_UGL_Smoke_Red`, `M16A2M203_UGL_Smoke_Red`, `M16A4M203_M150_UGL_Smoke_Red`, `M16A4M203_UGL_Smoke_Red`, `M4M203_M150_UGL_Smoke_Red`, `M4M203_M150_UGL_Smoke_Red_Founders`, `M4M203_M150_UGL_Woodland_Smoke_Red`, `M4M203_M68_UGL_Smoke_Red`, `M4M203_M68_UGL_Smoke_Red_Founders`, `M4M203_M68_UGL_Woodland_Smoke_Red`, `M4M203_UGL_Smoke_Red` | `m203_gl_redsmoke` | `client` | "M203A1 Smoke (Red)", "M203A1 Smoke Marker Red", "M203 Smoke Red"; HUD texture `GrenadeLaunchers/m203_gl_redsmoke` set by the class itself |
| `C7A2_M203A1_C79A2_UGL_Smoke`, `C7A2_M203A1_ET_UGL_Smoke`, `C8A3_M203_ET_UGL_Smoke`, `M16A2M203_UGL_Smoke`, `M16A4M203_M150_UGL_Smoke`, `M16A4M203_UGL_Smoke`, `M4M203_M150_UGL_Smoke`, `M4M203_M150_UGL_Smoke_Founders`, `M4M203_M150_UGL_Woodland_Smoke`, `M4M203_M68_UGL_Smoke`, `M4M203_M68_UGL_Smoke_Founders`, `M4M203_M68_UGL_Woodland_Smoke`, `M4M203_UGL_Smoke` | `m203_gl_whitesmoke` | `client` | "M203A1 Smoke (White)", "M203A1 Smoke Marker White", "M203 Smoke"; HUD texture `GrenadeLaunchers/m203_gl_whitesmoke` set by the class itself |
| `M21_Meupold` | `m21_scope` | `client` | "M21 + Meupold"; HUD texture `Rifles/T_m21_scope` set by the class itself |
| `C16_C6_Desert` | `m240b` | `client` | "Protector C6"; HUD texture `MachineGuns/m240b` inherited from `BP_C16_C6` |
| `C6_Commander_Turret_Weapon_Desert` | `m240b` | `client` | "C6A1 FLEX"; HUD texture `MachineGuns/m240b` inherited from `BP_C6_Commander_Turret_Weapon` |
| `C6_LUVW_Desert` | `m240b` | `client` | "C6A1 FLEX"; HUD texture `MachineGuns/m240b` inherited from `BP_C6_LUVW` |
| `M240H_WPMC_DoorGun` | `m240b` | `client` | "M240H"; HUD texture `MachineGuns/m240b` inherited from `BP_C6A1_DoorGun` |
| `CROWS_C6_LAV`, `CROWS_C6_LAV_Desert`, `CROWS_M240_Woodland_Green`, `M1126_CROWS_M240` | `m240b` | `client` | "C6 CROWS", "M240B CROWS"; HUD texture `MachineGuns/m240b` inherited from `BP_CROWS_M240` |
| `EnforcerRWS_L37A2_Woodland` | `m240b` | `client` | "L37A2 RWS"; HUD texture `MachineGuns/m240b` inherited from `BP_EnforcerRWS_L37A2` |
| `2A6_C6_Loaders_Weapon`, `2A6_C6_Loaders_Weapon_Desert`, `2A6_Mag58_Loaders_Weapon`, `ASLAV_Mag58_Cmdr_Weapon`, `C6_LAV_Manned_Turret`, `M240_Loaders_Weapon_Woodland` | `m240b` | `client` | "C6A1 FLEX", "Mag58", "M240B"; HUD texture `MachineGuns/m240b` inherited from `BP_M240_Loaders_Weapon` |
| `M240G_MGO_Turret_Weapon_Desert` | `m240b` | `client` | "M240G"; HUD texture `MachineGuns/m240b` inherited from `BP_M240G_MGO_Turret_Weapon_Woodland` |
| `M240H_UH1Y_DoorGun` | `m240b` | `client` | "M240H"; HUD texture `MachineGuns/m240b` inherited from `BP_M240H_DoorGun` |
| `C16_C6`, `C6_Commander_Turret_Weapon`, `C6_LUVW`, `C6A1_DoorGun`, `CROWS_M240`, `EnforcerRWS_L37A2`, `GPMG`, `M240`, `M240_Loaders_Weapon`, `M240_Loaders_Weapon_WPMC`, `M240_RHIB_Weapon`, `M240G_MGO_Turret_Weapon_Woodland`, `M240H_DoorGun`, `M240H_DoorGun_SA330`, `Mag58_DoorGun_MRH90` | `m240b` | `client` | "Protector C6", "C6A1 FLEX", "C6A1"; HUD texture `MachineGuns/m240b` set by the class itself |
| `M240_M145` | `m240b_m145` | `client` | "M240B + M145"; HUD texture `MachineGuns/m240b_m145` set by the class itself |
| `M240_MGO` | `m240g_mgo` | `client` | "M240G + MGO"; HUD texture `MachineGuns/m240g_mgo` set by the class itself |
| `M249_Classic`, `M249_Classic_v2` | `m249` | `client` | "M249"; HUD texture `MachineGuns/m249` set by the class itself |
| `M249_Pip_SDO_v2` | `m249_sdo` | `client` | "M249 PIP + SDO"; HUD texture `MachineGuns/m249_sdo` set by the class itself |
| `M249_Pip_v2` | `m249pip` | `client` | "M249 PIP"; HUD texture `MachineGuns/m249pip` inherited from `BP_GenericMachineGun`; accepted because the texture name is part of the class name |
| `M249_Pip_M68_Training` | `m249pip_aimpoint` | `client` | "M249 PIP + M68"; HUD texture `MachineGuns/m249pip_aimpoint` inherited from `BP_M249_Pip_M68` |
| `M249_Pip_M68`, `M249_Pip_M68_v2` | `m249pip_aimpoint` | `client` | "M249 PIP + M68"; HUD texture `MachineGuns/m249pip_aimpoint` set by the class itself |
| `M249_Pip_M145_v2` | `m249pip_elcan` | `client` | "M249 PIP + M145"; HUD texture `MachineGuns/m249pip_elcan` set by the class itself |
| `HK416_SDO` | `M27_Optic_Bipod` | `client` | "HK416 + SDO"; HUD texture `Rifles/T_M27_Optic_Bipod` inherited from `BP_M27_Optic_Bipod` |
| `M27_Parent` | `M27_Optic_Bipod` | `client` | "M27 IAR + SDO"; HUD texture `Rifles/T_M27_Optic_Bipod` set by the class itself |
| `AAVP7A1_M2_Woodland` | `m2browning` | `client` | "M2A1 Browning"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_AAVP7A1_M2` |
| `CobraRWS_M2_Desert` | `m2browning` | `client` | "RWS M2HB"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_CobraRWS_M2` |
| `CROWS_M2_Nanuk`, `CROWS_M2_Nanuk_Desert`, `CROWS_M2_Woodland`, `CROWS_M2_Woodland_Green`, `M1126_CROWS_M2`, `PMV_RWS_M2` | `m2browning` | `client` | "M2A1 Browning CROWS", "M2A1 Browning PWS"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_CROWS_M2` |
| `EnforcerRWS_M2_Woodland` | `m2browning` | `client` | "L11A1 CROWS"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_EnforcerRWS_M2` |
| `50Cal_LUVW`, `50Cal_LUVW_Desert`, `50Cal_M1128`, `50Cal_M1128_Woodland`, `50Cal_M1151`, `50Cal_M1151_Black`, `50Cal_M1151_GFI`, `50Cal_M1151_USMC_Woodland`, `50Cal_M1151_Woodland`, `ACV15_OpenTurret_M2_Weapon`, `Cobra_II_OpenTurret_M2_Weapon`, `EmplacedM2_Weapon`, `EmplacedM2_Weapon_Ironsight`, `M2_RHIB_Weapon`, `M2_Technical` | `m2browning` | `client` | "M2A1 Browning"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_GenericDeployableWeapon`, which also gives the class its display name |
| `M1A1_USMC_Cmdr_M2_Woodland` | `m2browning` | `client` | "M2A1 Browning"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_M1A1_USMC_Cmdr_M2` |
| `M60T_M85_Desert` | `m2browning` | `client` | "M85 HMG"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_M60T_M85` |
| `SancakRWS_M2_Desert` | `m2browning` | `client` | "RWS M2HB"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_SancakRWS_M2` |
| `TAPV_CROWS_M2_Desert` | `m2browning` | `client` | "M2A1 Browning CROWS"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_TAPV_CROWS_M2` |
| `TLAV_M2_Desert` | `m2browning` | `client` | "M2A1 Browning"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_TLAV_M2` |
| `AAVP7A1_M2`, `CobraRWS_M2`, `CROWS_M2`, `EnforcerRWS_M2`, `M1117_M2`, `M1A1_FLEX_M2`, `M1A1_USMC_Cmdr_M2`, `M60T_M85`, `M60T_M85_WPMC`, `SancakRWS_M2`, `TAPV_CROWS_M2`, `TLAV_M2` | `m2browning` | `client` | "M2A1 Browning", "RWS M2HB", "M2A1 Browning CROWS"; HUD texture `VehicleWeapons/m2browning` set by the class itself |
| `M320_Parent` | `m320_he` | `client` | "M320 GLM HEDP"; HUD texture `GrenadeLaunchers/T_m320_he` set by the class itself |
| `SLAirSupport_M320` | `m320_whitesmoke` | `client` | "M320 Smoke (White)"; HUD texture `GrenadeLaunchers/T_m320_whitesmoke` inherited from `BP_M320_Smoke_White` |
| `M320_Smoke_White` | `m320_whitesmoke` | `client` | "M320 Smoke (White)"; HUD texture `GrenadeLaunchers/T_m320_whitesmoke` set by the class itself |
| `M38_DMR_Optic` | `M38_DMR` | `client` | "M38"; HUD texture `MachineGuns/M38_DMR` set by the class itself |
| `M39_Optic` | `M39` | `client` | "M39 EMR + M8541"; HUD texture `Rifles/T_M39` inherited from `BP_M39` |
| `M3MAAWS_Heat_3mags`, `M3MDFSW_Heat` | `m3maaws_heat` | `client` | "M3 MAAWS (FFV551 HEAT)", "M3 MDFSW (FFV551 HEAT)"; HUD texture `RocketLaunchers/m3maaws_heat` inherited from `BP_M3MAAWS_Parent` |
| `M3MAAWS_Parent`, `SMAW_Parent` | `m3maaws_heat` | `client` | "M3 MAAWS", "MK153 SMAW HE Dual Purpose"; HUD texture `RocketLaunchers/m3maaws_heat` set by the class itself |
| `M3MAAWS_Heat_Proj2` | `m3maaws_heat` | `launcher` | every blueprint that fires the round (`BP_M3MAAWS_Parent`) names HUD texture `RocketLaunchers/m3maaws_heat`; display names "M3 MAAWS" |
| `M3MAAWS_Smoke_2mags`, `M3MDFSW_Smoke_2mags` | `m3maaws_smoke` | `client` | "M3 MAAWS (FFV469B Smoke)", "M3 MDFSW  (FFV469B Smoke)"; HUD texture `RocketLaunchers/m3maaws_smoke` inherited from `BP_M3MAAWS_Smoke` |
| `M3MAAWS_Smoke_Proj2` | `m3maaws_smoke` | `launcher` | every blueprint that fires the round (`BP_M3MAAWS_Smoke`) names HUD texture `RocketLaunchers/m3maaws_smoke`; display names "M3 MAAWS Smoke" |
| `M3MDFSW_Tandem` | `m3maaws_tandem` | `client` | "M3 MDFSW (FFV751 Tandem)"; HUD texture `RocketLaunchers/m3maaws_tandem` inherited from `BP_M3MAAWS_Tandem` |
| `M3MAAWS_Tandem_Heat_Proj2` | `m3maaws_tandem` | `launcher` | every blueprint that fires the round (`BP_M3MAAWS_Tandem`, `BP_M3MDFSW_Tandem`) names HUD texture `RocketLaunchers/m3maaws_tandem`; display names "M3 MAAWS (FFV751 Tandem)", "M3 MDFSW (FFV751 Tandem)" |
| `M4_M150_Tracer` | `M4_acog` | `client` | "M4 Tracer + M150"; HUD texture `Rifles/M4_acog` inherited from `BP_M4_M150` |
| `M4_M150`, `M4_M150_Legacy` | `M4_acog` | `client` | "M4 + M150"; HUD texture `Rifles/M4_acog` set by the class itself |
| `M4_M150_Foregrip` | `M4_acog_foregrip` | `client` | "M4 + M150 + Foregrip"; HUD texture `Rifles/M4_acog_foregrip` inherited from `BP_M4A1_M150_Foregrip` |
| `M4A1_M150_Foregrip` | `M4_acog_foregrip` | `client` | "M4A1 + M150 + Foregrip"; HUD texture `Rifles/M4_acog_foregrip` set by the class itself |
| `M4_M150_Killflash`, `M4_M150_Killflash_Tracer` | `M4_acog_killflash` | `client` | "M4 + M150", "M4 Tracer + M150"; HUD texture `Rifles/M4_acog_killflash` set by the class itself |
| `M4_M150_Killflash_Foregrip_Tracer` | `M4_acog_killflash_foregrip` | `client` | "M4 + M150 + Foregrip"; HUD texture `Rifles/M4_acog_killflash_foregrip` set by the class itself |
| `M4_M68`, `M4_M68_4Mags` | `M4_aimpoint` | `client` | "M4 + M68"; HUD texture `Rifles/M4_aimpoint` inherited from `BP_M4A1_M68` |
| `M4A1_M68` | `M4_aimpoint` | `client` | "M4A1 + M68"; HUD texture `Rifles/M4_aimpoint` set by the class itself |
| `M4_M68_Foregrip` | `m4_aimpoint_foregrip` | `client` | "M4 + M68 + Foregrip"; HUD texture `Rifles/m4_aimpoint_foregrip` inherited from `BP_M4A1_M68_Foregrip` |
| `M4A1_M68_Foregrip` | `m4_aimpoint_foregrip` | `client` | "M4A1 + M68 + Foregrip"; HUD texture `Rifles/m4_aimpoint_foregrip` set by the class itself |
| `M4_Carryhandle_2Mags`, `M4_Carryhandle_4Mags`, `M4_Carryhandle_Recruit` | `M4_Carryhandle` | `client` | "M4"; HUD texture `Rifles/M4_Carryhandle` inherited from `BP_M4_Carryhandle` |
| `M4_Carryhandle_Foregrip_Tracer` | `M4_Carryhandle_foregrip` | `client` | "M4 Tracer + Vertical Grip"; HUD texture `Rifles/M4_Carryhandle_foregrip` inherited from `BP_M4_Carryhandle_Foregrip` |
| `M4_Classic_Fajr`, `M4_Classic_Tracer` | `M4_Classic` | `client` | "Fajr 224", "M4 Tracer"; HUD texture `Rifles/M4_Classic` inherited from `BP_M4_Classic` |
| `M4_Classic_Semi` | `M4_Classic` | `client` | "AR15"; HUD texture `Rifles/M4_Classic` set by the class itself |
| `M4_Classic_M68_Semi` | `M4_Classic_M68` | `client` | "AR15 + M68"; HUD texture `Rifles/M4_Classic_M68` set by the class itself |
| `M4`, `M4_1Mag`, `M4_4Mags`, `M4A1_Training` | `M4_ironsights` | `client` | "M4", "M4A1"; HUD texture `Rifles/M4_ironsights` inherited from `BP_M4A1` |
| `M4A1` | `M4_ironsights` | `client` | "M4A1"; HUD texture `Rifles/M4_ironsights` set by the class itself |
| `M4_Foregrip`, `M4A1_Foregrip_Tracer` | `m4_ironsights_foregrip` | `client` | "M4 + Foregrip", "M4A1 Tracer + Vertical Grip"; HUD texture `Rifles/m4_ironsights_foregrip` inherited from `BP_M4A1_Foregrip` |
| `M4A1_Foregrip` | `m4_ironsights_foregrip` | `client` | "M4A1 + Foregrip"; HUD texture `Rifles/m4_ironsights_foregrip` set by the class itself |
| `M4M203_Rifle_Founder`, `M4M203_Rifle_Woodland` | `M4_m203` | `client` | "M4 M203"; HUD texture `Rifles/M4_m203` inherited from `BP_M4M203_Rifle` |
| `M4M203_Rifle` | `M4_m203` | `client` | "M4 M203"; HUD texture `Rifles/M4_m203` set by the class itself |
| `M4M203_Rifle_M150_Founders`, `M4M203_Rifle_M150_Woodland` | `m4_m203_acog` | `client` | "M4 M203 + M150"; HUD texture `Rifles/m4_m203_acog` inherited from `BP_M4M203_Rifle_M150` |
| `M4M203_Rifle_M150` | `m4_m203_acog` | `client` | "M4 M203 + M150"; HUD texture `Rifles/m4_m203_acog` set by the class itself |
| `M4M203_Rifle_M68_Founder`, `M4M203_Rifle_M68_Woodland` | `m4_m203_aimpoint` | `client` | "M4 M203 + M68"; HUD texture `Rifles/m4_m203_aimpoint` inherited from `BP_M4M203_Rifle_M68` |
| `M4M203_Rifle_M68` | `m4_m203_aimpoint` | `client` | "M4 M203 + M68"; HUD texture `Rifles/m4_m203_aimpoint` set by the class itself |
| `M4_SimonOffense_EXPS` | `M4_SimonOffense_EXPS_Foregrip` | `client` | "M4 Simon Offense + EXPS"; HUD texture `Rifles/T_M4_SimonOffense_EXPS_Foregrip` set by the class itself |
| `M4_SimonOffense_Ironsights` | `M4_SimonOffense_Ironsights_Foregrip` | `client` | "M4 Simon Offense"; HUD texture `Rifles/T_M4_SimonOffense_Ironsights_Foregrip` inherited from `BP_M4_SimonOffense_Parent` |
| `M4_SimonOffense_Parent` | `M4_SimonOffense_Ironsights_Foregrip` | `client` | "M4 Simon Offense"; HUD texture `Rifles/T_M4_SimonOffense_Ironsights_Foregrip` set by the class itself |
| `M4_SimonOffense_M150` | `M4_SimonOffense_M150_Foregrip` | `client` | "M4 Simon Offense + M150 + Vertical Grip"; HUD texture `Rifles/T_M4_SimonOffense_M150_Foregrip` set by the class itself |
| `M4_SimonOffense_T800` | `M4_SimonOffense_T800_Foregrip` | `client` | "M4 Simon Offense + T800 + Foregrip"; HUD texture `Rifles/T_M4_SimonOffense_T800_Foregrip` set by the class itself |
| `M4_Wormpool_EXPS` | `M4_Wormpool_EXPS_Foregrip` | `client` | "M4 Wormpool + EXPS + Foregrip"; HUD texture `Rifles/T_M4_Wormpool_EXPS_Foregrip` set by the class itself |
| `M4_Wormpool_Ironsights` | `M4_Wormpool_Ironsights_Foregrip` | `client` | "M4 Wormpool + Foregrip"; HUD texture `Rifles/T_M4_Wormpool_Ironsights_Foregrip` inherited from `BP_M4_Wormpool_Parent` |
| `M4_Wormpool_Parent` | `M4_Wormpool_Ironsights_Foregrip` | `client` | "M4 Simon Offense"; HUD texture `Rifles/T_M4_Wormpool_Ironsights_Foregrip` set by the class itself |
| `M4_Wormpool_M150`, `M4_Wormpool_M150_Semi` | `M4_Wormpool_M150_Foregrip` | `client` | "M4 Wormpool + M150 + Foregrip", "AR15 Wormpool + M150 + Foregrip"; HUD texture `Rifles/T_M4_Wormpool_M150_Foregrip` set by the class itself |
| `M4_Wormpool_T800_Semi` | `M4_Wormpool_T800` | `client` | "AR15 Wormpool + T800"; HUD texture `Rifles/T_M4_Wormpool_T800` set by the class itself |
| `M67Frag`, `M67Frag_Training` | `m67` | `client` | "M67 Fragmentation"; HUD texture `Grenades/m67` inherited from `BP_GenericGrenade`; accepted because the texture name is part of the class name |
| `M72A7_Founders`, `M72A7_LASM`, `M72A7_M72A5`, `M72A7_M72A5_2mags`, `M72A7_SRAAW`, `M72A7_Training` | `m72law` | `client` | "M72A7 LAW", "L72A9 LASM", "M72A5-C1"; HUD texture `RocketLaunchers/m72law` inherited from `BP_M72A7` |
| `M72A7`, `M72A7_2Rounds` | `m72law` | `client` | "M72A7 LAW"; HUD texture `RocketLaunchers/m72law` set by the class itself |
| `M72A5_Rocket_Proj`, `M72A6_Rocket_Proj` | `m72law` | `launcher` | every blueprint that fires the round (`BP_M72A7_LASM`, `BP_M72A7_M72A5`, `BP_M72A7_SRAAW`) names HUD texture `RocketLaunchers/m72law`; display names "L72A9 LASM", "M72 SRAAW", "M72A5-C1" |
| `QNL-95_Bayonet` | `m9_bayonet` | `client` | "QNL-95 Bayonet"; HUD texture `Melee/m9_bayonet` set by the class itself |
| `M9A1` | `m9a1beretta` | `client` | "M9A1"; HUD texture `Pistols/m9a1beretta` set by the class itself |
| `C6`, `GPMG_Woodland`, `L7A2`, `PMT76`, `PMV_Mag58_Weapon` | `mag58` | `client` | "C6", "L7A2", "PMT-76"; HUD texture `MachineGuns/mag58` set by the class itself |
| `Makarov_2Mags` | `makarov` | `client` | "Makarov PM"; HUD texture `Pistols/makarov` inherited from `BP_Makarov` |
| `Malyuk_545_EXPS_Foregrip` | `malyuk_545_foregrip_exps` | `client` | "Malyuk (5.45) + EXPS + Foregrip"; HUD texture `Art/Items/Malyuk/UI/malyuk_545_foregrip_exps` set by the class itself |
| `Malyuk_545_Foregrip`, `Malyuk_556_Foregrip` | `malyuk_545_foregrip_irons` | `client` | "Malyuk (5.45) + Foregrip", "Malyuk (5.56) + Foregrip"; HUD texture `Art/Items/Malyuk/UI/malyuk_545_foregrip_irons` set by the class itself |
| `Malyuk_545_M150_Foregrip`, `Malyuk_556_M150_Foregrip` | `malyuk_545_foregrip_m150` | `client` | "Malyuk (5.45) + TA31 + Foregrip", "Malyuk (5.56) + TA31 + Foregrip"; HUD texture `Art/Items/Malyuk/UI/malyuk_545_foregrip_m150` set by the class itself |
| `Malyuk_556` | `malyuk_545_irons` | `client` | "Malyuk (5.56)"; HUD texture `Art/Items/Malyuk/UI/malyuk_545_irons` inherited from `BP_Malyuk_545` |
| `Malyuk_545` | `malyuk_545_irons` | `client` | "Malyuk (5.45)"; HUD texture `Art/Items/Malyuk/UI/malyuk_545_irons` set by the class itself |
| `Malyuk_556_M150` | `malyuk_545_m150` | `client` | "Malyuk (5.56) + TA31"; HUD texture `Art/Items/Malyuk/UI/malyuk_545_m150` set by the class itself |
| `Malyuk_556_Yoloson_Foregrip` | `malyuk_556_foregrip_Yoloson` | `client` | "Malyuk (5.56) + Yoloson + Foregrip"; HUD texture `Art/Items/Malyuk/UI/malyuk_556_foregrip_Yoloson` set by the class itself |
| `Malyuk_762_M150_Foregrip` | `malyuk_762_foregrip_m150` | `client` | "Malyuk (7.62) + TA31 + Foregrip"; HUD texture `Art/Items/Malyuk/UI/malyuk_762_foregrip_m150` set by the class itself |
| `Malyuk_762` | `malyuk_762_irons` | `client` | "Malyuk (7.62)"; HUD texture `Art/Items/Malyuk/UI/malyuk_762_irons` set by the class itself |
| `Malyuk_762_Foregrip` | `malyuk_762_irons_foregrip` | `client` | "Malyuk (7.62) + Foregrip"; HUD texture `Art/Items/Malyuk/UI/malyuk_762_irons_foregrip` set by the class itself |
| `Maximi_ET552` | `MaximiEotech` | `client` | "Maximi + ET552"; HUD texture `MachineGuns/T_MaximiEotech` set by the class itself |
| `ADF_Generic_MedicalKit` | `medibag` | `client` | "Medical Kit"; HUD texture `Equipment/medibag` inherited from `BP_Generic_MedicalKit`, which also gives the class its display name |
| `CobraRWS_MG3_Desert` | `mg3` | `client` | "RWS MG3"; HUD texture `MachineGuns/mg3` inherited from `BP_CobraRWS_MG3` |
| `SancakRWS_MG3_Desert` | `mg3` | `client` | "RWS MG3"; HUD texture `MachineGuns/mg3` inherited from `BP_SancakRWS_MG3` |
| `ACV15_OpenTurret_MG3_Weapon`, `Cobra_II_OpenTurret_MG3_Weapon`, `CobraRWS_MG3`, `MG3_RHIB_Weapon`, `MG3_Safir_Weapon`, `MG3_UH1H_DoorGun`, `SancakRWS_MG3` | `mg3` | `client` | "MG3", "RWS MG3"; HUD texture `MachineGuns/mg3` set by the class itself |
| `MG3_Specter` | `MG3_Elcan` | `client` | "MG3 + Specter"; HUD texture `MachineGuns/mg3_elcan` set by the class itself |
| `M32_HE`, `M32_Smoke` | `mgl_he` | `client` | "M32 MGL High Explosive", "M32 MGL Smoke"; HUD texture `Art/Items/MGL/UI/T_mgl_he` inherited from `BP_M32_Parent` |
| `M32_Parent`, `MGL_Parent` | `mgl_he` | `client` | "M32 MGL High Explosive Dual Purpose", "MKE MGL High Explosive Dual Purpose"; HUD texture `Art/Items/MGL/UI/T_mgl_he` set by the class itself |
| `MGL_Smoke` | `mgl_whitesmoke` | `client` | "MKE MGL White (Smoke)"; HUD texture `Art/Items/MGL/UI/T_mgl_whitesmoke` set by the class itself |
| `Minimi_Classic` | `minimi` | `client` | "Minimi"; HUD texture `MachineGuns/minimi` set by the class itself |
| `Mk19_RHIB_Weapon` | `MK19` | `client` | "Mk19 Grenade Machine Gun"; HUD texture `VehicleWeapons/T_MK19` inherited from `BP_Mk19_OpenTurret_Weapon` |
| `Weapon_C16`, `Weapon_L134A1` | `MK19` | `client` | "C16 Grenade Machine Gun", "L134A1 Grenade Machine Gun"; HUD texture `VehicleWeapons/T_MK19` inherited from `BP_Mk19_Weapon` |
| `Mk19_OpenTurret_Weapon`, `Mk19_Weapon` | `MK19` | `client` | "Mk19 Grenade Machine Gun"; HUD texture `VehicleWeapons/T_MK19` set by the class itself |
| `Mosin_M38Carbine_1Mag` | `mosin_carbine` | `client` | "Mosin Nagant M38"; HUD texture `Rifles/mosin_carbine` inherited from `BP_Mosin_M38Carbine` |
| `Mosin_M38Carbine` | `mosin_carbine` | `client` | "Mosin Nagant M38"; HUD texture `Rifles/mosin_carbine` set by the class itself |
| `Mosin_M1891_Sniper` | `mosin_sniper` | `client` | "Mosin Nagant M1891/30 + PU-1"; HUD texture `Rifles/mosin_sniper` set by the class itself |
| `MP443_5Mags` | `mp443` | `client` | "MP-443 Grach"; HUD texture `Pistols/mp443` inherited from `BP_MP443` |
| `MP5A3_4mags`, `MPT9`, `MPT9_4mags` | `mp5a3` | `client` | "MP5A3", "MPT9"; HUD texture `SubmachineGuns/T_mp5a3` inherited from `BP_MP5A3` |
| `MP5A3_T800_4mags`, `MP5A3_T800_9Mag` | `MP5A3_T800` | `client` | "MP5A3 + T800"; HUD texture `SubmachineGuns/T_MP5A3_T800` inherited from `BP_MP5A3_T800` |
| `MPL50_Shovel_Engineer`, `MPL50_Shovel_Engineer_Rus`, `MPL50_Shovel_Rus` | `mpl50_shovel` | `client` | "Sapper MPL50 Spade", "Engineer MPL50 Spade", "MPL50 Spade"; HUD texture `Equipment/mpl50_shovel` inherited from `BP_MPL50_Shovel` |
| `MPT76_1Mag`, `MPT76_4Mag`, `MPT76_6Mag` | `mpt76` | `client` | "MPT-76"; HUD texture `Rifles/T_mpt76` inherited from `BP_MPT76` |
| `MPT76_AK40GL_Rifle` | `mpt76_ak40gl` | `client` | "MPT-76 AK-40GL"; HUD texture `Art/Items/MPT-76_AK40GL/UI/T_mpt76_ak40gl` set by the class itself |
| `MPT76_AK40GL_A940_Rifle` | `mpt76_ak40gl_a940` | `client` | "MPT-76 AK-40GL + A940"; HUD texture `Art/Items/MPT-76_AK40GL/UI/T_mpt76_ak40gl_a940` set by the class itself |
| `MPT76_Foregrip_Tracer` | `mpt76_foregrip` | `client` | "MPT-76 + Angled Foregrip + Tracer"; HUD texture `Rifles/T_mpt76_foregrip` inherited from `BP_MPT76_Foregrip` |
| `MPT76_Foregrip_A940_Tracer` | `mpt76_foregrip_a940` | `client` | "MPT-76 + A940 + Angled Foregrip + Tracer"; HUD texture `Rifles/T_mpt76_foregrip_a940` inherited from `BP_MPT76_Foregrip_A940` |
| `MPT76_Foregrip_HNA_Tracer` | `mpt76_foregrip_hna` | `client` | "MPT-76 + HNA + Angled Foregrip + Tracer"; HUD texture `Rifles/T_mpt76_foregrip_hna` inherited from `BP_MPT76_Foregrip_HNA` |
| `MPT76_HNA_4Mag` | `mpt76_hna` | `client` | "MPT-76 + HNA"; HUD texture `Rifles/T_mpt76_hna` inherited from `BP_MPT76_HNA` |
| `NLAW_2mags` | `nlaw` | `client` | "NLAW"; HUD texture `Art/Items/NLAW/Textures/nlaw` inherited from `BP_NLAW` |
| `NLAW_Proj` | `nlaw` | `launcher` | every blueprint that fires the round (`BP_NLAW`) names HUD texture `Art/Items/NLAW/Textures/nlaw`; display names "NLAW" |
| `Arbalet_Kord_Desert` | `nsv` | `client` | "Arbalet Kord"; HUD texture `VehicleWeapons/nsv` inherited from `BP_Arbalet_Kord` |
| `EmplacedKord_SPP` | `nsv` | `client` | "NSV"; HUD texture `VehicleWeapons/nsv` inherited from `BP_EmplacedKord` |
| `Kord_BTR-D` | `nsv` | `client` | "Kord"; HUD texture `VehicleWeapons/nsv` inherited from `BP_Kord_Tigr` |
| `PKM_BTR-D` | `nsv` | `client` | "PKM" (fires `Projectile_7_62mm`); `BP_PKM_BTR-D` sets no texture and its parent is `BP_Kord_Tigr` (`hud_texture_source` `parent:BP_Kord_Tigr` in `weapons.tsv` of the data export), so the HUD texture `VehicleWeapons/nsv` is inherited from the Kord mount and the game itself draws the NSV art for this PKM. The icon shows an NSV, not a PKM; the rule that the game's own HUD texture decides keeps it, as it keeps `pkp` for `PKM_RHIB_Weapon` and `PKM_DoorGun` |
| `Arbalet_Kord`, `EmplacedKord`, `Kord_Kozak`, `Kord_Tigr`, `NSV_RHIB_Weapon` | `nsv` | `client` | "Arbalet Kord", "NSV", "Kord"; HUD texture `VehicleWeapons/nsv` set by the class itself |
| `Cupola_Dshk_MIL` | `nsvt` | `client` | "DshK"; HUD texture `VehicleWeapons/nsvt` inherited from `BP_Cupola_Dshk` |
| `Kord_Cupola_Weapon_Desert` | `nsvt` | `client` | "NSVT"; HUD texture `VehicleWeapons/nsvt` inherited from `BP_Kord_Cupola_Weapon` |
| `T72A_Kord_Cupola_Weapon` | `nsvt` | `client` | "NSVT"; HUD texture `VehicleWeapons/nsvt` inherited from `BP_T72S_Kord_Cupola_Weapon` |
| `T90A_Kord_Cupola_Weapon_Desert` | `nsvt` | `client` | "NSVT"; HUD texture `VehicleWeapons/nsvt` inherited from `BP_T90A_Kord_Cupola_Weapon` |
| `Cupola_Dshk`, `Kord_Cupola_Weapon`, `Kord_Cupola_Weapon_T64BM2`, `MTLB_NSV`, `T72S_Kord_Cupola_Weapon`, `T90A_Kord_Cupola_Weapon` | `nsvt` | `client` | "DshK", "NSVT"; HUD texture `VehicleWeapons/nsvt` set by the class itself |
| `BMD1M_2A28_Frag` | `og7v_frag` | `client` | "OG-15V Fragmentation"; HUD texture `VehicleWeapons/og7v_frag` inherited from `BP_BMP1_2A28_Frag` |
| `BMP1_2A28_Frag`, `EmplacedSPG9_Frag`, `EmplacedSPG9_FragScope`, `SPG9_Frag`, `Technical_BMP1_2A28_Frag` | `og7v_frag` | `client` | "OG-15V Fragmentation", "SPG-9 OG-9V Fragmentation"; HUD texture `VehicleWeapons/og7v_frag` set by the class itself |
| `SPG9_og9v_Frag_Proj2` | `og7v_frag` | `launcher` | every blueprint that fires the round (`BP_BMD1M_2A28_Frag`, `BP_BMP1_2A28_Frag`, `BP_EmplacedSPG9_Frag`, `BP_EmplacedSPG9_FragScope`, `BP_SPG9_Frag`, `BP_Technical_BMP1_2A28_Frag`) names HUD texture `VehicleWeapons/og7v_frag`; display names "OG-15V Fragmentation", "SPG-9 OG-9V Fragmentation" |
| `PF-98_HE_2mags` | `pf98_he` | `client` | "PF98 (DZY-98 HE)"; HUD texture `Art/Items/PF-98/pf98_he` inherited from `BP_PF-98_HE` |
| `PF-98_HE_Proj` | `pf98_he` | `launcher` | every blueprint that fires the round (`BP_PF-98_HE`) names HUD texture `Art/Items/PF-98/pf98_he`; display names "PF98 (DZY-98 HE)" |
| `PF-98_Tandem_2mags` | `pf98_heat` | `client` | "PF98 (DZP-98 Tandem)"; HUD texture `Art/Items/PF-98/pf98_heat` inherited from `BP_PF-98_Tandem` |
| `PF-98_Tandem` | `pf98_heat` | `client` | "PF98 (DZP-98 Tandem)"; HUD texture `Art/Items/PF-98/pf98_heat` set by the class itself |
| `PF-98_Tandem_Proj` | `pf98_heat` | `launcher` | every blueprint that fires the round (`BP_PF-98_Tandem`) names HUD texture `Art/Items/PF-98/pf98_heat`; display names "PF98 (DZP-98 Tandem)" |
| `BMD1M_2A28_HEAT` | `pg7v_heat` | `client` | "PG-15V High Explosive Anti-Tank"; HUD texture `VehicleWeapons/pg7v_heat` inherited from `BP_BMP1_2A28_HEAT` |
| `EmplacedSPG9Scope` | `pg7v_heat` | `client` | "SPG-9 PG-9V HEAT"; HUD texture `VehicleWeapons/pg7v_heat` inherited from `BP_EmplacedSPG9` |
| `BMP1_2A28_HEAT`, `EmplacedSPG9`, `SPG9`, `Technical_BMP1_2A28_HEAT` | `pg7v_heat` | `client` | "PG-15V High Explosive Anti-Tank", "SPG-9 PG-9V HEAT"; HUD texture `VehicleWeapons/pg7v_heat` set by the class itself |
| `SPG9_pg9v_Heat_Proj2` | `pg7v_heat` | `launcher` | every blueprint that fires the round (`BP_BMD1M_2A28_HEAT`, `BP_BMP1_2A28_HEAT`, `BP_EmplacedSPG9`, `BP_SPG9`, `BP_Technical_BMP1_2A28_HEAT`) names HUD texture `VehicleWeapons/pg7v_heat`; display names "PG-15V High Explosive Anti-Tank", "SPG-9 PG-9V HEAT" |
| `Smartphone_FPV` | `phonedetonator` | `client` | "Drone Controller"; HUD texture `Equipment/phonedetonator` set by the class itself |
| `PKM_1P29_Tracer` | `pkm_1p29` | `client` | "PKM + 1p29 + Tracer"; HUD texture `MachineGuns/pkm_1p29` inherited from `BP_PKM_1P29` |
| `PKM_M150_Tracer` | `pkm_M150` | `client` | "PKM + TA31 + Tracer"; HUD texture `MachineGuns/pkm_M150` inherited from `BP_PKM_M150` |
| `PKM_DoorGun`, `PKM_RHIB_Weapon`, `PKP_DoorGun`, `PKP_RHIB_Weapon` | `pkp` | `client` | "PKM", "PKP"; HUD texture `MachineGuns/pkp` set by the class itself |
| `QBU-191_DMR_Parent` | `QBU191` | `client` | "QBU-191"; HUD texture `Art/Items/QBU-191/Textures/T_QBU191` set by the class itself |
| `QBU-191_DMR_Optic_QMK-191` | `QBU191_QMK191` | `client` | "QBU-191 + QMK-191"; HUD texture `Art/Items/QBU-191/Textures/T_QBU191_QMK191` set by the class itself |
| `QBU-191_DMR_Optic_QMK-191_Suppressor` | `QBU191_QMK191_Suppressor` | `client` | "QBU-191 + QMK-191 + Suppressor"; HUD texture `Art/Items/QBU-191/Textures/T_QBU191_QMK191_Suppressor` set by the class itself |
| `QBU-88_Optic`, `QBU-88_Parent` | `qbu88` | `client` | "QBU-88", "QBU88"; HUD texture `Art/Items/QBU-88/qbu88` set by the class itself |
| `QBU-88_Ironsights` | `qbu88_irons` | `client` | "QBU88"; HUD texture `Art/Items/QBU-88/qbu88_irons` set by the class itself |
| `QBZ191_IronSights` | `QBZ191` | `client` | "QBZ-191"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191` inherited from `BP_QBZ191_Parent` |
| `QBZ191_Parent` | `QBZ191` | `client` | "QBZ-191"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191` set by the class itself |
| `QBZ191_IronSights_Grippod` | `QBZ191_Grippod` | `client` | "QBZ-191 + Grip Pod"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191_Grippod` set by the class itself |
| `QBZ191_Holo_Grippod` | `QBZ191_Grippod_Holo` | `client` | "QBZ-191 + Grip Pod + Holo Sight"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_Holo` set by the class itself |
| `QBZ191_Holo_Grippod_Suppressor` | `QBZ191_Grippod_Holo_Suppressor` | `client` | "QBZ-191 + Grip Pod + Holo + Suppressor"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_Holo_Suppressor` set by the class itself |
| `QBZ191_Optic_QMK171A_Grippod` | `QBZ191_Grippod_QMK171A` | `client` | "QBZ-191 + Grip Pod + QMK-171A"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_QMK171A` set by the class itself |
| `QBZ191_Optic_QMK171A_Grippod_Suppressor` | `QBZ191_Grippod_QMK171A_Suppressor` | `client` | "QBZ-191 + Grip Pod + QMK-171A + Suppressor"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_QMK171A_Suppressor` set by the class itself |
| `QBZ191_IronSights_Grippod_Suppressor` | `QBZ191_Grippod_Suppressor` | `client` | "QBZ-191 + Grip Pod + Suppressor"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_Suppressor` set by the class itself |
| `QBZ191_Optic_QMK171A` | `QBZ191_QMK171A` | `client` | "QBZ-191 + QMK-171A"; HUD texture `Art/Items/QBZ-191/Textures/T_QBZ191_QMK171A` set by the class itself |
| `QBZ192_IronSights`, `QBZ192_IronSights_4mags` | `QBZ192` | `client` | "QBZ-192"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192` inherited from `BP_QBZ192_Parent` |
| `QBZ192_Parent` | `QBZ192` | `client` | "QBZ-192"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192` set by the class itself |
| `QBZ192_IronSights_Grippod_4mags` | `QBZ192_Grippod` | `client` | "QBZ-192 + Grip Pod"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192_Grippod` inherited from `BP_QBZ192_IronSights_Grippod` |
| `QBZ192_IronSights_Grippod` | `QBZ192_Grippod` | `client` | "QBZ-192 + Grip Pod"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192_Grippod` set by the class itself |
| `QBZ192_Holo_Grippod` | `QBZ192_Grippod_Holo` | `client` | "QBZ-192 + Grip Pod + Holo Sight"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_Holo` set by the class itself |
| `QBZ192_Holo_Grippod_Suppressor` | `QBZ192_Grippod_Holo_Suppressor` | `client` | "QBZ-192 + Grip Pod + Holo Sight + Suppressor"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_Holo_Suppressor` set by the class itself |
| `QBZ192_Optic_QMK171A_Grippod` | `QBZ192_Grippod_QMK171A` | `client` | "QBZ-192 + Grip Pod + QMK-171A"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_QMK171A` set by the class itself |
| `QBZ192_Optic_QMK171A_Grippod_Suppressor` | `QBZ192_Grippod_QMK171A_Suppressor` | `client` | "QBZ-192 + Grip Pod + QMK-171A + Suppressor"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_QMK171A_Suppressor` set by the class itself |
| `QBZ192_IronSights_Grippod_Suppressor` | `QBZ192_Grippod_Suppressor` | `client` | "QBZ-192 + Grip Pod + Suppressor"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_Suppressor` set by the class itself |
| `QBZ192_Optic_QMK171A` | `QBZ192_QMK171A` | `client` | "QBZ-192 + QMK-171A"; HUD texture `Art/Items/QBZ-192/Textures/T_QBZ192_QMK171A` set by the class itself |
| `QBZ95-1_1mag`, `QBZ95-1_Tracer` | `qbz95-1` | `client` | "QBZ95-1"; HUD texture `Art/Items/QBZ-95-1/T_qbz95-1` inherited from `BP_QBZ95-1` |
| `QBZ95-1_Holo_4Mags`, `QBZ95-1_Holo_Tracer` | `qbz95-1_holo` | `client` | "QBZ95-1 + Holo Sight"; HUD texture `Art/Items/QBZ-95-1/T_qbz95-1_holo` inherited from `BP_QBZ95-1_Holo` |
| `QBZ95-1_QLG-10_Rifle` | `qbz95-1_qlg10` | `client` | "QBZ95-1 QLG-10"; HUD texture `Art/Items/QBZ-95-1_QLG-10/T_qbz95-1_qlg10` set by the class itself |
| `QBZ95-1_QLG-10_Rifle_Optic` | `qbz95-1_qlg10_yma600` | `client` | "QBZ95-1 QLG-10 + YMA600"; HUD texture `Art/Items/QBZ-95-1_QLG-10/T_qbz95-1_qlg10_yma600` set by the class itself |
| `QBZ95-1_Optic_Tracer` | `qbz95-1_yma600` | `client` | "QBZ95-1 + YMA600"; HUD texture `Art/Items/QBZ-95-1/qbz95-1_yma600` inherited from `BP_QBZ95-1_Optic` |
| `QBZ95-1_Optic` | `qbz95-1_yma600` | `client` | "QBZ95-1 + YMA600"; HUD texture `Art/Items/QBZ-95-1/qbz95-1_yma600` set by the class itself |
| `QBZ95B-1_2Mag`, `QBZ95B-1_4Mag` | `qbz95b-1` | `client` | "QBZ95B-1"; HUD texture `Art/Items/QBZ-95B-1/T_qbz95b-1` set by the class itself |
| `QCW05_IronSights`, `QCW05_IronSights_3mags` | `QCW05` | `client` | "QCW-05"; HUD texture `Art/Items/QCW-05/Textures/QCW05` inherited from `BP_QCW05_Parent` |
| `QCW05_Parent` | `QCW05` | `client` | "QCW-05"; HUD texture `Art/Items/QCW-05/Textures/QCW05` set by the class itself |
| `QCW05_Holo_3mags` | `QCW05_Holo` | `client` | "QCW-05 + Holo Sight"; HUD texture `Art/Items/QCW-05/Textures/QCW05_Holo` inherited from `BP_QCW05_Holo` |
| `QCW05_Holo_Suppressor` | `QCW05_Holo_Suppressed` | `client` | "QCW-05 + Holo Sight + Suppressor"; HUD texture `Art/Items/QCW-05/Textures/QCW05_Holo_Suppressed` set by the class itself |
| `QCW05_IronSights_Suppressor` | `QCW05_Suppressed` | `client` | "QCW-05 Suppressed"; HUD texture `Art/Items/QCW-05/Textures/QCW05_Suppressed` set by the class itself |
| `QJB201_IronSights` | `QJB201_Box` | `client` | "QJB-201"; HUD texture `Art/Items/QJB201/Textures/QJB201_Box` inherited from `BP_QJB201_Parent` |
| `QJB201_Parent` | `QJB201_Box` | `client` | "QJB-201"; HUD texture `Art/Items/QJB201/Textures/QJB201_Box` set by the class itself |
| `QJB201_Optic` | `QJB201_Box_Optic` | `client` | "QJB-201 + QMK-204"; HUD texture `Art/Items/QJB201/Textures/QJB201_Box_Optic` set by the class itself |
| `QJB95-1_LSW` | `qjb95-1` | `client` | "QJB95-1"; HUD texture `Art/Items/QJB-95-1_LSW/T_qjb95-1` set by the class itself |
| `QJB95-1_LSW_Optic` | `qjb95-1_yma600` | `client` | "QJB95-1 + YMA600"; HUD texture `Art/Items/QJB-95-1_LSW/T_qjb95-1_yma600` set by the class itself |
| `QJY-201_IronSights` | `QJY201` | `client` | "QJY-201"; HUD texture `Art/Items/QJY201/Textures/QJY201` inherited from `BP_QJY-201_Parent` |
| `QJY-201_Parent` | `QJY201` | `client` | "QJY-201"; HUD texture `Art/Items/QJY201/Textures/QJY201` set by the class itself |
| `QJY-201_Optics` | `QJY201_Optic` | `client` | "QJY-201 + QMK-203"; HUD texture `Art/Items/QJY201/Textures/QJY201_Optic` set by the class itself |
| `QJY88_CSK131_Weapon`, `QJY88_CTM131`, `QJY88_RHIB_Weapon` | `qjy88` | `client` | "QJY88"; HUD texture `Art/Items/QJY-88/qjy88` set by the class itself |
| `QJY-88_Optic` | `qjy88_scope` | `client` | "QJY-88 + YMA95"; HUD texture `Art/Items/QJY-88/qjy88_scope` set by the class itself |
| `Cupola_QJZ89_Naval` | `qjz89` | `client` | "QJZ-89"; HUD texture `Vehicles/Emplaced_QJZ-89/qjz89` inherited from `BP_Cupola_QJZ89` |
| `EmplacedQJZ-89_Scope` | `qjz89` | `client` | "QJZ-89"; HUD texture `Vehicles/Emplaced_QJZ-89/qjz89` inherited from `BP_EmplacedQJZ-89` |
| `QJZ89_Weapon_Lynx8x8` | `qjz89` | `client` | "QJZ89"; HUD texture `Vehicles/Emplaced_QJZ-89/qjz89` inherited from `BP_QJZ89_CSK131` |
| `QJZ89_RWS_Desert`, `QJZ89_RWS_Naval` | `qjz89` | `client` | "QJC-88 RWS"; HUD texture `Vehicles/Emplaced_QJZ-89/qjz89` inherited from `BP_QJZ89_RWS` |
| `ZSD_QJZ89_Desert` | `qjz89` | `client` | "QJZ-89"; HUD texture `Vehicles/Emplaced_QJZ-89/qjz89` inherited from `BP_ZSD_QJZ89` |
| `Cupola_QJZ89`, `EmplacedQJZ-89`, `QJZ-89_RHIB_Weapon`, `QJZ89_CSK131`, `QJZ89_CTM131`, `QJZ89_RWS`, `ZSD_QJZ89` | `qjz89` | `client` | "QJZ-89", "QJZ89", "QJC-88 RWS"; HUD texture `Vehicles/Emplaced_QJZ-89/qjz89` set by the class itself |
| `QBZ95-1_QLG-10_Optic_UGL_Smoke_Blue`, `QBZ95-1_QLG-10_UGL_Smoke_Blue` | `qlg10_bluesmoke` | `client` | "QLG-10 Smoke (Blue)"; HUD texture `Art/Items/QBZ-95-1_QLG-10/qlg10_bluesmoke` set by the class itself |
| `QBZ95-1_QLG-10_Optic_UGL_HE`, `QBZ95-1_QLG-10_Optic_UGL_Parent`, `QBZ95-1_QLG-10_UGL_HE` | `qlg10_gl` | `client` | "QLG-10 High Explosive"; HUD texture `Art/Items/QBZ-95-1_QLG-10/qlg10_gl` inherited from `BP_QBZ95-1_QLG-10_UGL_Parent` |
| `QBZ95-1_QLG-10_UGL_Parent` | `qlg10_gl` | `client` | "QLG-10 High Explosive"; HUD texture `Art/Items/QBZ-95-1_QLG-10/qlg10_gl` set by the class itself |
| `QBZ95-1_QLG-10_Optic_UGL_Smoke_Red`, `QBZ95-1_QLG-10_UGL_Smoke_Red` | `qlg10_redsmoke` | `client` | "QLG-10 Smoke (Red)"; HUD texture `Art/Items/QBZ-95-1_QLG-10/qlg10_redsmoke` set by the class itself |
| `QBZ95-1_QLG-10_Optic_UGL_Smoke`, `QBZ95-1_QLG-10_UGL_Smoke` | `qlg10_whitesmoke` | `client` | "QLG-10 Smoke (White)"; HUD texture `Art/Items/QBZ-95-1_QLG-10/qlg10_whitesmoke` set by the class itself |
| `QLZ87_AGL_HEDP_IronSights` | `QLZ87_HE` | `client` | "QLZ-87 AGL High Explosive Dual Purpose"; HUD texture `Art/Items/QLZ-87/Textures/T_QLZ87_HE` inherited from `BP_QLZ-87_AGL_Parent` |
| `QLZ-87_AGL_Parent` | `QLZ87_HE` | `client` | "QLZ-87 AGL High Explosive Dual Purpose"; HUD texture `Art/Items/QLZ-87/Textures/T_QLZ87_HE` set by the class itself |
| `QLZ87_AGL_HEDP_Optic` | `QLZ87_Optic_HE` | `client` | "QLZ-87 AGL High Explosive Dual Purpose + YMA-87-35"; HUD texture `Art/Items/QLZ-87/Textures/T_QLZ87_Optic_HE` set by the class itself |
| `QLZ87_Weapon_Lynx8x8`, `QLZ87_Weapon_WZ551`, `QLZ87_Weapon_ZBL08` | `QLZ87_Vehicle_Optic_HE` | `client` | "QLZ-87 Automatic Grenade Launcher - HEDP"; HUD texture `Art/Items/QLZ-87/Textures/T_QLZ87_Vehicle_Optic_HE` inherited from `BP_QLZ87_OpenTurret_Weapon` |
| `QLZ87_OpenTurret_Weapon`, `QLZ87_Weapon` | `QLZ87_Vehicle_Optic_HE` | `client` | "QLZ-87 Automatic Grenade Launcher - HEDP"; HUD texture `Art/Items/QLZ-87/Textures/T_QLZ87_Vehicle_Optic_HE` set by the class itself |
| `EquippableRallyPoint_ADF`, `EquippableRallyPoint_AFU1`, `EquippableRallyPoint_BAF`, `EquippableRallyPoint_CAF`, `EquippableRallyPoint_GFI`, `EquippableRallyPoint_IMF`, `EquippableRallyPoint_MEI`, `EquippableRallyPoint_PLA`, `EquippableRallyPoint_RGF`, `EquippableRallyPoint_TLF`, `EquippableRallyPoint_USA`, `EquippableRallyPoint_USMC_Woodland`, `EquippableRallyPoint_WPMC`, `EquippableRallyPoint_WPMC_Cheap` | `rallypoint` | `client` | "Rally Point"; HUD texture `Equipment/rallypoint` inherited from `BP_EquippableRallyPoint` |
| `EquippableRallyPoint` | `rallypoint` | `client` | "Rally Point"; HUD texture `Equipment/rallypoint` set by the class itself |
| `Infantry_Razorwire` | `razorwire` | `client` | "Razor Wire"; HUD texture `Equipment/razorwire` set by the class itself |
| `RGD5Frag_Brown` | `rgd5` | `client` | "RGD-5 Fragmentation"; HUD texture `Grenades/rgd5` inherited from `BP_RGD5Frag` |
| `RGD5Frag` | `rgd5` | `client` | "RGD-5 Fragmentation"; HUD texture `Grenades/rgd5` set by the class itself |
| `RGOFrag_Brown`, `RGOFrag_Green` | `rgo` | `client` | "RGO Impact Fragmentation"; HUD texture `Art/Items/RGO/Textures/rgo` set by the class itself |
| `Deployable_Rock` | `rockdecoy` | `client` | placed by `BP_Decoy_Rock`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/rockdecoy` of that item |
| `Decoy_Rock` | `rockdecoy` | `client` | "Decoy Rock"; HUD texture `Equipment/rockdecoy` set by the class itself |
| `RPG26_2mags` | `rpg26` | `client` | "RPG-26"; HUD texture `RocketLaunchers/rpg26` inherited from `BP_RPG26` |
| `RPG26_Rocket_Proj2` | `rpg26` | `launcher` | every blueprint that fires the round (`BP_RPG26`) names HUD texture `RocketLaunchers/rpg26`; display names "RPG-26" |
| `RPG28_2mags` | `rpg28` | `client` | "RPG-28"; HUD texture `RocketLaunchers/rpg28` inherited from `BP_RPG28` |
| `RPG28_Tandem_Proj` | `rpg28` | `launcher` | every blueprint that fires the round (`BP_RPG28`) names HUD texture `RocketLaunchers/rpg28`; display names "RPG-28" |
| `RPG29_Tandem_Heat_Proj2` | `rpg29` | `launcher` | every blueprint that fires the round (`BP_RPG29`) names HUD texture `RocketLaunchers/rpg29`; display names "RPG-29 (PG-29V Tandem)" |
| `RPG29_Optic` | `rpg29_1p38` | `client` | "RPG-29 (PG-29V Tandem)"; HUD texture `RocketLaunchers/rpg29_1p38` set by the class itself |
| `RPG7_Parent`, `RPG7V2_Parent_NewVer` | `rpg7` | `client` | "RPG-7"; HUD texture `RocketLaunchers/rpg7` inherited from `BP_GenericRocketLauncher`; accepted because the texture name is part of the class name |
| `RPG7_Frag_3Mag`, `RPG7_Frag_3Mag_Founders`, `RPG7_Frag_5Mag`, `RPG7_Frag_Founders` | `rpg7frag` | `client` | "RPG-7 (OG-7V Fragmentation)", "RPG-7 Fragmentation"; HUD texture `RocketLaunchers/rpg7frag` inherited from `BP_RPG7_Frag` |
| `RPG7_Frag_2Mag_Founders` | `rpg7frag` | `client` | "RPG-7 (OG-7V Fragmentation)"; HUD texture `RocketLaunchers/rpg7frag` inherited from `BP_RPG7_Frag_2Mag` |
| `RPG7V2_Frag_2Mag`, `RPG7V2_Frag_3Mag` | `rpg7frag` | `client` | "RPG-7v2 (OG-7V Fragmentation)"; HUD texture `RocketLaunchers/rpg7frag` inherited from `BP_RPG7V2_Frag` |
| `RPG7_Frag_2Mag`, `RPG7V2_Frag` | `rpg7frag` | `client` | "RPG-7 (OG-7V Fragmentation)", "RPG-7v2 (OG-7V Fragmentation)"; HUD texture `RocketLaunchers/rpg7frag` set by the class itself |
| `RPG7_Heat_2Mag`, `RPG7_Heat_2mag_Founders`, `RPG7_Heat_Founders` | `rpg7heat` | `client` | "RPG-7 (PG-7VL HEAT)"; HUD texture `RocketLaunchers/rpg7heat` inherited from `BP_RPG7_Heat` |
| `RPG7V2_HEAT-PG7VL` | `rpg7heat` | `client` | "RPG-7v2 (PG-7VL HEAT)"; HUD texture `RocketLaunchers/rpg7heat` set by the class itself |
| `RPG7_Tandem_Founders` | `rpg7tandem` | `client` | "RPG-7 (PG-7VR Tandem)"; HUD texture `RocketLaunchers/rpg7tandem` inherited from `BP_RPG7_Tandem` |
| `RPG7_Tandem_2Mag`, `RPG7V2_Tandem_2mag` | `rpg7tandem` | `client` | "RPG-7 (PG-7VR Tandem)", "RPG-7V2 (PG-7VR Tandem)"; HUD texture `RocketLaunchers/rpg7tandem` set by the class itself |
| `RPG7_Thermo_Founders` | `rpg7thermo` | `client` | "RPG-7 Thermobaric"; HUD texture `RocketLaunchers/rpg7thermo` inherited from `BP_RPG7_Thermo` |
| `RPG7V1_Frag_2Mag`, `RPG7V1_Frag_3Mag`, `RPG7V2_Frag_2mag_Founders`, `RPG7V2_Frag_Founders` | `rpg7v2frag_tex` | `client` | "RPG-7V1 (OG-7V Fragmentation)"; HUD texture `RocketLaunchers/rpg7v2frag` inherited from `BP_RPG7V1_Frag` |
| `RPG7V1_Frag` | `rpg7v2frag_tex` | `client` | "RPG-7V1 (OG-7V Fragmentation)"; HUD texture `RocketLaunchers/rpg7v2frag` set by the class itself |
| `RPG7V1_Heat`, `RPG7V1_Heat_2Mag`, `RPG7V2_Heat_2mag_Founders`, `RPG7V2_Heat_Founders` | `rpg7v2heat` | `client` | "RPG-7V1 (PG-7VL HEAT)"; HUD texture `RocketLaunchers/rpg7v2heat` inherited from `BP_RPG7V1_Parent` |
| `RPG7V1_Parent` | `rpg7v2heat` | `client` | "RPG-7V2"; HUD texture `RocketLaunchers/rpg7v2heat` set by the class itself |
| `RPG7V1_Tandem_2Mag`, `RPG7V2_Tandem_2mag_Founders`, `RPG7V2_Tandem_Founders` | `rpg7v2tandem` | `client` | "RPG-7V1 (PG-7VR Tandem)"; HUD texture `RocketLaunchers/rpg7v2tandem` inherited from `BP_RPG7V1_Tandem` |
| `RPG7V1_Tandem` | `rpg7v2tandem` | `client` | "RPG-7V1 (PG-7VR Tandem)"; HUD texture `RocketLaunchers/rpg7v2tandem` set by the class itself |
| `RPG7V2_Thermo_Founders` | `rpg7v2thermo` | `client` | "RPG-7V1 (TBG-7V Thermobaric)"; HUD texture `RocketLaunchers/rpg7v2thermo` inherited from `BP_RPG7V1_Thermo` |
| `RPG7V1_Thermo` | `rpg7v2thermo` | `client` | "RPG-7V1 (TBG-7V Thermobaric)"; HUD texture `RocketLaunchers/rpg7v2thermo` set by the class itself |
| `RPK74_Pro` | `rpk74` | `client` | "RPK-74"; HUD texture `MachineGuns/rpk74` inherited from `BP_RPK74` |
| `RPK74_M150_Pro` | `rpk74_m150` | `client` | "RPK-74 + TA31"; HUD texture `MachineGuns/rpk74_m150` set by the class itself |
| `RPK74_OKP7_Pro` | `rpk74_okp7` | `client` | "RPK-74 + OKP-7"; HUD texture `MachineGuns/rpk74_okp7` inherited from `BP_RPK74_OKP7` |
| `Russian_Baigish_Binoculars` | `russianbinoculars` | `client` | "Field Binoculars"; HUD texture `Equipment/russianbinoculars` set by the class itself |
| `BM21Grad_Weapon_AFU_Kraz`, `BM21Grad_Weapon_IMF` | `s5rocket` | `client` | "9M22U 122mm Rocket"; HUD texture `VehicleWeapons/s5rocket` inherited from `BP_BM21Grad_Weapon_MEI` |
| `BM21Grad_Weapon_MEI`, `BRDM2_GFI_UB32`, `EmplacedUB32`, `KPVT_UB32`, `UB32` | `s5rocket` | `client` | "9M22U 122mm Rocket", "S5 Rockets", "UB-32 S5 Rockets"; HUD texture `VehicleWeapons/s5rocket` set by the class itself |
| `BM21_Rocket_Proj2`, `S5_Proj2` | `s5rocket` | `launcher` | every blueprint that fires the round (`BP_BM21Grad_Weapon_AFU_Kraz`, `BP_BM21Grad_Weapon_IMF`, `BP_BM21Grad_Weapon_MEI`, `BP_BRDM2_GFI_UB32`, `BP_EmplacedUB32`, `BP_KPVT_UB32`, `BP_UB32`) names HUD texture `VehicleWeapons/s5rocket`; display names "9M22U 122mm Rocket", "S5 Rockets", "UB-32 S5 Rockets" |
| `Infantry_Sandbag_PLA` | `sandbagwall` | `client` | "Sandbags"; HUD texture `Equipment/sandbagwall` inherited from `BP_Infantry_Sandbag` |
| `InfantrySandbags`, `InfantrySandbags_GFI` | `sandbagwall` | `client` | placed by `BP_Infantry_Sandbag`, `BP_Infantry_Sandbag_PLA`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/sandbagwall` of that item |
| `Infantry_Sandbag` | `sandbagwall` | `client` | "Sandbags"; HUD texture `Equipment/sandbagwall` set by the class itself |
| `SOR109T_4mag` | `sar109t` | `client` | "SOR-109T"; HUD texture `SubmachineGuns/T_sar109t` inherited from `BP_SOR109T` |
| `SOR109T` | `sar109t` | `client` | "SOR-109T"; HUD texture `SubmachineGuns/T_sar109t` set by the class itself |
| `SOR109T_HNA_4mag` | `sar109t_hna` | `client` | "SOR-109T + HNA"; HUD texture `SubmachineGuns/T_sar109t_hna` inherited from `BP_SOR109T_HNA` |
| `SOR109T_HNA` | `sar109t_hna` | `client` | "SOR-109T + HNA"; HUD texture `SubmachineGuns/T_sar109t_hna` set by the class itself |
| `SOR9` | `sar9` | `client` | "SOR-9"; HUD texture `Pistols/T_sar9` set by the class itself |
| `SKS_Optic_Bayonet` | `sks_bayonet` | `client` | "SKS Bayonet"; HUD texture `Melee/sks_bayonet` inherited from `BP_SKS_Bayonet` |
| `SKS_Optic_6Mags` | `sks_pu` | `client` | "SKS + PU"; HUD texture `Rifles/sks_pu` inherited from `BP_SKS_Optic` |
| `SKS_Optic` | `sks_pu` | `client` | "SKS + PU"; HUD texture `Rifles/sks_pu` set by the class itself |
| `EF88_SL40_UGL_HE` | `sl40_gl` | `client` | "SL40 High Explosive"; HUD texture `GrenadeLaunchers/T_sl40_gl` inherited from `BP_EF88_SL40_UGL_Parent` |
| `EF88_SL40_UGL_Parent` | `sl40_gl` | `client` | "SL40"; HUD texture `GrenadeLaunchers/T_sl40_gl` set by the class itself |
| `EF88_SL40_UGL_Smoke_Blue` | `sl40_gl_bluesmoke` | `client` | "SL40 Smoke (Blue)"; HUD texture `GrenadeLaunchers/T_sl40_gl_bluesmoke` set by the class itself |
| `EF88_SL40_UGL_Smoke_Red` | `sl40_gl_redsmoke` | `client` | "SL40 Smoke (Red)"; HUD texture `GrenadeLaunchers/T_sl40_gl_redsmoke` set by the class itself |
| `EF88_SL40_UGL_Smoke` | `sl40_gl_whitesmoke` | `client` | "SL40 Smoke (White)"; HUD texture `GrenadeLaunchers/T_sl40_gl_whitesmoke` set by the class itself |
| `SMAW_HEAT_2mags` | `smaw_heat` | `client` | "Mk 153 SMAW (Mk 3 HEDM)"; HUD texture `RocketLaunchers/smaw_heat` inherited from `BP_SMAW_HEAT` |
| `Projectile_SMAW_SpottingRifle` | `smaw_spottingrifle` | `launcher` | every blueprint that fires the round (`BP_SMAW_SpottingRifle`) names HUD texture `RocketLaunchers/smaw_spottingrifle`; display names "Mk 153 SMAW (Spotting Rifle)" |
| `SMAW_Tandem_2mags` | `smaw_tandem` | `client` | "Mk 153 SMAW (Mk 6 HEAA)"; HUD texture `RocketLaunchers/smaw_tandem` inherited from `BP_SMAW_Tandem` |
| `SMAW_Tandem_Heat_Proj2` | `smaw_tandem` | `launcher` | every blueprint that fires the round (`BP_SMAW_Tandem`) names HUD texture `RocketLaunchers/smaw_tandem`; display names "Mk 153 SMAW (Mk 6 HEAA)" |
| `SOCP_Knife_ADF` | `SOCP_Knife` | `client` | "SOCP Knife"; HUD texture `Melee/T_SOCP_Knife` set by the class itself |
| `PLA_Binoculars`, `Soviet_Binoculars` | `sovietbinocs` | `client` | "Type 95 Field Binoculars", "Field Binoculars"; HUD texture `Equipment/sovietbinocs` set by the class itself |
| `StugnaP_Laptop_AFU` | `Stugna_Laptop` | `client` | placed by `BP_StugnaLaptop_Equipable`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/Stugna_Laptop` of that item |
| `StugnaLaptop_Equipable` | `Stugna_Laptop` | `client` | "Stugna-P PDU-215 Control Unit"; HUD texture `Equipment/Stugna_Laptop` set by the class itself |
| `SV98` | `sv98m` | `client` | "SV-98"; HUD texture `Rifles/T_sv98m` set by the class itself |
| `SVDS_Optic` | `svd` | `client` | "SVDM"; HUD texture `Rifles/svd` inherited from `BP_SVD_Optic` |
| `SVD_Optic` | `svd` | `client` | "SVD"; HUD texture `Rifles/svd` set by the class itself |
| `SVDM_Optic_Desert` | `SVDM` | `client` | "SVDM"; HUD texture `Art/Items/SVDM/T_SVDM` inherited from `BP_SVDM_Optic` |
| `SVDM_Optic` | `SVDM` | `client` | "SVDM"; HUD texture `Art/Items/SVDM/T_SVDM` set by the class itself |
| `SZ1_Explosive_Timed` | `sz1_explosive` | `client` | "SZ-1 Explosive (30s Fuse)"; HUD texture `Equipment/sz1_explosive` inherited from `BP_SZ1_Explosive` |
| `Deployable_SZ1_Explosives`, `Deployable_SZ1_Explosives_Timed` | `sz1_explosive` | `client` | placed by `BP_SZ1_Explosive`, `BP_SZ1_Explosive_Timed`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/sz1_explosive` of that item |
| `2A45_Frag` | `tank_frag` | `client` | "3OF82 125mm Fragmentation"; HUD texture `VehicleWeapons/tank_frag` inherited from `BP_2A46_Frag` |
| `2A46_T72A_Frag` | `tank_frag` | `client` | "3OF26 125mm Fragmentation"; HUD texture `VehicleWeapons/tank_frag` inherited from `BP_2A46_T72S_Frag` |
| `2A20_Frag`, `2A46_Frag`, `2A46_T72S_Frag`, `2A46M_Frag`, `BMD4M_2A70_HEFrag`, `BMP3M_2A70_HEFrag`, `KBA3_Frag`, `M68A2_Canister`, `MG253_Frag`, `MG253_Frag_WPMC`, `ZBD04A_2A70_HEFrag`, `ZiS3_Weapon_Frag`, `ZPT-98_HE`, `ZTD05_ZPL-98A_Frag` | `tank_frag` | `client` | "OF-11 115mm Fragmentation", "3OF82 125mm Fragmentation", "OF26 125mm Fragmentation"; HUD texture `VehicleWeapons/tank_frag` set by the class itself |
| `Projectile_100mm_Frag`, `Projectile_125mm_Frag`, `Projectile_76mm_Frag` | `tank_frag` | `launcher` | every blueprint that fires the round (`BP_2A20_Frag`, `BP_2A46M_Frag`, `BP_2A46_Frag`, `BP_2A46_T72A_Frag`, `BP_2A46_T72S_Frag`, `BP_BMD4M_2A70_HEFrag`, `BP_BMP3M_2A70_HEFrag`, `BP_KBA3_Frag`, `BP_MG253_Frag`, `BP_MG253_Frag_WPMC`, `BP_ZBD04A_2A70_HEFrag`, `BP_ZPT-98_HE`, `BP_ZTD05_ZPL-98A_Frag`, `BP_ZiS3_Weapon_Frag`) names HUD texture `VehicleWeapons/tank_frag`; display names "3OF26 125mm Fragmentation", "3OF82 125mm Fragmentation", "3UOF19 100mm High-Explosive Fragmentation" |
| `2A45_HEAT` | `tank_heat` | `client` | "3BK29M 125mm High Explosive Anti-Tank"; HUD texture `VehicleWeapons/tank_heat` inherited from `BP_2A46_HEAT` |
| `2A46_T72A_HEAT` | `tank_heat` | `client` | "3BK18M 125mm High Explosive Anti-Tank"; HUD texture `VehicleWeapons/tank_heat` inherited from `BP_2A46_T72S_HEAT` |
| `L55_HEAT` | `tank_heat` | `client` | "DM12 120mm High Explosive Anti-Tank"; HUD texture `VehicleWeapons/tank_heat` inherited from `BP_M256A1_HEAT` |
| `2A20_HEAT`, `2A46_HEAT`, `2A46_T72S_HEAT`, `2A46M_HEAT`, `KBA3_HEAT`, `L30A1_HESH`, `M256A1_HEAT`, `M68A2_HEAT`, `M68A2_HESH`, `ZiS3_Weapon_HEAT`, `ZPT-98_HEAT`, `ZTD05_ZPL-98A_HEAT` | `tank_heat` | `client` | "BK-4M 115mm High Explosive Anti-Tank", "3BK29M 125mm High Explosive Anti-Tank", "BK18M 125mm High Explosive Anti-Tank"; HUD texture `VehicleWeapons/tank_heat` set by the class itself |
| `Projectile_115mm_HEAT`, `Projectile_120mm_HEAT`, `Projectile_125mm_HEAT`, `Projectile_76mm_HEAT` | `tank_heat` | `launcher` | every blueprint that fires the round (`BP_2A20_HEAT`, `BP_2A46M_HEAT`, `BP_2A46_HEAT`, `BP_2A46_T72A_HEAT`, `BP_2A46_T72S_HEAT`, `BP_KBA3_HEAT`, `BP_L30A1_HESH`, `BP_M256A1_HEAT`, `BP_M68A2_HEAT`, `BP_M68A2_HESH`, `BP_ZPT-98_HEAT`, `BP_ZTD05_ZPL-98A_HEAT`, `BP_ZiS3_Weapon_HEAT`) names HUD texture `VehicleWeapons/tank_heat`; display names "3BK18M 125mm High Explosive Anti-Tank", "3BK29M 125mm High Explosive Anti-Tank", "76mm High Explosive Anti-Tank" |
| `L30A1_Smoke`, `M68A2_Smoke`, `MG253_Smoke`, `ZiS3_Weapon_Smoke` | `tank_smoke` | `client` | "L34 120mm Smoke", "M416 105mm White Phosphorus", "120mm Smoke"; HUD texture `VehicleWeapons/tank_smoke` set by the class itself |
| `Projectile_120mm_Smoke`, `Projectile_76mm_Smoke` | `tank_smoke` | `launcher` | every blueprint that fires the round (`BP_L30A1_Smoke`, `BP_M68A2_Smoke`, `BP_MG253_Smoke`, `BP_ZiS3_Weapon_Smoke`) names HUD texture `VehicleWeapons/tank_smoke`; display names "120mm Smoke", "76mm Smoke", "L34 120mm Smoke" |
| `Deployable_TM62Mine` | `tm62_mine` | `client` | placed by `BP_TM62_Antitank_Mine`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/tm62_mine` of that item |
| `TM62_Antitank_Mine` | `tm62_mine` | `client` | "TM62 Anti-Tank Mine"; HUD texture `Equipment/tm62_mine` set by the class itself |
| `PLA_TNT_Explosive_Timed`, `TNT_1lb_Explosive_Timed` | `tnt_1lb_explosive` | `client` | "TNT Explosive (30s Fuse)", "TNT 1lb Explosive (30s Fuse)"; HUD texture `Equipment/tnt_1lb_explosive` inherited from `BP_TNT_1lb_Explosive` |
| `Deployable_TNT_1lb_Explosive`, `Deployable_TNT_1lb_Explosive_Timed`, `PLA_Deployable_TNT_Explosive_Timed` | `tnt_1lb_explosive` | `client` | placed by `BP_PLA_TNT_Explosive_Timed`, `BP_TNT_1lb_Explosive`, `BP_TNT_1lb_Explosive_Timed`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/tnt_1lb_explosive` of that item |
| `TNT_600g_Explosive_Timed` | `tnt_600g_explosive` | `client` | "TNT 600g Explosive (30s Fuze)"; HUD texture `Equipment/tnt_600g_explosive` inherited from `BP_TNT_600g_Explosive` |
| `Deployable_TNT_600g_Explosive`, `Deployable_TNT_600g_Explosive_Timed` | `tnt_600g_explosive` | `client` | placed by `BP_TNT_600g_Explosive`, `BP_TNT_600g_Explosive_Timed`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Equipment/tnt_600g_explosive` of that item |
| `Deployable_Type72Mine` | `type72_mine` | `client` | placed by `BP_Type72_Antitank_Mine`, whose `ItemStaticInfoClass` names this actor as its `DeployableClass`; HUD texture `Art/Items/Type72Mine/type72_mine` of that item |
| `Type72_Antitank_Mine` | `type72_mine` | `client` | "Type 72 Anti-Tank Mine"; HUD texture `Art/Items/Type72Mine/type72_mine` set by the class itself |
| `Type86p_Frag` | `type86p` | `client` | "DSS-161 Fragmentation"; HUD texture `Art/Items/Type86P_Frag/type86p` set by the class itself |
| `UAR-10_Optic` | `uar10` | `client` | "UAR-10 + Optic"; HUD texture `Art/Items/UAR-10/UI/uar10` set by the class itself |
| `UAR-10_Irons` | `uar10_iron` | `client` | "UAR-10"; HUD texture `Art/Items/UAR-10/UI/uar10_iron` set by the class itself |
| `Vz61_5mags` | `vz61` | `client` | "Vz. 61 Škorpion"; HUD texture `SubmachineGuns/T_vz61` inherited from `BP_Vz61` |
| `WJQ308_Shovel_Engineer` | `WJQ308_Shovel` | `client` | "Engineer WJQ-308 Entrenching Tool"; HUD texture `Art/Items/WJQ-308_Shovel/WJQ308_Shovel` inherited from `BP_WJQ308_Shovel` |
| `M1064A3_M121mortar`, `M1064A3_M121mortar_Airburst`, `Technical_M1937mortar`, `Technical_M252mortar` | `81mm_mortar_he` | `client-default` | "M821A1 81mm High Explosive", "M934A1 120mm High Explosive Impact", "M934A1 120mm High Explosive Near-Surface", "VO-832DU 82mm High Explosive"; HUD texture `VehicleWeapons/81mm_mortar_he` inherited from `BP_GenericVehicleMortarWeapon`: the class sets no texture, so the game draws this one for it |
| `Emplaced_F2_Milan`, `Emplaced_HJ-8ATGM`, `HJ8ATGM_CSK131`, `Kornet_Safir_Weapon` | `bgm71_tow` | `client-default` | "9M133 Kornet High Explosive Anti-Tank", "F2 MILAN High Explosive Anti-Tank", "HJ-8L High Explosive Anti-Tank", "HJ8L High Explosive Anti-Tank"; HUD texture `VehicleWeapons/bgm71_tow` inherited from `BP_GenericDeployableGuidedMissileWeapon`: the class sets no texture, so the game draws this one for it |
| `L131A1` | `glock17` | `client-default` | "L131A1 General Service Pistol"; HUD texture `Pistols/glock17` inherited from `BP_GenericPistol`: the class sets no texture, so the game draws this one for it |
| `DSF161Smoke_Parent` | `m18_smoke` | `client-default` | "DSF-161 Smoke Grenade"; HUD texture `Grenades/m18_smoke` inherited from `BP_GenericSmokeGrenade`: the class sets no texture, so the game draws this one for it |
| `AGS-17_OpenTurret_Weapon`, `AGS-17_RHIB_Weapon`, `AGS-17_Safir_Weapon`, `AGS-17_Technical_Weapon`, `AGS-17_Weapon`, `AGS-17_Weapon_Optic`, `EmplacedM2_Weapon_ACOG`, `EmplacedM2_Weapon_SUSAT`, `EmplacedM2HB_Shield_Weapon`, `EmplacedM2HB_Weapon_Ironsight`, `GAU21_DoorGun`, `M2a1Browning_FV432`, `M2a1Browning_FV432_woodland` | `m2browning` | `client-default` | "AGS-17 Plamya", "AGS-17 Plamya Automatic Grenade Launcher", "GAU-21", "L11A1"; HUD texture `VehicleWeapons/m2browning` inherited from `BP_GenericDeployableWeapon`: the class sets no texture, so the game draws this one for it |
| `C13Frag` | `m67` | `client-default` | "C13 Fragmentation"; HUD texture `Grenades/m67` inherited from `BP_GenericGrenade`: the class sets no texture, so the game draws this one for it |
| `Bayonet2000` | `m9_bayonet` | `client-default` | "Bayonet2000"; HUD texture `Melee/m9_bayonet` inherited from `BP_GenericMelee`: the class sets no texture, so the game draws this one for it |
| `2A20_AP`, `2A45_AP`, `2A46_AP`, `2A46_T72A_AP`, `2A46_T72S_AP`, `2A46M_AP`, `KBA3_AP`, `L30A1_AP`, `L55_AP`, `M256A1_AP`, `M256A1_AP_ADF`, `M68A2_AP`, `MG253_AP`, `MG253_AP_WPMC`, `ZPT-98_AP`, `ZTD05_ZPL-98A_AP` | `tank_sabot` | `client-default` | "3BM-4 115mm Armor-Piercing Sabot", "3BM32 125mm Armor-Piercing Sabot", "3BM42 125mm Armor-Piercing Sabot", "3BM60 125mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/tank_sabot` inherited from `BP_TankGun`: the class sets no texture, so the game draws this one for it |
| `ADF_Binoculars`, `US_Binoculars` | `usbinocs` | `client-default` | "Field Binoculars"; HUD texture `Equipment/usbinocs` inherited from `BP_GenericBinoculars`: the class sets no texture, so the game draws this one for it |
| `40MM_MK19_Proj` | `MK19` | `round` | "C16 Grenade Machine Gun", "L134A1 Grenade Machine Gun", "MK19"; fired by `BP_AAVP7A1_MK19`, `BP_AAVP7A1_MK19_Woodland`, `BP_C16_MK19`, `BP_C16_MK19_Desert`, `BP_M1117_MK19`, `BP_Mk19_OpenTurret_Weapon`, `BP_Mk19_Weapon`, `BP_SancakRWS_MK19`, `BP_SancakRWS_MK19_Desert`, `BP_Weapon_C16`, `BP_Weapon_L134A1` with HUD textures `VehicleWeapons/40mmhedp`, `VehicleWeapons/T_MK19`: every launcher of the round is a Mk 19 grenade machine gun |
| `RPG7_Frag_Proj2` | `rpg7frag` | `round` | "RPG-7", "RPG-7V2", "RPG-7v2 (OG-7V Fragmentation)"; fired by `BP_RPG7_Parent`, `BP_RPG7V1_Parent`, `BP_RPG7V2_Frag`, `BP_RPG7V2_Frag_2Mag`, `BP_RPG7V2_Parent_NewVer` with HUD textures `RocketLaunchers/rpg7`, `RocketLaunchers/rpg7frag`, `RocketLaunchers/rpg7v2heat`: every launcher of the round is an RPG-7 and the icon is the RPG-7 loaded with this OG-7V round |
| `RPG7_Heat_Proj2` | `rpg7heat` | `round` | "RPG-7 (PG-7VL HEAT)", "RPG-7V1 (PG-7VL HEAT)", "RPG-7v2 (PG-7VL HEAT)"; fired by `BP_RPG7_Heat`, `BP_RPG7_Heat_Founders`, `BP_RPG7V1_Heat`, `BP_RPG7V2_HEAT-PG7VL`, `BP_RPG7V2_Heat_Founders` with HUD textures `RocketLaunchers/rpg7heat`, `RocketLaunchers/rpg7v2heat`: every launcher of the round is an RPG-7 and the icon is the RPG-7 loaded with this PG-7VL round |
| `RPG7_Tandem_Heat_Proj2` | `rpg7tandem` | `round` | "RPG-7 (PG-7VR Tandem)", "RPG-7V1 (PG-7VR Tandem)", "RPG-7V2 (PG-7VR Tandem)"; fired by `BP_RPG7_Tandem`, `BP_RPG7_Tandem_2Mag`, `BP_RPG7_Tandem_Founders`, `BP_RPG7V1_Tandem`, `BP_RPG7V2_Tandem_2mag`, `BP_RPG7V2_Tandem_Founders` with HUD textures `RocketLaunchers/rpg7tandem`, `RocketLaunchers/rpg7v2tandem`: every launcher of the round is an RPG-7 and the icon is the RPG-7 loaded with this PG-7VR round |
| `RPG7_Thermo_Proj2` | `rpg7thermo` | `round` | "RPG-7 Thermobaric", "RPG-7V1 (TBG-7V Thermobaric)"; fired by `BP_RPG7_Thermo`, `BP_RPG7_Thermo_Founders`, `BP_RPG7V1_Thermo`, `BP_RPG7V2_Thermo_Founders` with HUD textures `RocketLaunchers/rpg7thermo`, `RocketLaunchers/rpg7v2thermo`: every launcher of the round is an RPG-7 and the icon is the RPG-7 loaded with this TBG-7V round |
| `35MM_Proj_QLZ87_HEDP` | `QLZ87_HE` | `round` | "QLZ-87 AGL High Explosive Dual Purpose", "QLZ-87 AGL High Explosive Dual Purpose + YMA-87-35", "QLZ-87 Automatic Grenade Launcher - HEDP"; fired by `BP_QLZ-87_AGL_Parent`, `BP_QLZ87_AGL_HEDP_IronSights`, `BP_QLZ87_AGL_HEDP_Optic`, `BP_QLZ87_OpenTurret_Weapon`, `BP_QLZ87_Weapon`, `BP_QLZ87_Weapon_WZ551` with HUD textures `/Game/Art/Items/QLZ-87/Textures/T_QLZ87_HE`, `/Game/Art/Items/QLZ-87/Textures/T_QLZ87_Optic_HE`, `/Game/Art/Items/QLZ-87/Textures/T_QLZ87_Vehicle_Optic_HE`: every launcher of the round is a QLZ-87 (iron sights, optic or vehicle mount) |
| `M72A7_Rocket_Proj2` | `m72law` | `round` | "HAR-66", "M72A7 LAW"; fired by `BP_HAR66`, `BP_M72A7`, `BP_M72A7_2Rounds`, `BP_M72A7_Founders` with HUD textures `RocketLaunchers/T_HAR66`, `RocketLaunchers/m72law`: every launcher of the round is an M72 LAW (the HAR-66 is its licensed copy) |
| `Kornet_Proj2` | `kornet` | `round` | "9M133 Kornet High Explosive Anti-Tank", "RK-2M-K Skif High Explosive Anti-Tank"; fired by `BP_BMP1TS_StugnaP`, `BP_BMP2M_Kornet`, `BP_BTR4_StugnaP`, `BP_EmplacedKornet`, `BP_Kornet_Safir_Weapon` with HUD textures `VehicleWeapons/bgm71_tow`, `VehicleWeapons/kornet`: every launcher of the round is a 9M133 Kornet or its Skif copy; the `bgm71_tow` texture is only the generic default of `BP_Kornet_Safir_Weapon` |
| `Mortarround_120mm` | `81mm_mortar_he` | `round` | "M934A1 120mm High Explosive Impact"; fired by `BP_M1064A3_M121mortar` with HUD textures `VehicleWeapons/81mm_mortar_he`: the only launcher names this texture (the generic mortar default) |
| `Mortarround_120mm_Airburst` | `81mm_mortar_he` | `round` | "M934A1 120mm High Explosive Near-Surface"; fired by `BP_M1064A3_M121mortar_Airburst` with HUD textures `VehicleWeapons/81mm_mortar_he`: the only launcher names this texture (the generic mortar default) |
| `30mm_VOG19_Proj` | `m2browning` | `round` | "AGS-17 Plamya", "AGS-17 Plamya Automatic Grenade Launcher"; fired by `BP_AGS-17_OpenTurret_Weapon`, `BP_AGS-17_RHIB_Weapon`, `BP_AGS-17_Safir_Weapon`, `BP_AGS-17_Technical_Weapon`, `BP_AGS-17_Weapon` with HUD textures `VehicleWeapons/m2browning`: every launcher of the round is an AGS-17 and the game draws this texture for each of them (the generic default) |
| `HJ-8ATGM_Proj` | `bgm71_tow` | `round` | "HJ-8L High Explosive Anti-Tank", "HJ8L High Explosive Anti-Tank"; fired by `BP_Emplaced_HJ-8ATGM`, `BP_HJ8ATGM_CSK131` with HUD textures `VehicleWeapons/bgm71_tow`: every launcher of the round names this texture (the generic default) |
| `Barbed_Razor_Wire_01`, `Barbed_Razor_Wire_02`, `Razorwire_clean_2`, `Razorwire_Dirty_2` | `razorwire` | `object` | razor wire placed on the map (`BP_Razorwire_clean_2` and `BP_Razorwire_Dirty_2` under `Gameplay/Deployables/Razorwire`, the `Barbed_Razor_Wire` props of `Environments/Military`); HUD texture `Equipment/razorwire` is the icon the game draws for razor wire (`BP_Infantry_Razorwire`, "Razor Wire") |
| `Deployable_M112_C4Explosive_Timed` | `m112_c4explosive_timed` | `object` | the placed M112 charge; HUD texture `Equipment/T_m112_c4explosive_timed` of the timed item that places this class, "M112 C4 Explosive (30s Fuse)" (`BP_M112_C4Explosive_Timed`) |
| `Projectile_23mm_HE_Green`, `Projectile_30mm_HE_Green`, `Projectile_30mm_HE_Red` | `30mm_he` | `ammo` | tracer-colour variants of the 23 mm and 30 mm high-explosive rounds of builds before 26005399; HUD texture `VehicleWeapons/30mm_he` is the icon the game draws for every 23 mm and 30 mm high-explosive autocannon round ("3UOR6 30mm Fragmentation Tracer", "ZU-23 OFZT Fragmentation Tracer") |
| `BFV_M252_AP` | `30mm_ap` | `client` | "M919 25mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` set by the class itself (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `ACV_M252_AP_Desert`, `IFV25_M252_AP` | `30mm_ap` | `client` | "M791 25mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_ACV_M252_AP` (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `ASLAV_M252_AP`, `BFV_M252_AP_Woodland`, `Coyote_M252_AP_Desert`, `Coyote_M252_AP_Woodland`, `LAV_M252_AP`, `LAV_M252_AP_Desert` | `30mm_ap` | `client` | "M919 25mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_BFV_M252_AP` (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `LAV25_M252_AP_Woodland` | `30mm_ap` | `client` | "M919 25mm Armor-Piercing Sabot"; HUD texture `VehicleWeapons/30mm_ap` inherited from `BP_LAV25_M252_AP` (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `BFV_M252_HE` | `30mm_he` | `client` | "MK210 25mm High Explosive Incendiary"; HUD texture `VehicleWeapons/30mm_he` set by the class itself (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `ASLAV_M252_HE`, `BFV_M252_HE_Woodland`, `Coyote_M252_HE_Desert`, `Coyote_M252_HE_Woodland`, `LAV_M252_HE` | `30mm_he` | `client` | "MK210 25mm High Explosive Incendiary"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_BFV_M252_HE` (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `LAV25_M252_HE_Woodland` | `30mm_he` | `client` | "MK210 25mm High Explosive Incendiary"; HUD texture `VehicleWeapons/30mm_he` inherited from `BP_LAV25_M252_HE` (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `MTLB_PKT_AFU`, `MTLB_PKT_Militia` | `coaxialmachinegun` | `client` | "PKT Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun` inherited from `BP_MTLB_PKT` (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `ASLAV_762` | `coaxialmachinegun_m240c` | `client` | "Mag58 Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` inherited from `BP_BFV_762` (dedicated server build, the class is not in the client export, which read only `BP_*` files) |
| `LAV25_762_Woodland` | `coaxialmachinegun_m240c` | `client` | "M240C Coaxial Machine Gun"; HUD texture `VehicleWeapons/coaxialmachinegun_m240c` inherited from `BP_LAV25_762` (dedicated server build, the class is not in the client export, which read only `BP_*` files) |

## Ids that stay without an icon

`scripts/weapon-alias-evidence.test.ts` fails if any of these ids resolves to an icon.

| Engine id | Why it stays excluded |
|---|---|
| `MILAN_Proj`, `Projectile_105mm_AP`, `Projectile_120mm_AP` | No blueprint with a proven HUD texture fires this round. |
| `40MM_Smoke_Blue_Proj2` | Round fired by blueprints that carry different HUD textures (T_ak40gl_bluesmoke, T_sl40_gl_bluesmoke, ag36_bluesmoke, hk79_gl_bluesmoke, m203_gl_bluesmoke): the round does not say which icon is the weapon. |
| `40MM_Smoke_Proj2` | Round fired by blueprints that carry different HUD textures (T_ak40gl_whitesmoke, T_m320_whitesmoke, T_mgl_he, T_mgl_whitesmoke, T_sl40_gl_whitesmoke, ag36_whitesmoke, hk79_gl_whitesmoke, m203_gl_whitesmoke): the round does not say which icon is the weapon. |
| `40MM_Smoke_Red_Proj2` | Round fired by blueprints that carry different HUD textures (T_ak40gl_redsmoke, T_sl40_gl_redsmoke, ag36_redsmoke, hk79_gl_redsmoke, m203_gl_redsmoke): the round does not say which icon is the weapon. |
| `40MM_VOG_Smoke_Blue_Proj2` | Round fired by blueprints that carry different HUD textures (gp25_bluesmoke, qlg10_bluesmoke): the round does not say which icon is the weapon. |
| `40MM_VOG_Smoke_Proj2` | Round fired by blueprints that carry different HUD textures (gp25_whitesmoke, qlg10_whitesmoke): the round does not say which icon is the weapon. |
| `40MM_VOG_Smoke_Red_Proj2` | Round fired by blueprints that carry different HUD textures (gp25_redsmoke, qlg10_redsmoke): the round does not say which icon is the weapon. |
| `Generic_FieldDressing`, `Generic_FieldDressing_Medic`, `Generic_MedicalKit`, `Generic_MedicalKit_CAF`, `Generic_MedicalKit_GFI`, `Generic_MedicalKit_IMF`, `Generic_MedicalKit_PLA`, `Generic_MedicalKit_Russia`, `Generic_MedicalKit_TLF`, `Generic_MedicalKit_USMC`, `GenericBinoculars`, `GenericDeployableGuidedMissileWeapon`, `GenericDeployableWeapon`, `GenericEquippableAmmobag`, `GenericGrenade`, `GenericMachineGun`, `GenericMelee`, `GenericPistol`, `GenericRocketLauncher`, `GenericShovel`, `GenericSmokeGrenade`, `GenericVehicleMortarWeapon`, `GenericVehicleOpenTurretWeapon`, `TankGun` | Abstract base blueprint: its texture is the default of its children, not a weapon of its own. |
| `Konkurs_Proj2` | Round fired by blueprints that carry different HUD textures (bgm71_tow, kornet): the round does not say which icon is the weapon. |
| `Projectile` | Round fired by blueprints that carry different HUD textures (T_M1Carbine, m249pip): the round does not say which icon is the weapon. |
| `Projectile_338` | Round fired by blueprints that carry different HUD textures (C14, T_TW_338_SWS): the round does not say which icon is the weapon. |
| `Projectile_50cal` | Round fired by blueprints that carry different HUD textures (m2browning, nsv, nsvt, qjz89): the round does not say which icon is the weapon. |
| `Projectile_50cal_ACOG` | Round fired by blueprints that carry different HUD textures (m2browning, nsv): the round does not say which icon is the weapon. |
| `Projectile_7_62mm` | Round fired by blueprints that carry different HUD textures (HK417, QJY201, QJY201_Optic, T_M134, T_M39, T_Maximi, T_MaximiEotech, T_SKSTazco_Ironsight, T_SKSTazco_M150, T_SKSTazco_T800, T_knt76, T_knt76_keskin3-12x50, T_leeenfieldno4, T_m14, T_m14_m68, T_mpt76, T_mpt76_ak40gl, T_mpt76_foregrip, T_mpt76_foregrip_hna, T_mpt76_hna, T_sv98m, akm, akms, coaxialmachinegun, g3a3, g3a3hk79, g3a4, g3a4_foregrip, g3a4_foregrip_zpoint, g3a4_zpoint, g3ka4, g3ka4_foregrip_zpoint, g3ka4_zpoint, l129a1, m110, m240b, mag58, malyuk_762_irons, malyuk_762_irons_foregrip, malyuk_762_m68, malyuk_762_m68_foregrip, mg3, mosinm1891, nsv, pkm, pkp, qbu88, qbu88_irons, qjy88, rpd, rpk, rpk_1p29, rpk_Yoloson, rpk_okp7, rpk_pso1, sks, sks_pu, svd, uar10_iron): the round does not say which icon is the weapon. |
| `Projectile_9mm` | Round fired by blueprints that carry different HUD textures (QCW05, QCW05_Holo, QCW05_Holo_Suppressed, T_MP5A3_T800, T_mp5a3, T_sar109t, T_sar109t_hna, T_vz61, glock17, ppsh-41_stick): the round does not say which icon is the weapon. |
| `Projectile_Melee` | Round fired by blueprints that carry different HUD textures (T_SOCP_Knife, ak74_bayonet, akm_bayonet, g3_bayonet, m9_bayonet, okc-3s, sa80_bayonet): the round does not say which icon is the weapon. |
| `Projectile_Red_762mm_Minigun` | Round fired by blueprints that carry different HUD textures (T_M134_Mounted_Heli, T_M134_Mounted_Heli_Dual): the round does not say which icon is the weapon. |
| `SMAW_Heat_Proj2` | Round fired by blueprints that carry different HUD textures (m3maaws_heat, smaw_heat): the round does not say which icon is the weapon. |

## Vehicle map icons

For each `vehicle_catalog` row the blueprints that the table `VEHICLE_BLUEPRINT_CATALOG_IDS` (`packages/shared-config/src/vehicle-blueprints.ts`, [rules](game-assets.md#vehicle-ids-and-vehicle_catalog)) maps to it name a `StaticUIData` asset in `UI/UIStaticDataAssets`; its `MapIcon` is the symbol the game draws. The base variant of each family is listed (armed or logistics variants carry another symbol). The full join of every vehicle blueprint to the catalog, with the same columns, is `vehicles.tsv` of the data export described in [game-assets.md](game-assets.md#reproducing-the-client-import).

| Catalog id | Client blueprints | `StaticUIData` | `MapIcon` | Catalog class |
|---|---|---|---|---|
| `BTR82A` | `BP_BTR82A_RUS`, `BP_BTR82A_RUS_Desert` ("BTR-82A IFV") | `IFVUIStaticData` | `map_ifv` | IFV |
| `BTR80` | `BP_BTR80_INS`, `BP_BTR80_Militia`, `BP_BTR80_RUS`, `BP_BTR80_RUS_Desert` ("BTR-80 APC") | `APCUIStaticData` | `map_apc` | APC |
| `MTLB_VMK` | `BP_MTLB_VMK_GFI`, `BP_MTLB_VMK_MIL`, `BP_MTLB_VMK_RUS`, `BP_MTLB_VMK_RUS_Desert` ("MT-LB VMK APC") | none | none | APC |
| `Tigr_RWS` | `BP_Tigr_RWS`, `BP_Tigr_RWS_Desert` ("Tigr-M Kord RWS") | `JeepTurretUIStaticData` | `map_jeep_turret` | Recon |
| `T72B3` | `BP_T72B3`, `BP_T72B3_Desert` ("T-72B3 MBT") | `TankUIStaticData` | `map_tank` | MBT |
| `T62` | `BP_T62`, `BP_T62_GFI`, `BP_T62_MIL` ("T-62 MBT") | `TankUIStaticData` | `map_tank` | MBT |
| `BMP1` | `BP_BMP1_GFI`, `BP_BMP1_INS`, `BP_BMP1_MIL`, `BP_BMP1_AFU` ("BMP-1 IFV") | `IFVTrackedUIStaticData` | `map_trackedifv` | IFV |
| `BMP2` | `BP_BMP2`, `BP_BMP2_Desert`, `BP_BMP2_GFI`, `BP_BMP2_IMF` and 1 more ("BMP-2 IFV") | `IFVTrackedUIStaticData` | `map_trackedifv` | IFV |
| `M1A2` | `BP_M1A2`, `BP_M1A2_Woodland` ("M1A2 MBT") | `TankUIStaticData` | `map_tank` | MBT |
| `M2A3` | `BP_BFV`, `BP_BFV_Woodland` ("M2A3 IFV") | `IFVTrackedUIStaticData` | `map_trackedifv` | IFV |
| `LAV25` | `BP_LAV25`, `BP_LAV25_Woodland` ("LAV-25A2 Armored Recon Vehicle") | `IFVUIStaticData` | `map_ifv` | IFV |
| `M1126_CROWS_M2` | `BP_M1126`, `BP_M1126_Woodland` ("M1126 M2HB APC") | `APCUIStaticData` | `map_apc` | APC |
| `MRAP_M2` | `BP_MATV`, `BP_MATV_Woodland`, `BP_MATV_USMC`, `BP_MATV_USMC_Woodland` ("M-ATV M2HB") | `JeepUIStaticData` | `map_jeep` | Recon |
| `FV4034` | `BP_FV4034`, `BP_FV4034_Woodland` ("FV4034 MBT") | `TankUIStaticData` | `map_tank` | MBT |
| `FV510` | `BP_FV510`, `BP_FV510_Woodland` ("FV510 IFV") | `IFVTrackedUIStaticData` | `map_trackedifv` | IFV |
| `FV107` | `BP_FV107`, `BP_FV107_Woodland` ("FV107 CVR(T)") | `ReconTrackedUIStaticData` | `map_trackedrecon` | Recon |
| `Coyote` | `BP_LAV2_Coyote`, `BP_LAV2_Coyote_Woodland`, `BP_LAV2_Coyote_CRF` ("Coyote Reconnaissance Vehicle") | `ReconUIStaticData` | `map_wheeledrecon` | Recon |
| `Ural375` | `BP_Ural_375_Logi_INS`, `BP_Ural_375_Logi_MIL` ("Ural 375 Logistics Truck") | `TruckLogisticsUIStaticData` | `map_truck_logistics` | Logi |
| `Logi_Truck` | `BP_WPMC_Util_Black_Logi`, `BP_US_Util_Woodland_Logi_CRF`, `BP_US_Util_Desert_Logi`, `BP_US_Util_USMC_Desert_Logi` and 2 more ("M939 Logistics Truck") | `TruckLogisticsUIStaticData` | `map_truck_logistics` | Logi |
| `Technical_DShK` | `BP_Technical_Dshk_INS`, `BP_Technical2Seater_Generic`, `BP_Technical2Seater_White_Dshk` ("Technical DShK") | `JeepUIStaticData` | `map_jeep` | Transport |
| `MI8` | `BP_MI8`, `BP_MI8_VDV`, `BP_MI8_AFU` ("MI-8MTV-5") | `HelicopterTransportUIStaticData` | `map_transporthelo` | Heli |
| `UH60` | `BP_UH60_AUS`, `BP_UH60`, `BP_UH60_TLF_PKM` ("UH-60M") | `HelicopterTransportUIStaticData` | `map_transporthelo` | Heli |
| `RHIB` | `BP_RHIB_AGS17` ("RHIB AGS-17") | `BoatTurretUIStaticData` | `map_boat_openturret` | Boat |

`MTLB_VMK`: the blueprints of the MT-LB name no `StaticUIData` (the default comes from the native class), so the tracked symbol `map_trackedapc` rests on the vehicle type: all `ESQVehicleType::APCTracked` blueprints that name a `StaticUIData` use `APCTrackedUIStaticData`, `APCLOGITrackedUIStaticData` or a variant of it. `Logi_Truck` is every blueprint whose display name ends in "Logistics Truck" (the logistics trucks are per faction: `BP_Kamaz_5350_Logi`, `BP_Kraz_6322_Logi`, `BP_US_Util_*_Logi`, ...) except the Ural 375 ones, which are `Ural375` (`BP_Ural_375_Logi_*`, the catalog id has no underscore). `MRAP_M2` ("M-ATV (M2)") is both `BP_MATV*` "M-ATV M2HB" (`map_jeep`) and "M-ATV M2HB CROWS" (`map_jeep_turret`), so the catalog class symbol stays and no per-vehicle entry is added (`BP_MATV_CROWS_M240*` carry the display name "M-ATV M2HB CROWS" but fire the M240: they are not in `MRAP_M2`); `M1126_CROWS_M2` is the "M1126 M2HB APC" (no blueprint says CROWS). `RHIB` is every `BP_RHIB_*` blueprint, which includes `BP_RHIB_Logistics` and `BP_RHIB_Transport`: a boat stays a boat, only its symbol differs (`map_boat_logistics`, `map_boat`, `map_boat_openturret`).

`map_jet_su25` and `map_jet_tornado` have no texture in build `26005399` (the client has `map_jet_a10` only); no catalog class uses them, they are kept unchanged.

## Vehicle UI static data

Every `SQVehicleUIStaticDataAsset` of `UI/UIStaticDataAssets` and the symbols it names. The vehicle blueprints name one through `StaticUIData` (`vehicles.tsv` of the data export has the join). `MapIcon` is the map symbol; `SideImage` and `FrontImage` are the silhouettes of the vehicle HUD, files of `public/vehicles` (128x128).

| Static UI data | Map icon | Side image | Front image |
|---|---|---|---|
| `APCArtilleryUIStaticData` | `map_trackedapc_artillery` | `Tracked_Side` | `Tracked_Front` |
| `APCLOGITrackedUIStaticData` | `map_trackedapc_logistics` | `Tracked_Side` | `Tracked_Front` |
| `APCOpenTurretUIStaticData` | `map_apc_open_turret` | `APC_Side` | `APC_Front` |
| `APCTrackedNoTurretUIStaticData` | `map_trackedapc_noturret` | `Tracked_Side` | `Tracked_Front` |
| `APCTrackedUIStaticData` | `map_trackedapc` | `Tracked_Side` | `Tracked_Front` |
| `APCUIStaticData` | `map_apc` | `APC_Side` | `APC_Front` |
| `AntiAirTrackedUIStaticData` | `map_antiair` | `AA_Side` | `AA_Front` |
| `BoatLogiUIStaticData` | `map_boat_logistics` | `Boat_Side` | `Boat_Front` |
| `BoatTransportUIStaticData` | `map_boat` | `Boat_Side` | `Boat_Front` |
| `BoatTurretUIStaticData` | `map_boat_openturret` | `Boat_Side` | `Boat_Front` |
| `AntiAirUIStaticData` | `deployable_AntiAirGun` | none | none |
| `AntiTankGunUIStaticData` | `deployable_anti_tank_gun` | none | none |
| `AntiTankUIStaticData` | `deployable_anti_tank` | none | none |
| `GrenadeMachineGunUIStaticData` | `deployable_GMG` | none | none |
| `HellCannonUIStaticData` | `deployable_hellcannon` | none | none |
| `MortarUIStaticData` | `deployable_mortars` | none | none |
| `UB32UIStaticData` | `deployable_ub32rockets` | none | none |
| `HelicopterAttackUIStaticData1` | `map_attackhelo` | `Truck_Side` | `Truck_Front` |
| `HelicopterLightCAS_UIStaticData` | `map_helicopter_lightcas` | `Truck_Side` | `Truck_Front` |
| `HelicopterScout_UIStaticData` | `map_helicopter_scout` | `Truck_Side` | `Truck_Front` |
| `HelicopterTransportUIStaticData` | `map_transporthelo` | `Truck_Side` | `Truck_Front` |
| `IFVTrackedUIStaticData` | `map_trackedifv` | `IFVTracked_Side` | `IFVTracked_Front` |
| `IFVUIStaticData` | `map_ifv` | `APC_Side` | `APC_Front` |
| `JeepAntiAirUIStaticData` | `map_jeep_antiair` | `Jeep_Side` | `Jeep_Front` |
| `JeepAntiTankUIStaticData` | `map_jeep_antitank` | `Jeep_Side` | `Jeep_Front` |
| `JeepArtilleryUIStaticData` | `map_jeep_artillery` | `Jeep_Side` | `Jeep_Front` |
| `JeepLogisticsUIStaticData` | `map_jeep_logistics` | `Jeep_Side` | `Jeep_Front` |
| `JeepTrackedUIStaticData` | `map_trackedjeep` | `Tracked_Side` | `Tracked_Front` |
| `JeepTransportUIStaticData` | `map_jeep_transport` | `Jeep_Side` | `Jeep_Front` |
| `JeepTurretUIStaticData` | `map_jeep_turret` | `Jeep_Side` | `Jeep_Front` |
| `JeepUIStaticData` | `map_jeep` | `Jeep_Side` | `Jeep_Front` |
| `MGSTrackedUIStaticData` | `map_mgs` | `Tank_Side` | `Tank_Front` |
| `MSVTrackedUIStaticData` | `map_trackedapc_msv` | `Tracked_Side` | `Tracked_Front` |
| `MotorcycleUIStaticData` | `map_motorcycle` | `Minsk_02` | `Minsk_01` |
| `ReconTrackedUIStaticData` | `map_trackedrecon` | `IFVTracked_Side` | `IFVTracked_Front` |
| `ReconUIStaticData` | `map_wheeledrecon` | `APC_Side` | `APC_Front` |
| `TankUIStaticData` | `map_tank` | `Tank_Side` | `Tank_Front` |
| `TruckAntiAirUIStaticData` | `map_truck_antiair` | `Truck_Side` | `Truck_Front` |
| `TruckArtilleryUIStaticData` | `map_truck_artillery` | `Truck_Side` | `Truck_Front` |
| `TruckLogisticsUIStaticData` | `map_truck_logistics` | `Truck_Side` | `Truck_Front` |
| `TruckTransportArmedUIStaticData` | `map_truck_transport_armed` | `Truck_Side` | `Truck_Front` |
| `TruckTransportUIStaticData` | `map_truck_transport` | `Truck_Side` | `Truck_Front` |

## Cross-check of the icons imported earlier

The 205 icons that were already in the repository and have a client texture of the same name were compared with it, pixel by pixel on the alpha channel (the colour of these textures is white or a flat grey). A mean alpha difference below 1.0 (out of 255) is compression noise: the archive and the wiki files are the uncompressed originals, the client holds them as DXT5 (`PF_DXT5`), which moves single pixels by up to about 30 of 255 and the mean by 0.05 to 0.8. A larger difference means other art: the file is replaced by the client texture. Result: 3 identical, 185 the same art, 17 replaced.

| Slug | Client texture | Mean alpha difference | Result |
|---|---|---|---|
| `14_5mm_ap` | `VehicleWeapons/14_5mm_ap` | 0.062 | same art, compression noise only |
| `30mm_ap` | `VehicleWeapons/30mm_ap` | 0.088 | same art, compression noise only |
| `30mm_he` | `VehicleWeapons/30mm_he` | 0.131 | same art, compression noise only |
| `81mm_mortar_he` | `VehicleWeapons/81mm_mortar_he` | 0.181 | same art, compression noise only |
| `81mm_mortar_smoke` | `VehicleWeapons/81mm_mortar_smoke` | 0.129 | same art, compression noise only |
| `ag36_bluesmoke` | `GrenadeLaunchers/ag36_bluesmoke` | 0.235 | same art, compression noise only |
| `ag36_gl` | `GrenadeLaunchers/ag36_gl` | 0.389 | same art, compression noise only |
| `ag36_redsmoke` | `GrenadeLaunchers/ag36_redsmoke` | 0.235 | same art, compression noise only |
| `ag36_whitesmoke` | `GrenadeLaunchers/ag36_whitesmoke` | 0.261 | same art, compression noise only |
| `ak74` | `Rifles/ak74` | 0.335 | same art, compression noise only |
| `ak74_bayonet` | `Melee/ak74_bayonet` | 0.108 | same art, compression noise only |
| `ak74gp25` | `Rifles/ak74gp25` | 0.271 | same art, compression noise only |
| `ak74m` | `Rifles/ak74m` | 0.289 | same art, compression noise only |
| `ak74m_1p63` | `Rifles/ak74m_1p63` | 0.044 | same art, compression noise only |
| `ak74m_1p78` | `Rifles/ak74m_1p78` | 0.330 | same art, compression noise only |
| `ak74mgp25_1p63` | `Rifles/ak74mgp25_1p63` | 0.347 | same art, compression noise only |
| `ak74mgp25_1p78` | `Rifles/ak74mgp25_1p78` | 0.376 | same art, compression noise only |
| `akm` | `Rifles/akm` | 0.234 | same art, compression noise only |
| `akm_bayonet` | `Melee/akm_bayonet` | 0.055 | same art, compression noise only |
| `akm_drummag` | `Rifles/akm_drummag` | 15.152 | replaced by the client texture |
| `akmgp25` | `Rifles/akmgp25` | 0.368 | same art, compression noise only |
| `akms` | `Rifles/akms` | 0.222 | same art, compression noise only |
| `aks74` | `Rifles/aks74` | 0.326 | same art, compression noise only |
| `aks74_1p29` | `Rifles/aks74_1p29` | 0.392 | same art, compression noise only |
| `aks74m_1p78` | `Rifles/aks74m_1p78` | 0.323 | same art, compression noise only |
| `aks74u` | `Rifles/aks74u` | 0.417 | same art, compression noise only |
| `aks74u_45rnd` | `Rifles/aks74u_45rnd` | 0.448 | same art, compression noise only |
| `amd65` | `Rifles/amd65` | 0.303 | same art, compression noise only |
| `ammobag` | `Equipment/ammobag` | 0.747 | same art, compression noise only |
| `at4` | `RocketLaunchers/at4` | 1.255 | replaced by the client texture |
| `bgm71_tow` | `VehicleWeapons/bgm71_tow` | 0.202 | same art, compression noise only |
| `c14` | `Rifles/C14` | 15.887 | replaced by the client texture |
| `c6a1` | `MachineGuns/C6A1` | 15.815 | replaced by the client texture |
| `C7A2_c79a2_m203a1` | `Rifles/C7A2_c79a2_m203a1` | 0.000 | identical |
| `c8a3_c79a2` | `Rifles/C8A3C79A2` | 18.037 | replaced by the client texture |
| `camonet` | `Equipment/camonet` | 0.315 | same art, compression noise only |
| `carlgustavm2` | `RocketLaunchers/carlgustavm2` | 15.461 | replaced by the client texture |
| `coaxialmachinegun` | `VehicleWeapons/coaxialmachinegun` | 0.093 | same art, compression noise only |
| `coaxialmachinegun_m240c` | `VehicleWeapons/coaxialmachinegun_m240c` | 0.244 | same art, compression noise only |
| `dshk` | `VehicleWeapons/dshk` | 0.316 | same art, compression noise only |
| `EF88_Eotech` | `Rifles/T_EF88_Eotech` | 0.368 | same art, compression noise only |
| `EF88_Eotech_Grippod` | `Rifles/T_EF88_Eotech_Grippod` | 0.000 | identical |
| `EF88_Grippod` | `Rifles/EF88_Grippod` | 0.594 | same art, compression noise only |
| `EF88_SL40` | `Rifles/EF88_SL40` | 0.442 | same art, compression noise only |
| `entrenchingtool` | `Equipment/entrenchingtool` | 0.238 | same art, compression noise only |
| `f1` | `Grenades/f1` | 0.182 | same art, compression noise only |
| `F88` | `Rifles/F88` | 0.252 | same art, compression noise only |
| `f89_specter` | `MachineGuns/T_f89_specter` | 0.000 | identical |
| `fielddressing` | `Equipment/fielddressing` | 0.143 | same art, compression noise only |
| `fnfal` | `Rifles/fnfal` | 0.153 | same art, compression noise only |
| `g3a3` | `Rifles/g3a3` | 0.182 | same art, compression noise only |
| `G3A3_Drum` | `Rifles/g3a3_drum` | 10.935 | replaced by the client texture |
| `g3a4` | `Rifles/g3a4` | 0.244 | same art, compression noise only |
| `g3ka4` | `Rifles/g3ka4` | 0.244 | same art, compression noise only |
| `g3ka4_zpoint` | `Rifles/g3ka4_zpoint` | 12.399 | replaced by the client texture |
| `g3sg1` | `Rifles/g3sg1` | 6.812 | replaced by the client texture |
| `glock17` | `Pistols/glock17` | 0.153 | same art, compression noise only |
| `gp25` | `GrenadeLaunchers/gp25` | 0.437 | same art, compression noise only |
| `gp25_bluesmoke` | `GrenadeLaunchers/gp25_bluesmoke` | 0.296 | same art, compression noise only |
| `gp25_redsmoke` | `GrenadeLaunchers/gp25_redsmoke` | 0.296 | same art, compression noise only |
| `gp25_whitesmoke` | `GrenadeLaunchers/gp25_whitesmoke` | 0.320 | same art, compression noise only |
| `HK417` | `Rifles/HK417` | 3.672 | replaced by the client texture |
| `IED` | `Equipment/IED` | 0.479 | same art, compression noise only |
| `incendiarygrenade` | `Grenades/incendiarygrenade` | 0.192 | same art, compression noise only |
| `kornet` | `VehicleWeapons/kornet` | 0.178 | same art, compression noise only |
| `l109a1` | `Grenades/l109a1` | 0.196 | same art, compression noise only |
| `l110a2` | `MachineGuns/l110a2` | 0.174 | same art, compression noise only |
| `l110a2_susat` | `MachineGuns/l110a2_susat` | 0.266 | same art, compression noise only |
| `l129a1` | `Rifles/l129a1` | 0.259 | same art, compression noise only |
| `l132a1_smoke` | `Grenades/l132a1_smoke` | 0.120 | same art, compression noise only |
| `l22a2` | `Rifles/l22a2` | 0.362 | same art, compression noise only |
| `l22a2_susat` | `Rifles/l22a2_susat` | 0.448 | same art, compression noise only |
| `l85a2` | `Rifles/l85a2` | 0.325 | same art, compression noise only |
| `l85a2_acog` | `Rifles/l85a2_acog` | 0.452 | same art, compression noise only |
| `l85a2_acog_grippod` | `Rifles/l85a2_acog_grippod` | 0.476 | same art, compression noise only |
| `l85a2_classic` | `Rifles/l85a2_classic` | 0.340 | same art, compression noise only |
| `l85a2_grippod` | `Rifles/l85a2_grippod` | 0.348 | same art, compression noise only |
| `l85a2_susat` | `Rifles/l85a2_susat` | 0.347 | same art, compression noise only |
| `l85a2_susat_classic` | `Rifles/l85a2_susat_classic` | 0.316 | same art, compression noise only |
| `l85a2_susat_grippod` | `Rifles/l85a2_susat_grippod` | 0.369 | same art, compression noise only |
| `l85a2ag36` | `Rifles/l85a2ag36` | 0.415 | same art, compression noise only |
| `l85a2ag36_acog` | `Rifles/l85a2ag36_acog` | 0.259 | same art, compression noise only |
| `l86a2` | `Rifles/l86a2` | 0.356 | same art, compression noise only |
| `l86a2_susat` | `Rifles/l86a2_susat` | 0.403 | same art, compression noise only |
| `m110` | `Rifles/m110` | 0.233 | same art, compression noise only |
| `m110_suppressor` | `Rifles/m110_suppressor` | 0.258 | same art, compression noise only |
| `m14_m68` | `Rifles/T_m14_m68` | 0.306 | same art, compression noise only |
| `m15_mine` | `Equipment/m15_mine` | 0.272 | same art, compression noise only |
| `M16_Wormpool_EXPS_Foregrip` | `Rifles/T_M16_Wormpool_EXPS_Foregrip` | 0.414 | same art, compression noise only |
| `M16_Wormpool_M150_Foregrip` | `Rifles/T_M16_Wormpool_M150_Foregrip` | 0.453 | same art, compression noise only |
| `M16_Wormpool_Meupold_Bipod` | `Rifles/T_M16_Wormpool_Meupold_Bipod` | 0.507 | same art, compression noise only |
| `M16_Wormpool_T800_Foregrip` | `Rifles/T_M16_Wormpool_T800_Foregrip` | 0.413 | same art, compression noise only |
| `M16A4_acog_foregrip` | `Rifles/M16A4_acog_foregrip` | 0.238 | same art, compression noise only |
| `m17mhs` | `Pistols/m17mhs` | 10.647 | replaced by the client texture |
| `m18_smoke` | `Grenades/m18_smoke` | 0.110 | same art, compression noise only |
| `m18_smoke_blue` | `Grenades/m18_smoke_blue` | 0.052 | same art, compression noise only |
| `m18_smoke_green` | `Grenades/m18_smoke_green` | 0.052 | same art, compression noise only |
| `m18_smoke_red` | `Grenades/m18_smoke_red` | 0.052 | same art, compression noise only |
| `m18_smoke_yellow` | `Grenades/m18_smoke_yellow` | 0.052 | same art, compression noise only |
| `m203_gl` | `GrenadeLaunchers/m203_gl` | 0.408 | same art, compression noise only |
| `m203_gl_bluesmoke` | `GrenadeLaunchers/m203_gl_bluesmoke` | 0.271 | same art, compression noise only |
| `m203_gl_redsmoke` | `GrenadeLaunchers/m203_gl_redsmoke` | 0.271 | same art, compression noise only |
| `m203_gl_whitesmoke` | `GrenadeLaunchers/m203_gl_whitesmoke` | 0.289 | same art, compression noise only |
| `m240b` | `MachineGuns/m240b` | 0.405 | same art, compression noise only |
| `m240b_m145` | `MachineGuns/m240b_m145` | 0.434 | same art, compression noise only |
| `m249` | `MachineGuns/m249` | 0.300 | same art, compression noise only |
| `m249pip` | `MachineGuns/m249pip` | 0.393 | same art, compression noise only |
| `m249pip_aimpoint` | `MachineGuns/m249pip_aimpoint` | 0.424 | same art, compression noise only |
| `m249pip_elcan` | `MachineGuns/m249pip_elcan` | 0.438 | same art, compression noise only |
| `m2browning` | `VehicleWeapons/m2browning` | 0.157 | same art, compression noise only |
| `m3maaws_heat` | `RocketLaunchers/m3maaws_heat` | 0.591 | same art, compression noise only |
| `m3maaws_smoke` | `RocketLaunchers/m3maaws_smoke` | 0.549 | same art, compression noise only |
| `m3maaws_tandem` | `RocketLaunchers/m3maaws_tandem` | 0.619 | same art, compression noise only |
| `M4_acog` | `Rifles/M4_acog` | 0.234 | same art, compression noise only |
| `M4_acog_foregrip` | `Rifles/M4_acog_foregrip` | 0.259 | same art, compression noise only |
| `M4_acog_killflash` | `Rifles/M4_acog_killflash` | 0.240 | same art, compression noise only |
| `M4_acog_killflash_foregrip` | `Rifles/M4_acog_killflash_foregrip` | 0.264 | same art, compression noise only |
| `M4_aimpoint` | `Rifles/M4_aimpoint` | 0.322 | same art, compression noise only |
| `m4_aimpoint_foregrip` | `Rifles/m4_aimpoint_foregrip` | 0.352 | same art, compression noise only |
| `M4_Carryhandle` | `Rifles/M4_Carryhandle` | 0.308 | same art, compression noise only |
| `M4_Carryhandle_foregrip` | `Rifles/M4_Carryhandle_foregrip` | 0.342 | same art, compression noise only |
| `M4_Classic` | `Rifles/M4_Classic` | 0.268 | same art, compression noise only |
| `M4_Classic_M68` | `Rifles/M4_Classic_M68` | 1.972 | replaced by the client texture |
| `M4_ironsights` | `Rifles/M4_ironsights` | 0.294 | same art, compression noise only |
| `m4_ironsights_foregrip` | `Rifles/m4_ironsights_foregrip` | 0.321 | same art, compression noise only |
| `M4_m203` | `Rifles/M4_m203` | 0.601 | same art, compression noise only |
| `m4_m203_acog` | `Rifles/m4_m203_acog` | 0.571 | same art, compression noise only |
| `m4_m203_aimpoint` | `Rifles/m4_m203_aimpoint` | 0.567 | same art, compression noise only |
| `M4_SimonOffense_EXPS_Foregrip` | `Rifles/T_M4_SimonOffense_EXPS_Foregrip` | 11.825 | replaced by the client texture |
| `M4_SimonOffense_T800_Foregrip` | `Rifles/T_M4_SimonOffense_T800_Foregrip` | 11.875 | replaced by the client texture |
| `M4_Wormpool_EXPS_Foregrip` | `Rifles/T_M4_Wormpool_EXPS_Foregrip` | 0.368 | same art, compression noise only |
| `M4_Wormpool_Ironsights_Foregrip` | `Rifles/T_M4_Wormpool_Ironsights_Foregrip` | 0.344 | same art, compression noise only |
| `M4_Wormpool_M150_Foregrip` | `Rifles/T_M4_Wormpool_M150_Foregrip` | 0.397 | same art, compression noise only |
| `M4_Wormpool_T800` | `Rifles/T_M4_Wormpool_T800` | 0.343 | same art, compression noise only |
| `m60_detonator` | `Equipment/m60_detonator` | 0.061 | same art, compression noise only |
| `m67` | `Grenades/m67` | 0.144 | same art, compression noise only |
| `m72law` | `RocketLaunchers/m72law` | 0.238 | same art, compression noise only |
| `m9_bayonet` | `Melee/m9_bayonet` | 0.041 | same art, compression noise only |
| `m9a1beretta` | `Pistols/m9a1beretta` | 0.139 | same art, compression noise only |
| `mag58` | `MachineGuns/mag58` | 0.391 | same art, compression noise only |
| `makarov` | `Pistols/makarov` | 0.164 | same art, compression noise only |
| `medibag` | `Equipment/medibag` | 0.051 | same art, compression noise only |
| `mg3` | `MachineGuns/mg3` | 0.307 | same art, compression noise only |
| `MG3_Elcan` | `MachineGuns/mg3_elcan` | 13.262 | replaced by the client texture |
| `minimi` | `MachineGuns/minimi` | 0.287 | same art, compression noise only |
| `mosinm1891` | `Rifles/mosinm1891` | 0.148 | same art, compression noise only |
| `mp443` | `Pistols/mp443` | 0.172 | same art, compression noise only |
| `mp5a3` | `SubmachineGuns/T_mp5a3` | 0.247 | same art, compression noise only |
| `MP5A3_T800` | `SubmachineGuns/T_MP5A3_T800` | 0.489 | same art, compression noise only |
| `mpl50_shovel` | `Equipment/mpl50_shovel` | 0.223 | same art, compression noise only |
| `mpt76_hna` | `Rifles/T_mpt76_hna` | 0.309 | same art, compression noise only |
| `nsv` | `VehicleWeapons/nsv` | 0.132 | same art, compression noise only |
| `nsvt` | `VehicleWeapons/nsvt` | 0.190 | same art, compression noise only |
| `og7v_frag` | `VehicleWeapons/og7v_frag` | 0.320 | same art, compression noise only |
| `pg7v_heat` | `VehicleWeapons/pg7v_heat` | 0.244 | same art, compression noise only |
| `phonedetonator` | `Equipment/phonedetonator` | 0.075 | same art, compression noise only |
| `pkm` | `MachineGuns/pkm` | 0.310 | same art, compression noise only |
| `pkp` | `MachineGuns/pkp` | 0.226 | same art, compression noise only |
| `pkp_1p78` | `MachineGuns/pkp_1p78` | 0.220 | same art, compression noise only |
| `pmmd63` | `Rifles/pmmd63` | 0.272 | same art, compression noise only |
| `ppsh-41_drum` | `Rifles/ppsh-41_drum` | 0.232 | same art, compression noise only |
| `ppsh-41_stick` | `Rifles/ppsh-41_stick` | 0.190 | same art, compression noise only |
| `razorwire` | `Equipment/razorwire` | 0.336 | same art, compression noise only |
| `rdg2_smoke` | `Grenades/rdg2_smoke` | 0.118 | same art, compression noise only |
| `rdg2_smoke_black` | `Grenades/rdg2_smoke_black` | 0.052 | same art, compression noise only |
| `rdg2_smoke_green` | `Grenades/rdg2_smoke_green` | 0.052 | same art, compression noise only |
| `rdg2_smoke_orange` | `Grenades/rdg2_smoke_orange` | 0.052 | same art, compression noise only |
| `rdg2_smoke_purple` | `Grenades/rdg2_smoke_purple` | 0.052 | same art, compression noise only |
| `rdg2_smoke_yellow` | `Grenades/rdg2_smoke_yellow` | 0.052 | same art, compression noise only |
| `repairtool` | `Equipment/repairtool` | 0.052 | same art, compression noise only |
| `rgd5` | `Grenades/rgd5` | 0.231 | same art, compression noise only |
| `rockdecoy` | `Equipment/rockdecoy` | 0.147 | same art, compression noise only |
| `rpd` | `MachineGuns/rpd` | 0.310 | same art, compression noise only |
| `rpg26` | `RocketLaunchers/rpg26` | 0.360 | same art, compression noise only |
| `rpg29` | `RocketLaunchers/rpg29` | 0.193 | same art, compression noise only |
| `rpg7` | `RocketLaunchers/rpg7` | 0.172 | same art, compression noise only |
| `rpg7frag` | `RocketLaunchers/rpg7frag` | 0.200 | same art, compression noise only |
| `rpg7heat` | `RocketLaunchers/rpg7heat` | 0.172 | same art, compression noise only |
| `rpg7tandem` | `RocketLaunchers/rpg7tandem` | 0.155 | same art, compression noise only |
| `rpg7thermo` | `RocketLaunchers/rpg7thermo` | 0.187 | same art, compression noise only |
| `rpg7v2heat` | `RocketLaunchers/rpg7v2heat` | 0.210 | same art, compression noise only |
| `rpg7v2tandem` | `RocketLaunchers/rpg7v2tandem` | 0.153 | same art, compression noise only |
| `rpg7v2thermo` | `RocketLaunchers/rpg7v2thermo` | 0.187 | same art, compression noise only |
| `rpk` | `MachineGuns/rpk` | 13.133 | replaced by the client texture |
| `rpk74` | `MachineGuns/rpk74` | 11.713 | replaced by the client texture |
| `rpk74m` | `MachineGuns/rpk74m` | 0.204 | same art, compression noise only |
| `rpk74m_1p78` | `MachineGuns/rpk74m_1p78` | 0.225 | same art, compression noise only |
| `russianbinoculars` | `Equipment/russianbinoculars` | 0.208 | same art, compression noise only |
| `s5rocket` | `VehicleWeapons/s5rocket` | 0.161 | same art, compression noise only |
| `sa80_bayonet` | `Melee/sa80_bayonet` | 0.117 | same art, compression noise only |
| `sandbagwall` | `Equipment/sandbagwall` | 0.661 | same art, compression noise only |
| `sks` | `Rifles/sks` | 0.236 | same art, compression noise only |
| `sks_bayonet` | `Melee/sks_bayonet` | 0.155 | same art, compression noise only |
| `sks_pu` | `Rifles/sks_pu` | 0.258 | same art, compression noise only |
| `sovietbinocs` | `Equipment/sovietbinocs` | 0.270 | same art, compression noise only |
| `svd` | `Rifles/svd` | 0.243 | same art, compression noise only |
| `sz1_explosive` | `Equipment/sz1_explosive` | 0.193 | same art, compression noise only |
| `tank_frag` | `VehicleWeapons/tank_frag` | 0.148 | same art, compression noise only |
| `tank_heat` | `VehicleWeapons/tank_heat` | 0.140 | same art, compression noise only |
| `tank_smoke` | `VehicleWeapons/tank_smoke` | 0.122 | same art, compression noise only |
| `tm62_mine` | `Equipment/tm62_mine` | 0.292 | same art, compression noise only |
| `tnt_1lb_explosive` | `Equipment/tnt_1lb_explosive` | 0.198 | same art, compression noise only |
| `tnt_600g_explosive` | `Equipment/tnt_600g_explosive` | 0.228 | same art, compression noise only |
| `tt33` | `Pistols/tt33` | 0.154 | same art, compression noise only |
| `vz61` | `SubmachineGuns/T_vz61` | 0.174 | same art, compression noise only |

### Icons without a client counterpart

These files stay unchanged: the client has no texture of their name, and no client texture matches their pixels. No class is aliased to them by the client rules; the ones named like a class keep resolving by name.

| Slug | Note |
|---|---|
| `40MM_Proj2` | no client texture of this name; its pixels match no client texture either |
| `40MM_VOG_Proj2` | no client texture of this name; its pixels match no client texture either |
| `CROWS_M2_Stryker` | no client texture of this name; its pixels match no client texture either |
| `M4_m203_ironsights` | no client texture of this name; its pixels match no client texture either |
| `ak74mgp25` | no client texture of this name; its pixels match no client texture either |
| `aks74m` | no client texture of this name; its pixels match no client texture either |
| `c7a2` | no client texture of this name; its pixels match no client texture either |
| `c8a3` | no client texture of this name; its pixels match no client texture either |
| `c8a3_m203` | no client texture of this name; its pixels match no client texture either |
| `g3a3_zpoint` | no client texture of this name; its pixels match no client texture either |
| `hk51_zpoint` | no client texture of this name; its pixels match no client texture either |
| `l132a1_smoke_blue` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `l132a1_smoke_green` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `l132a1_smoke_orange` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `l132a1_smoke_purple` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `l132a1_smoke_red` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `l132a1_smoke_yellow` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `m18_smoke_black` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `m18_smoke_purple` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `pm4_igniter` | no client texture of this name; its pixels match no client texture either |
| `ppsh-41` | pixel-equivalent to client `ppsh-41_stick` (mean alpha difference 0.19) |
| `rdg2_smoke_blue` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `rdg2_smoke_red` | alpha channel identical to the client `m18_smoke_blue` silhouette (the colour is the archive's); no client texture of this name |
| `rkg3` | no client texture of this name; its pixels match no client texture either |
| `rpk_bananamag` | no client texture of this name; its pixels match no client texture either |

## Provenance of the client icons

Source: `Squad client build 26005399` (Steam app 393380, depots 393381 and 393382 of manifests `6133854141110418572` and `8509449628493661206`), the asset named in the second column inside the container `SquadGame/Content/Paks/<container>.utoc`. The third column is the sha256 of the texture's chunks in that container, read with `retoc get <utoc> <chunk id>` (the `ExportBundleData` chunk, followed by the `BulkData` chunk when the texture has one); the fourth is the sha256 of the committed file. `scripts/weapon-icon-provenance.test.ts` hashes every file listed here.

| File | Client source | sha256 of the source texture | sha256 of the committed file |
|---|---|---|---|
| `kits/category_commandsupport.png` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Roles/T_role_category_commandsupport.uasset` | `be97f06d7a821abe3cf42e823e968cf91b6309fdf3f8b39bf5baea135c1fb41d` | `abfd4c1bff6da9b3ed1393caef380c74ed5686380604bb25b39b688a350c6e74` |
| `kits/category_directcombat.png` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Roles/T_role_category_directcombat.uasset` | `7705ef37a7f13227c621c1da91fd9be3723ecca403f6b7d6c1c6694bc86977f7` | `99506dec092ba36490e34160945fb3802cfe4465b1af13f931c007c08fc04c1d` |
| `kits/category_firesupport.png` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Roles/T_role_category_firesupport.uasset` | `d579c5ba3fdd4f2bfa41eaa697eb599d3de556d17c7c8c8cee8b247f9bca4ca3` | `da7e3c5b1044949ad7527bcba5770b0c54fdcb50dc0958d03fd7edf9bcb2dad6` |
| `kits/category_specialist.png` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Roles/T_rolecategory_specialist.uasset` | `64d5725547edb1c7f58a71bd468c085404e804a7091a14e237f2139e90d1bd31` | `f4f49f79b35f47428e9376647bc4cf70e311649aca72ab47fc827cbec562a627` |
| `kits/dead.png` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/Roles/T_role_dead.uasset` | `6444fbabab1887c794e6fb601702ab2d982768425e9e2610b323c5b5a637bd15` | `cccfe66e0cb1696d8fb36736def73fa1abb2e9a9546da2080e5ad51177d669e1` |
| `kits/sniper.png` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/Roles/T_role_sniper.uasset` | `183555aee167f84dd1c16f024283d76c68c08f3327f444558c2057413f7f77aa` | `92dc14566a056c8161adadbecd1f0799ee441df766c314823a1e1d809f617595` |
| `vehicles/AA_Front.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/AA_Front.uasset` | `748f4621052a20f548cc95b4cfe4f6ae6ff87c99681fb09fbf4afbc8be0e71bd` | `35e9459bcd0b6fcdfa51e716c3f90ee70d66aa1fd9bd41c18b4ac0da09b71138` |
| `vehicles/AA_Side.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/AA_Side.uasset` | `5953f9f7328c4d5bfafd1e0b0c6b1dfeff5ba3609bb85ca836997707c1de17dc` | `bf2be9beb1acd05647fe2dbb7133917a6015180547de2adb7ff8a5b5104de01b` |
| `vehicles/APC_Front.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/APC_Front.uasset` | `b0620de68771cb67d92e69ad3c3a9a613d7b9b70ee0d5b95c3bbfd50be174850` | `16164dc17a9fe0f5210b52c1c6834dd39f6463afb6ab67539c12b1c869d7f7ab` |
| `vehicles/APC_Side.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/APC_Side.uasset` | `e4c55136c0a5a72be895621d82971b93798826a52926a457b9020dfc236a0880` | `c262f645f4651a791a466ae7c434eeb93f11a5c45cb8bbfc560e21d0dac261af` |
| `vehicles/Boat_Front.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Boat_Front.uasset` | `e4256d6f07fc5f074329accf12b5f65e393b9473eafd5cc238f82001aada9ca9` | `3452a347aa9a538e1109fd3cd4b7fe1fb84d523330785557846e9a8dfb821324` |
| `vehicles/Boat_Side.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Boat_Side.uasset` | `c346340dfc401fa685b4669b28230b4346fb7098feb4b34d6eef6551a30da194` | `8d43d541ee371da6db1c781e8189c2bc23edae545e30cb8f55f7bf0ef981cea5` |
| `vehicles/deployable_ammocrate.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_ammocrate.uasset` | `17af75715173a8acf571be4e210270b56ef4b682667306e271936b7177adae87` | `aea88f4d06e88c16f6684e9b1c80595c2528bb73a2c61fdd265e8f656bd0e14b` |
| `vehicles/deployable_anti_tank.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_anti_tank.uasset` | `ef8313f49d34da267d18b2ec89c21af481d43ba6b9d775b8350d1b7fd0fbbbfe` | `c8e6231d7ba41bf5b9f3a8e9a391d4405ee591eb31c48851c02ad2a4d8d69d81` |
| `vehicles/deployable_anti_tank_gun.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_anti_tank_gun.uasset` | `1744b8492fcf7426a9a79c3a854517d05302e34d5d797b0cbd8937f360c378c6` | `29934eb2fa9a6dd7acd0817109b11c478077dd51dd02b8946c2f812d37c9bc7d` |
| `vehicles/deployable_AntiAirGun.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_AntiAirGun.uasset` | `e8461687e71a07244af2fe2c4a81d9dd1583b5c7cf2b5991acb5d81243d1df7c` | `eb655f43eb54a56e7fd0d1b61d31647d0eb7c994fa6a9f9045af95e29cb3a7b3` |
| `vehicles/deployable_fob.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_fob.uasset` | `76b065d24069284583a54c6c4f26ebbe525388bf98c0ae02e3abac827bf45091` | `193fa143188c74a1ec22dc4f965d7497d5b496aa93eac14fb1f1b89bc934bd46` |
| `vehicles/deployable_GMG.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_GMG.uasset` | `3a1f24f2e527bacd0a8713b93ae9f87935b904e780d3095d0a23970646f25490` | `81088a61ed49d7b010a3a2b352d00def1ff682b199c9f78365a335e28591b30e` |
| `vehicles/deployable_hab.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_hab.uasset` | `de5fea51a5b3cc880e7599ac04f1202c3be8f8c4f85b490d40f5aa7b05f7462a` | `47e7d339aabfabec6db6f8912812a9557a861c77e0a3cd679db27432b5c2bee7` |
| `vehicles/deployable_helipad.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_helipad.uasset` | `74fcf2be689912d03c34a8da4634548e6a8e8a108951f7cd49290e3b0ec8a6d2` | `b22592839f210e489b01a86221bc61e8b80e4d9307c9f64faab191c54d02a75f` |
| `vehicles/deployable_hellcannon.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/Deployable_HellCannon.uasset` | `d301515cd918a8c5abde6502f4aa2dac7419b55c1c13141cdcf6906a22a9c50d` | `c6f2c08529dbd8b121ac20d543909cbb9081c3bf305210d7e362ae963a974a1c` |
| `vehicles/deployable_HMG.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_HMG.uasset` | `8b5ef022bc6a9915220394fc8c037a75a79ea28ebb74e59fbf078ce8c94efbe9` | `bbdd0790741f18e8666dc97725cb68576c9bc5b430c025410b8e34d63dc15455` |
| `vehicles/deployable_mortars.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_mortars.uasset` | `eb1949ddd9c9cb71074368fdb6facc649035300cc4405c5684a8c2d9615f7753` | `99ffd3bf414bd43f997d6b6dcc690233e4ec32aa6a1c50cfc06568eef46327eb` |
| `vehicles/deployable_repairstation.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_repairstation.uasset` | `7cef9663b3dc97201493cf861aa49d50ead410835ebe50fd28f7aa3e39b270e4` | `da4b58a55862ec0ce162bf6686053aa8cddd9e7ec42d4c3f7a33207d94266e9c` |
| `vehicles/deployable_ub32rockets.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/DeployableIcons/deployable_ub32rockets.uasset` | `888198faf021160ffabdb0db5e8fc4477cea3d9b37d4ac4f21cca554b7566a19` | `38e27325a24525b84860edac11a90b08bdfde63d371f2b6d4f6f44da182f9cc0` |
| `vehicles/IFVTracked_Front.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/IFVTracked_Front.uasset` | `69d108c6b042275a0c690d79c2c7f9ae9f3d2f6b8a9276c20e3d2e1ada4220d4` | `1184abe7fa0c4b0718fb31f5bcf3b80bb6e8bde71c066fb37825ee83b896bd5d` |
| `vehicles/IFVTracked_Side.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/IFVTracked_Side.uasset` | `16f24e55818fcbd8534a83b6feb51ef2d4d83953899b821bbc426d4c5d7fa9f7` | `6ed29725107d4a3891390ade3832d218dafbe9c97468009fb8af08451d04b2e3` |
| `vehicles/Jeep_Front.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Jeep_Front.uasset` | `9dd818c27a3c3ab108d257385d58af87bff1a8ea043ebe2c52f315f5328499df` | `92bdaa2f95cd5f32455c60563f5d2b0468bd72bd1130d033e2048ea698ee2ccd` |
| `vehicles/Jeep_Side.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Jeep_Side.uasset` | `f05fe3ae9eb8b73e5eac44bb80627328031d50b0bda76b4bb7fdae303b1fe209` | `c1c63150d71050e6b87bc5a32dc5a57f5ebeeb162ad500c1ac2065271ad52e1c` |
| `vehicles/map_apc_open_turret.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_apc_open_turret.uasset` | `4ae5ab972402fb665cd3140c8fb282594ba071ee29fc66bcd8362e7c9fe57598` | `0d69ffaf2826c3a7ecd44c857974ac5104edc6834105ccd4a3e347dc9e23e86f` |
| `vehicles/map_boat_logistics.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_boat_logistics.uasset` | `f295643c28a9f80a321a03400f1355ac790c802f124f239d7f19a5d80562bb40` | `01dcaf402fbe4e32aad523f721e2158719bfd7d5007bc5d35a6356a2f1a2424a` |
| `vehicles/map_boat_openturret.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_boat_openturret.uasset` | `99694f53e7879e3ace2fb2b4953ad54aa84db5a6c06afd8c686db2d542d64538` | `0c12b67fded547ebb62357f118ee13c473388ba3880297e320481d21ab73fdb8` |
| `vehicles/map_handhelddrone.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_handhelddrone.uasset` | `02abbb2d0b2320d2642a74c4c682e5361efb4488d6619516d985a387172edb4c` | `12b69cbb55bc09bda06b49b05a870213e15abf9dd91e09b1b8eb839a9cdd1e89` |
| `vehicles/map_helicopter_lightcas.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/T_map_helicopter_lightcas.uasset` | `e767699a2b64923416b64de076b4356c552bcc3c9d880377e44ec878ea5e6c14` | `ccf4894b05b2e50021418cc5ed9b4a8542f4088879329f1e176125c5ddacc2c8` |
| `vehicles/map_helicopter_scout.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/T_map_helicopter_scout.uasset` | `af9ac2d441f0fe4cb0853eb5a40f3cbc477bbbecc08267c30a68773a1eb480ab` | `1f3ccc3d170130e3cc3d7029899e46a37ae731e939e2a14ad1d409d1f01fc9d0` |
| `vehicles/map_jeep_antiair.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_jeep_antiair.uasset` | `4f69cf116e19d5db35f6cc00816e6ca35b7e67412fb0623a76368e2847c4d0b1` | `f8a754eb3a3d4e17ca807e607594d721ebd3c7a5e6a2f4b8c5dc330ec2ec7d6b` |
| `vehicles/map_mgs.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/T_map_mgs.uasset` | `25b930dabc4b891e285ff688b8f6556189aa3a2d80d7bf5e16a9c6f70fd4725e` | `e52ce52a5f0bc4cc8280235627f4993f09520bf9023668b0b00a47df83a4fea9` |
| `vehicles/map_trackedapc_artillery.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_trackedapc_artillery.uasset` | `893511381b37eebaa33909a4911de50ecd47fd6c1c8cd711ef3a0a025c0ae824` | `95b8fc00cb1b5e638f194dd4b27a3a7df4bacebe2f54cc5777dd1cbc7c0f291a` |
| `vehicles/map_trackedapc_logistics.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/T_map_trackedapc_logistics.uasset` | `cf542c71161449fcc55c372c699e980a6cbd0eedcd56c321939abe34ec17bb21` | `c66a666d1ac9a28be221fd77158647b257bbc6b43f767f89edd973be15b0804e` |
| `vehicles/map_trackedapc_msv.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/T_map_trackedapc_msv.uasset` | `d901e6a0cfa092f2f2fb820f9a737d2946e6e42a0126d37df2bb7c8d1f6e68af` | `c5b8da5b00c42fe2759d5b494adbe6bb5952c11c9493b92e330890646e6f8c33` |
| `vehicles/map_trackedapc_noturret.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/T_map_trackedapc_noturret.uasset` | `78e843d544a5d132e46cb287b82848b0f0571359e1a796a8686459a26dc83330` | `61e9142271161979d0fc69fef7d76ff432f7f8bff577fe7043d33268ba09a348` |
| `vehicles/map_trackedrecon.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_trackedrecon.uasset` | `2503785db975fe1a507a111f880822e1f608c01e66ca14f32876c32ec6bf5b66` | `fe961d007697d3a1a310fcd3d71f9bdbceb254bb5bb41de4b74df3875cb30a0f` |
| `vehicles/map_truck_artillery.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_truck_artillery.uasset` | `41dac9c11b3d42c6e1ec4ad1debb5784e318ed96aaebd89fdb6fd410d2ac1464` | `1be4fc92f091e80964eff23fa7cfc23fc573d5aa59895645ab02113e759d32a3` |
| `vehicles/map_truck_transport_armed.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_truck_transport_armed.uasset` | `dfceefecd011aae3307e9e1960b47b3bf2c7f3388feadf642bfa3aad751c163c` | `932736490691244082e1ccfbb481c34b845f9891f69c57aac281fa67d181c07b` |
| `vehicles/map_wheeledrecon.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleMapIcons/map_wheeledrecon.uasset` | `6592ced7576281a640de8d058b88d6d36d0176b82d2c35172a45b7d218156e91` | `260a8bdcb0b360200c20c30b6ecb445c587d01e613af38c1545e60e3023f92ca` |
| `vehicles/Minsk_01.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Minsk_01.uasset` | `9b9cddc729cc8b108c3e051313844afe55e1f8dd3ecb8eff5cc6a85dd1652486` | `15d9d61ca8812d206cfb9ee8100bf4e2721af6afcae817f52102e856698c8986` |
| `vehicles/Minsk_02.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Minsk_02.uasset` | `28925451cfa8917218e77eb34740a04f4c015d1dc313d8e083544b922861897a` | `ce8b9aba8a22a51ebf7274666878e54482b44d40d85151873a8315f699886b5c` |
| `vehicles/Tank_Front.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Tank_Front.uasset` | `cdb1eeaac298846489cb3dcb8133e1d8bbaec379330a91b13dea0112a136589a` | `d0ae7d2984ed7329edd2c2a5f947fe5f63f764c0ab8ccef4203d25f037722636` |
| `vehicles/Tank_Side.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Tank_Side.uasset` | `27a595932cfe87fc3263f2a21a30786af877b249870b334096b8740264e4dac4` | `63ce0aafaf1b168fb86db36394e7199770e5ec16d871deba9db2821d14096e9a` |
| `vehicles/Tracked_Front.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Tracked_Front.uasset` | `00f6fd3715818bd0ff0c3ea11d12b254187b94e7b8b9f19acdf561ac9f254053` | `b1b3cd504706aa699c474ebe6b076476222acfd3cd1500eda0c0a63d6a4ba722` |
| `vehicles/Tracked_Side.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Tracked_Side.uasset` | `53775259550a273b56d0ba03a48960b68e6a6d12ecfa09df32fbae8037726a3a` | `9afa3281f3e827aa9b7c9c5d49cda75e015a4ea5fb97270f66875bf5686da6d4` |
| `vehicles/Truck_Front.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Truck_Front.uasset` | `ec6c628af8accb0c89312a1e1f19c72930f728db13aa258967a247723c11aea4` | `7aa8c81279b8ba0e0b9ba6841ed047140b3e8b6384da26170341b563e1b885b0` |
| `vehicles/Truck_Side.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/Widgets/Vehicles/VehicleSpeedo/Icons/Truck_Side.uasset` | `78aeb298368cccdfdcd14a2d91d9c4f737e3d68285522e0ddb7a32e220e2d6bf` | `f24d2645aad03632ac7824fb273b186e3e6f4b6a57bc0edf1242b17dad3de188` |
| `weapons/40mmhedp.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/VehicleWeapons/40mmhedp.uasset` | `cee2c39ef381837a90bcdfb39a13d696952ce2f6c3e9efe93e0fbcbe1abfd9ba` | `2ae79993e26aa2648d3c0f6578cd8b8fdb6956ff11f292f11d08e283490cdbc1` |
| `weapons/adff1frag.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Grenades/adff1frag.uasset` | `f12e6905d842793fcf0d8474ab17efd41d3ac38461376d0fdb735e06afff9a15` | `eac1b1f4660cb98ef8cfbf68b2afba44e400874d7b9ad991d86b0cf3c7f4be68` |
| `weapons/AK101_HNA.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_AK101_HNA.uasset` | `c9430fcd422bbd99933bd5bbf13d9a5e393162acb54f48b38e9b8268403a5bdd` | `abcff370bb6375ce67b572af00e71a1df2909707aec9b82db8160075b6759eb2` |
| `weapons/AK101_Ironsights.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_AK101_Ironsights.uasset` | `fab412c9f6f655838ada35fdd784cfb0fff87d3a728991a2a10e08ea11165ea3` | `4e2c3e06961117a009e446e94b69a9bfdbfecadf7eb919b4875300ebd38be726` |
| `weapons/AK101_M150.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_AK101_M150.uasset` | `e6fe9c2be51631176b2096eb692a0761851ce7cfa898164e8c536f3c072aa848` | `12c8dc1cc301b08da80e962d343a458606965199ad982952ba1db57b0de9c110` |
| `weapons/AK101_M150_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_AK101_M150_Foregrip.uasset` | `9a3ef37a49b78d1cf39fe01a543040f6b069a17416cd3ea2d08ed4028f103686` | `d1c1256039cc8036fb3f12b13494d0aa1741ee52868d9053266decb5fc06ca68` |
| `weapons/AK101_T800_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_AK101_T800_Foregrip.uasset` | `729fad43d4894353563a94e400e4cd16a29c6c60c7d009069c5e1b8d5ceaadb0` | `3f2b70ac2b67f2ba442467ca77f611d3663821a2442c0642267e1916c069857a` |
| `weapons/ak12.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak12.uasset` | `b8c54411ef7aea1e566e56eb1798a8356c520717f7c51729bfe9ac359f3a94d0` | `20e77970cd4a747867e565feba587912d6862aa81c3b0bcca480f83822fb59c8` |
| `weapons/ak12_1p78.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak12_1p78.uasset` | `1e15e30d4f2b95bac77101f24d6308d474db30ea878a04f76f2a5c165d9e58b9` | `ef38adb87dd8209e6399df70de131ba791d254bc80abfd38bf6ff650051036fa` |
| `weapons/ak12_foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak12_foregrip.uasset` | `6fc00e87ced5406e7b2c8e2dc3b098c628f6a067003b4b82a48f35454b1514d7` | `848e042217cb6421ecf6c8b3a7b33f47e3c2aaccd932732f57ea407378bfcd3d` |
| `weapons/ak12_foregrip_1p78.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak12_foregrip_1p78.uasset` | `01396bf24329ebb5a778fddbc3f2a78cc56ff5c39ecdc2f0ff446abe217baebb` | `3b2caffbba8991ed1e3534b4959d349a225c7afcdd86e26a38a8a38a354b1354` |
| `weapons/ak12_foregrip_reddot.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak12_foregrip_reddot.uasset` | `67fc0dcff4a0eecce02aea24dc60d305b76687f2793ea43c7205724c8bfdd939` | `1264a564faa9dffce940afe8abf1bb1885b22cf2ffdb8e38dcf4070e989e9a51` |
| `weapons/ak12_reddot.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/ak12_reddot.uasset` | `a5f422e48986630506bc2f73a89b3eb0017b464fce464646c321ef926e0a8266` | `90843c315e955c0c60bca7289dbc01f250a635c2873a7b779014f6207734b45e` |
| `weapons/ak12gp25.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak12gp25.uasset` | `e5631d19ea8a431a73bf4ee8b9f043242da006d7f31dd27d4d0db86f9cf65609` | `0574eafcc94b4987cfd44d28638e0e7ffcd5309cefed3dce480491073443ce6d` |
| `weapons/ak12gp25_1p78.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak12gp25_1p78.uasset` | `ec1a81e09abe1e358ef23df2a17c6271e6a41c4429a70d0607d7d07b3d6c9a3f` | `72683d98d88fa187162c06d81b6c5edf94f9cb410773f74549e8e574954e6169` |
| `weapons/ak12gp25_reddot.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak12gp25_reddot.uasset` | `fa6680f2b0c527aa1b6882fdb3ac63f93c3afc041b06faf4af1e053a3b6ff296` | `1d863d86cadac718ad2913f8744482545d9bef05058f5153cf309597625fe89d` |
| `weapons/ak40gl_bluesmoke.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/MPT-76_AK40GL/UI/T_ak40gl_bluesmoke.uasset` | `59f5cbdcd1bc895c2d4e83e94d6c4ae667b085aa6049c07f31a6c5837e9a3763` | `3c7c7fbe145dbc5115bdfd72417f39a015c73ae47ed55c9a8f261b7556bc334c` |
| `weapons/ak40gl_he.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/MPT-76_AK40GL/UI/T_ak40gl_he.uasset` | `dfbf6e19e2970621cb3975ebc08da45030331f5803beed3e386d26d261202ed9` | `f49c6352f654ae0b072caf6c7e167915274b23d66f016a863b11ae6010e71982` |
| `weapons/ak40gl_redsmoke.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/MPT-76_AK40GL/UI/T_ak40gl_redsmoke.uasset` | `7f4568b04c0de622968779fb937084c99d2ebb2cd4cecb31f49e760164f7952a` | `ae6562668bf8fc566b3e6092a1c99b30147ef7bc2ccb3bfbab6eaf30fb078f06` |
| `weapons/ak40gl_whitesmoke.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/MPT-76_AK40GL/UI/T_ak40gl_whitesmoke.uasset` | `d1169c8d655655afcf85a88efbb137f3368e09bdaa5927c6cc0e1db12ea81669` | `ef4b6c7652fe42e09c02c9b04ee85b221e41526e4c2b4caf41ea93afce100844` |
| `weapons/ak74_45rnd.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/ak74_45rnd.uasset` | `eb48aa338726bf19933a7bdd21ca9ca86bfde95053dc36bddbb749ddab5b0e6c` | `9ca675b7c5ac1268c1b060b704e9e4fe327484e4a5c76572a527930889c126d1` |
| `weapons/ak74_exps.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/ak74_exps.uasset` | `68e855bdf5f5388c35a0ebee575c8132effb608a9c52cab63b26d48420f5264e` | `4c24714ba582c5f8d8218a686275c55036b5e98209119df06ad0375dda003792` |
| `weapons/ak74_m68.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/ak74_m68.uasset` | `fceb4fe731c5504c64ac54b2cf46d513149fb860264a6f3d237e2ba0dbc4b7a0` | `bc467d2c38cae89825342e2e931f7385eef1149ceeb05df709a6554555928921` |
| `weapons/ak74_okp7.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/ak74_okp7.uasset` | `e3dd8f3ad180888bc9af06074ba800f4b1f44c8dd24aed628c04222b2b3e111b` | `19d27774e2279fc5fe2cbb1aadae697eaf92d589c7322bdfde82dc5e06cf9c2c` |
| `weapons/ak74_Yoloson.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/ak74_Yoloson.uasset` | `48b617434b93443b7ba9d807f0c6ac0c1fb1a9fe9b78b59aa01029de326785ba` | `8f93e0b437da85b3c96fed0b55ec5ab84b14bd452240a928e52d21a7921e7566` |
| `weapons/ak74gp25_1p63.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_ak74gp25_1p63.uasset` | `7e76a58d1f1e17d135aff4cad6d7b5de10e5d7c0a8df3db97a0411438ed11bb7` | `54545f02234856cf3d2aabebf3187dc2709053a8b2554e5077859042eef808a3` |
| `weapons/ak74gp25_exps.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/ak74gp25_exps.uasset` | `29fb9fa84488c9c86064d050ba0982c774c51fd9776e926d03e7b4b5975ff18b` | `1d568420439fbf94ffccc71cfdca5654a8aedaa2ac4bda0a14dc915f654615f1` |
| `weapons/ak74m_okp7.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/ak74m_okp7.uasset` | `053a12054fd9e8c0897922b097d897b5feb1d96408a436774c50b4e2f0a5991e` | `d6a7432cd392a22a52c89cc3ca5defc495b7ff451ad10bd5e3eaa3b5a71a499b` |
| `weapons/akm_drummag.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/akm_drummag.uasset` | `81af6e43fc76bac4c34f9e46fa0df942c94533542c157b7b1dba4993ad5560d0` | `9041374089580e63bef0981c18becc5651029780c57f8ff1f3df00535f944cee` |
| `weapons/aks74_1p63.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/aks74_1p63.uasset` | `34f67cbc39cfb53752719e59bdc4d409787c219dc61ae406229fd47158808f76` | `a588322053cd2dc44669325ab64ec46ca599ab23fd04f3a4e76d72fa67ac5de5` |
| `weapons/aks74_PSO1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/aks74_PSO1.uasset` | `6badde4faa7b57d462de090bc299774e7f7d667c5ba94f023f153b3bb2d5a6fe` | `92b068988e9cbf26f3ffc12c380a7d161499842b222c748841d01df0663404cb` |
| `weapons/aks74u_okp7.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/aks74u_okp7.uasset` | `66c6bba9825e0e3f967927e8da38b0940fd8ae6a9037a65c261cc63d0e5011c5` | `4403566d4de6ab9a9b345f78cf8d6221b9199261e3afd039033b6e3b42a66c37` |
| `weapons/aks74u_Yoloson.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/aks74u_Yoloson.uasset` | `c777a9e1c389cf8e2fb38ef73a6d41542b5dff1c31e9b3bfa7c95363f16df4b7` | `9ba86b118f8fe2a73ba318bb2dd5accaf98f1adebf5fd69938645923a5790a0b` |
| `weapons/asval.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_asval.uasset` | `256ee7114843ff9e772859b786bfa6d0956aa548b18650f7d38ed4f09314b5e9` | `2cfa60e8d766b0e8e719f21c0e8c007280bda6e4ba56e9d73e938a4484857c43` |
| `weapons/asval_okp7.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_asval_okp7.uasset` | `5a35e9f4f85207c13fd9820880182b79ba9a3e4b8f678f8b41797e3cce290eb9` | `3301c9ed6fd06637a88ce5bbb7557cf1266aa41cc83bae679bbc551e7ef93292` |
| `weapons/asval_optic.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_asval_optic.uasset` | `c82cc901751e0c68fafd7ba15a7cf48bb18bf619c99458bd09b66d806d6024cd` | `e82c754f0f1a2aabcdce1331af57f4b56aff08dea824715f6d7b10267e4c46bf` |
| `weapons/at4.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/at4.uasset` | `52152f8cda137ba025a8e0ebd17acbd78ef84b2a120660de6edab5e272da6b95` | `9fc6c1b0226ce2b7b02aff3126de9a21d2102c3f2a3abf0ed75d4592bcd89cbc` |
| `weapons/Bangerite.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Equipment/Bangerite.uasset` | `58a0376f154fdf36d93c551eea347a0ba9e30dbf751ab990e9d10c0bbf14f11a` | `fea02ca8f249005d816f5d126bfbc0d65a21822b50affd061805a0d820800cd5` |
| `weapons/Blank.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Blank.uasset` | `7dc8f8ad51aa192213af3678a4b68dac877fe586ec6c6df2e4265195f45416de` | `dfae12e8b638db3f8ea41a66e361e2533895acfa738edfb0c8428e10eac5662d` |
| `weapons/Browning_HiPower.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Pistols/Browning_HiPower.uasset` | `50ea29505c6ee752c5bd2fbd2854d6bf651c0aa86302000534c609873d240ba6` | `1c8f361f3fa77e9847d5fd877c3227f881ff5f89f3064079ed1406445c5df10e` |
| `weapons/browningHP_CAF.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Pistols/browningHP_CAF.uasset` | `bc2cc1ced2f3d56bb2a2d2c0994f3b3fcde58a3be42eef14a6810ffce572b8fb` | `e9232d949ff22ce43b00355188818430e2fd3472e1df4a8ede1e733e665d161a` |
| `weapons/browninghp_tex.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Pistols/browninghp.uasset` | `8b715cc8254f4d1dbc201c78ae2b63f2d20bfa5482220a1c93db3d9f96f6278e` | `66e2edf0892e621abfb9c9a91b635dce7ba338f6fe2cbcc47b998106f0f876a6` |
| `weapons/c14.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C14.uasset` | `22472c49ae33bc556d01028043173ccedca27c20504e486c51fae0e407212860` | `9ee9a4dedc1f653ac135e2a6c0af5c93e3731e8bdb2dc27cff808f2aa26ebd0f` |
| `weapons/c6a1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/C6A1.uasset` | `37e94790f1503565a42da05e16389f1a737a8cab6de2ba63015c94c60ef2934a` | `bb12128bd6daba100835048a4ff7ac327340b67c41819d7ae1d1c63b444c3c38` |
| `weapons/c7a2_c79a2_foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/c7a2_c79a2_foregrip.uasset` | `e9482911cc8646220bb8a180542c99ba7b3eb9e3b2175963bd0b932c130880f3` | `7469096e89801e930c79d41e24bdf64ae56d2b8da3f2e4e3bf6c1f224b1bf2f6` |
| `weapons/c7a2_eotech.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/c7a2_eotech.uasset` | `4abd772afce6c119eb304eb6eb2ce97a1ea68271c7e9a4291318e23de9a5adc2` | `204affd64def8cb391eb70ce3d9dc72afe2e3a6995cbed62d4a7f065637f9c65` |
| `weapons/c7a2_eotech_foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/c7a2_eotech_foregrip.uasset` | `0a73aa13e727509bf03decff820bf0ce9cd0a424d014bf76719de52c0134cea7` | `e6bfa3ed950788e639f884083e03ec406d5612a312b5a3cc1655b85513318cf2` |
| `weapons/C7A2_eotech_m203a1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C7A2_eotech_m203a1.uasset` | `c4e949831d8b9b52aa5c09dafcce251cbfe5fc723bad13d5da56d4572e0589cf` | `f35b68123940d282f6c063601b5a195634dc5d497cb9ab6ad42a0a25331886ee` |
| `weapons/c7a2_irons.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/c7a2_irons.uasset` | `ad912ad1b6ee3e99610391ed97f6afbc7b546bcf2cb6a99b735d3cfc5fdf23a1` | `017e41d130cf561c90a6c368f1f6d00cd1facda9c40ee2f0d28946712922d5cc` |
| `weapons/c7a2_irons_foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/c7a2_irons_foregrip.uasset` | `8081040dc10dfc22fde61f9d62501ae3cde52bcacbd8ac3feeba5115bd7136dc` | `94a057674d9505f3b97b86fb0dd7e1814c8f7b51e50b86cb46aa5ef05542fc62` |
| `weapons/c7a2_standard.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/c7a2_standard.uasset` | `c9959d13666a16b50c0f6773b4478a0a726d9915a4da04c91477c31c00e7df0b` | `7fb56afcd7f4612a32f5a1ab4a212655983a0cf96e9316b9e9e1b51bcfcb9e76` |
| `weapons/c8a3_c79a2.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C8A3C79A2.uasset` | `2ea5450b092f8c84bde65c64b9f5a2d37393fbe884923930dc6d625229567d2d` | `ea3f4f6a409aa398586783ab26137d95f1c00038e04f805f4ba64dbb7161766d` |
| `weapons/C8A3_Eotech_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C8A3_Eotech_Foregrip.uasset` | `36eced0eb21a58b9e1beb34f4744ba1c00acff40563cf0ff735dc28cf9fe85ec` | `eaa73e8946c15dc98f6f19545fee69e738b31d4a0566a725e064f72bb6eccb00` |
| `weapons/C8A3_Ironsight.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C8A3_Ironsight.uasset` | `00bf8a7bc866add5844e805c530f59fa684f336a662ae0272d22c657737cea69` | `a61693deab58f8577ba40fe7b1df485fd00a16cb8b73232d5ce97c3d39721e0a` |
| `weapons/C8A3_Ironsight_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C8A3_Ironsight_Foregrip.uasset` | `c73aa7b33d06592a52658a33b5a3559eecadba55d0c1a21d1dc102370f2f57ac` | `5119645047b85850807aeb67d5f4d4a0b4b59a6c2b2a853b1d4db2acf39938dc` |
| `weapons/C8A3C79A2_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C8A3C79A2_Foregrip.uasset` | `c847e5bd17a68bc9eaff018107fca1cb93d4afcb2e44dabb83ee25f284b856e4` | `bccb7f3d0eac72763b2805bebc3511a1dfa588b798aef66ffd12a7a74c05b1ae` |
| `weapons/C8A3EoTech.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C8A3EoTech.uasset` | `caf61e82e9f4d77567dd1457303f3819bced0eab1a3c89efb3f6e5e754b2a826` | `0700e33b151fe548dcd8db309e0a29038aee55c38069037d0a0eb3fe91e6455f` |
| `weapons/C8A3M203EoTech.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/C8A3M203EoTech.uasset` | `d532c5170475d2e1e385a9a1ebd84f10db5930c76167cf7561870c82d1d83b44` | `bb75eb050648c88dcad90349d17fc525b415b591d41f5cf70ae5e3e05b289696` |
| `weapons/C90CR.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/C90/Meshes/Textures/C90CR.uasset` | `5811047ddf767ab23213297bd2bf4e97a8b901efd593fb96dcfa671b81a93611` | `5561f42a1473bfa6d20166dfbec481e26c5200c16bb74e394669c7b8afbf413e` |
| `weapons/c9a2_foregrip_irons.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/T_c9a2_foregrip_irons.uasset` | `baaa24550f7d7b9311369f88960fa6c8cea59d5dcbd68d5b1f27eeb7ecd9d802` | `0cf289771709abb0c65cc79e3ada3d4246883258f217cd34e74eb1ece4af5bac` |
| `weapons/C9A2_Irons.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/C9A2_Irons.uasset` | `abdfed8661640267fc108b871291a33716226ffb33cb84fa4817f0d372182f10` | `c2953b45d1f1ba5bca32f57b2262499f203359d3663a661642b9d4fabfd94742` |
| `weapons/c9a2_tex.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/C9A2.uasset` | `61c5407b8e28498b2bc8ed4c50fd5fc436a1e2e8174f0f49ab76acbd61f1b75c` | `f9b425515fd07d4d94cbbcee97831614e45684b465f5f8795bf3a6685ec0fc29` |
| `weapons/carlgustavm2.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/carlgustavm2.uasset` | `cf91efa84f672c3daca78a9ed61856060ad068c819048898ac239c3cea84ce1c` | `93b4f4e15be7722bdd24db1db9e196b170861253a061fb9f13d940a6b41e80dd` |
| `weapons/carlgustavm2_no78mk1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/carlgustavm2+no78mk1.uasset` | `ace02bd0777dda1a0f879472cba06b52558b26d8bb8f2a8c987c5a2b52512bae` | `725bc91b4c803f4cdf732c17ca2fc6472b8bbe94fc14458309f40d4fb562570c` |
| `weapons/COMPB.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Equipment/COMPB.uasset` | `e5d8b55ed9e5ec6d651244e1afd87bd0dddd13b459b5524f51124403591c06cf` | `919d4683faaf52d11ff6a1446b78f1efd8cd4a4b2581a802ddd6f3e692961b57` |
| `weapons/dzj08.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/DZJ-08/dzj08.uasset` | `68fc880dceecbe341cb1cd2a2c2a25b66b9a3e23bfd2806f122841518c7390dd` | `0c21fe564f18e438a4af5fe2114d72809828bc348662f257e48cc0ed694b1d10` |
| `weapons/EF88.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/EF88.uasset` | `234a348d7984fdc29ea95fef8f84f325f4f774f4ddf1d7e0353d33cafab29fb7` | `0d8105ee802e8eeeca0be72ed932e09e11ae4228c830b0ab643207d017fd2304` |
| `weapons/EF88_IronSight.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_EF88_IronSight.uasset` | `8b5403f4b723229fcd91091825de5f83b1f3e42de7e8e02ebfca5f57e21878ea` | `14c8fd057b920caddbda8a07873b04e86b4aed6d4f2dd8e0ac20edce95bc6284` |
| `weapons/EF88_IronSight_Grippod.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_EF88_IronSight_Grippod.uasset` | `c6506c8f4052988471a02bfa7fba400a83986cca298bf6a8920a9349d7720bf8` | `09c2cb80e00170cec5d9aac41e1b1d3d26e387e0ef045c7874a56967fdbb05ff` |
| `weapons/EF88C_Eotech.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_EF88C_Eotech.uasset` | `6dfa19a73b0e09ee2a11f9c2a0dec70883eda0b5af5fa79fe60ee620689d93f2` | `90e6a1eedd6ff793be27263526fff0b10cb0703f43b5828c6e13306cd9462478` |
| `weapons/EF88C_IronSight.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_EF88C_IronSight.uasset` | `623df87b08ad9ba7401d65bba8979f5817f24f99e75a8e2252558ba9e14c93a8` | `75526264911c2bc4794ff9fef83f424b15397be291483aae3d533218f5984746` |
| `weapons/EF88C_Specter.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_EF88C_Specter.uasset` | `5521d29cdfe8255304d3c3e9f51e3bec568361147e22776d140abff51dcf8021` | `96d78341705dd26c5049aba9484b4e745178f1505ec3b96014ae68070b6607a7` |
| `weapons/f89_eotech.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/T_f89_eotech.uasset` | `04cee350aa5c664b33147e160c859087d473e2b90a63fd5f93e8586c611a7b8e` | `641f153a90745b6160f44340a13408de4e6d04b0c6a8c53f7e5fe11d9580efc4` |
| `weapons/FNFAL_GL_Frag.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/FNFAL_GL_Frag.uasset` | `1971103606dee07552c392b92478a612a9013c51773e1867d5b12b4996020fc6` | `f6e993816c9b86392d7ee6109fbcce7415f805e67c3e2e8a53b318720be00969` |
| `weapons/FNFAL_GL_HEAT.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/FNFAL_GL_HEAT.uasset` | `2a97f09fb725a02e92778f39968bf89f0dbe006289cb17e5cea476c2d1a60bd8` | `1c37bddccf0f44dedb7808693ac3900fd775cbccd05fb61eecc132df024c80dc` |
| `weapons/G17_ExtendedMag.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Pistols/T_G17_ExtendedMag.uasset` | `c2e4d6854410535159f5c6df604fcc1776f559f5363bfc0a31bec79434594b18` | `8670192f9dcedca055670da41790388d091d61d35c250ea56fe7e4f75e8475f4` |
| `weapons/g3_bayonet.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Melee/g3_bayonet.uasset` | `c767d8e64919336908f73dbe101442a9b7af53acb0cbbf34037e7816d345c2bb` | `8795e04a783d44a7a58ee8aff16a3059929d3af05773b291364c34739c50d218` |
| `weapons/G3A3_Drum.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a3_drum.uasset` | `7fb6706463f02169e4def05ac7e7bf111048a1662ec0b4607920f187587dd8ad` | `fe4255a5bbf33434e8520ece655b1560a82d1685a6027aca93fc93c68a74d3ca` |
| `weapons/g3a3_drum_zf1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a3_drum_zf1.uasset` | `4ea4e40012ccaccb04abee81bfd20c4208b6518d68b1f7992e50b81f65210225` | `d71d85f45b8b6ba0799ae935d8cd555bc2bd507b6219db04e94bf3055e37e6b5` |
| `weapons/g3a3hk79.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a3hk79.uasset` | `f256073c806376d2c0667ff56ee829d9617e415044495460a1cc5635653bd685` | `955ec96a84aea96a709151bb8148f69166e0c01e2c275bce87c7c954504ce597` |
| `weapons/g3a3hk79_zf1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a3hk79_zf1.uasset` | `d8dafeda6027ff0097b9917cfa1769b0ee80b45ff1dd2a6394f3fbb789b73f2f` | `02e681cb0e47f914fda798e465804ccc05580f79dabc16b1a3081015af2a4268` |
| `weapons/g3a4_foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a4_foregrip.uasset` | `b12a684326eb62e0764f1009453c9a8834f76b2cce3341cda243266cf1f248ef` | `041a610fcd3560eca0c4b504bb029c306a4efeaa85ffc37c214bcdd794396d94` |
| `weapons/g3a4_foregrip_zf1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a4_foregrip_zf1.uasset` | `22bb289aaf8b4e16e621eef95bffabe1d2c951cc4690add2b86d63b4e8801c17` | `580c26f3aa732e7099af2f667be1604b53570fc8952a10d8340fc2c24d2ae27b` |
| `weapons/g3a4_foregrip_zpoint.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a4_foregrip_zpoint.uasset` | `a2b2cd815bc9b7271ef218c6d322a1bce0c3aea72f0e488c03991d3fa9a76518` | `847a1e7779f0da9477e4ba66722648407caa9c55d0b8dd9fd1532d9dfad8a715` |
| `weapons/g3a4_zf1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a4_zf1.uasset` | `57a7d8b406a0abc9141993b7609b821944faa3f1da5592bc14c1baaaeca06f46` | `b9baca97b20cbb37ff2fc814a5bd3432ca471d0f221b810fc9323775097495d6` |
| `weapons/g3a4_zpoint.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3a4_zpoint.uasset` | `4770c9f3868007595598e990414be7b98711d8cbc6a76bc38b9d334b751e659a` | `07322fbbe2d8583bac631330c5599a6f5e017136ce2149edcec2d8630346c2e8` |
| `weapons/g3ka4_foregrip_zpoint.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3ka4_foregrip_zpoint.uasset` | `5e45fb103a74cca5d6a7568fd010a0c0233f3d0f215e0f6e752de90df8d0199b` | `79ceb2e34edc5e58c956a9dc38fa624f39f38dc0f7899e9db0a7ed09dbfc6c57` |
| `weapons/g3ka4_zpoint.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3ka4_zpoint.uasset` | `32a16b62e9c64c1d5648ad326b3bacf5a344107c65d5f28db45f7d798fb60a08` | `b5d1f98039abccf89870274c9663259beb37b2d8bb197b8ddb57801070af25a6` |
| `weapons/g3sg1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/g3sg1.uasset` | `955ef18893c105564fba4d96610a03b6a5c607cb27ac3ba842e98855bbf71f0b` | `89271d222fae7ce88fb622fcf57a4aa0e7edc6bf453101edc7f1c7d4597b21eb` |
| `weapons/gdp30_frag.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/VehicleWeapons/gdp30_frag.uasset` | `1d249c9643e0873cb791ef3c74e4cf2ce532508d68bb172b3d6c23a5ec8649c8` | `de61343606df344d9d697a2cbcfb27566ffa4d2595d29d9afc61ebc8c2673f65` |
| `weapons/handhelddrone.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Equipment/handhelddrone.uasset` | `8eedca21ee1427c6863032a12c2ffaee348957e88e5195057e98096348aad262` | `70f6655d7e2f1ebd07e1fc7ef69c9a9538ab621e73d27943294c6babbbe36436` |
| `weapons/HAR66.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/T_HAR66.uasset` | `8c0476fa8310993633a85fdeddde64624f2d357213d0a16689f8a9e9fe2801c3` | `7969e21e2017aa65c3f0d73ed62831de89a51dceebfd6c69138c51fd112c5acc` |
| `weapons/HK417.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/HK417.uasset` | `9f31db26be2d18845c883005b9525d9ebf2d94d1809ca3c3391572856ed2c425` | `eb81ec17ba592aab06dd00a0c0fb68aa67122632d2e4ed06ba24a26f079e408e` |
| `weapons/hk79_gl.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/hk79_gl.uasset` | `ad7f8d23c0a1391ea936976e18983f1b6546a7cbf36d247c360c029cf1279550` | `989adfc305dfc53235cea3b551415e2232d828f8f4459c9f90def37f12bcba61` |
| `weapons/hk79_gl_bluesmoke.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/hk79_gl_bluesmoke.uasset` | `7990016ebffda0616ebf1424246f8c80e96dc2ec15000011bf97d4d068c3f745` | `9bbb09bbd989b46d88add5e9aec59ef680031ec33f02a275b38a239de45f0929` |
| `weapons/hk79_gl_redsmoke.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/hk79_gl_redsmoke.uasset` | `f1bd049a87208f8aef2404e3e64de460edea152d3cd4da38c7d899e29e45ca8a` | `0a7e9751bb8cab3300fc92938d229c9f2cad5865fde770db284128320c4555f4` |
| `weapons/hk79_gl_whitesmoke.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/hk79_gl_whitesmoke.uasset` | `73efb6740a898d0614d5b3d40012f218b21e12f030291816c64d4f7cbbcf922f` | `4b9dc79006cb5f238e31efb866562cbf0063336bbf31024475c713051795906d` |
| `weapons/Hydra70_HE.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/VehicleWeapons/T_Hydra70_HE.uasset` | `508b204caadf72a30d347e6696d2ed81ca79fd61a02b995fb646c7206b60c514` | `03ae2dac4e161bd6abd6ba86e713d144f9019b3560a9a137b3d9409effa06866` |
| `weapons/Hydra70_Smoke.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/VehicleWeapons/T_Hydra70_Smoke.uasset` | `daa429823b8a3f317c421b22ef3d82609d3090a2ec80589d1bbcb232d17405bc` | `f65ab870c9aaa926b59d1d315c2006fddd13856f4db083c059de30008812c9aa` |
| `weapons/knt76.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/KNT-76/UI/T_knt76.uasset` | `1c51b8a635da2d3253d3b017de749dee2fd5d1f99142dcbfc40dc7da64ed6340` | `ca11081187c3a742e9f13140be972f0ad34fa04de8995ec0bf97f2a06e6ada82` |
| `weapons/knt76_keskin3-12x50.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/KNT-76/UI/T_knt76_keskin3-12x50.uasset` | `97f74270a2dcde28acd072cfa5c1a60a83bd6ae44f930b70c12b26ec1d3b0e19` | `f2a935c602d8be6ff3053edf09da3e63fff6e3b3a96e59023116cb7852184f3f` |
| `weapons/L119A1_Eotech_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/L119A1_Eotech_Foregrip.uasset` | `fe06d5a989d77b1c403249529cba3bce5b83a49e99305f26f3c38e6edbb59f83` | `254ebc317ab1fcfa614bd06e3e797293d5537005bf9e094c5d405d91bbd63526` |
| `weapons/L83A1_smoke.webp` | `pakchunk338-Windows`: `SquadGame/Content/Art/Items/L83A1_Smoke/Icons/L83A1_smoke.uasset` | `202f09c858540dfa2e6667f61b2207947272f501f88c55ebc85988ff5e6425af` | `e4033b34c26537c3c480878dea5cae46e3bf68a0d5905736d18acc1d8d6e9b87` |
| `weapons/l83A1_smoke_green.webp` | `pakchunk338-Windows`: `SquadGame/Content/Art/Items/L83A1_Smoke/Icons/T_l83A1_smoke_green.uasset` | `ac4427e1fd27889f9b3320dd41dd71d31d3048cdde86aed84e83dc30a3bc8494` | `4af34cc349c4ded690912a0c2440c43c2b6b236b9d4ffbc8933b97075f7aa535` |
| `weapons/l83A1_smoke_orange.webp` | `pakchunk308-Windows`: `SquadGame/Content/Art/Items/L83A1_Smoke/Icons/T_l83A1_smoke_orange.uasset` | `51f3f79c4902921f3163967918fdfc651db733ab6fb9ef3c48bd75678ad82941` | `0785bf9ee447ea663ca460fddf690e9e576204af653cd3b91580a7bad5f2273f` |
| `weapons/l83A1_smoke_red.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/L83A1_Smoke/Icons/T_l83A1_smoke_red.uasset` | `1f465e1ed03aa73e1c1f5b7042eb1109bd21711964b7360dfae5b1c98e7c73f6` | `f641bf3edec41f4613afb91893651a67f26cd87adede84c2b97ed6fc0405da06` |
| `weapons/l83A1_smoke_yellow.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/L83A1_Smoke/Icons/T_l83A1_smoke_yellow.uasset` | `c7da11de9119e47d5066dc454a6a8523ad95125de70e1818e902ce4204c42f29` | `73bade82b442be80549799c361f2bc0ba878ef44952fd21e98c1352bca3880c4` |
| `weapons/l85a2_elcanlds.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/l85a2_elcanlds.uasset` | `1bd471f11d5a27fc65a09fb775d08970d1a38c2bc77533707235214fa48a2608` | `6751818f97b6788b01e651ecaa5d16cf80ed83faf76cc88c743c0e794e4ac36f` |
| `weapons/l85a2_elcanlds_grippod.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/l85a2_elcanlds_grippod.uasset` | `3b7b4c49bfbe39282bf59b7073b4b582cb76030efbf41a1792f79dfbcd26c6fa` | `3d82d200edc6e95ef94b591aa62b971f0e5a349e370371e51a4618c9fb86e433` |
| `weapons/l85a2ag36_elcanlds.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/l85a2ag36_elcanlds.uasset` | `7f0ad21f69cf0b28794db7b97e744df1cee5ce800e20c142d18cd33756776116` | `51c00aad5d6c2c12201ccfca76e7eb73f3acb224cdd0aa26f1049d8adbac37c1` |
| `weapons/leeenfieldno4.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_leeenfieldno4.uasset` | `082498e6762be8de4ae138e297dbfa413e587b5fd8e002b5542d0746e92bab73` | `feb6cec494ed377d006864ff44ba4eda3f3d509de30bbd3c9891c6a96af6bb80` |
| `weapons/leeenfieldno4_sniper.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_leeenfieldno4_sniper.uasset` | `8869dae79baa70376b1edb7c39883b41bb4a1d8291e216490a869474f51e542f` | `41b665e0a57ab75b1d829e33345b71c1c10219a2930a0b8d89f68c2801cd3ada` |
| `weapons/m112_c4explosive_remote.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Equipment/T_m112_c4explosive_remote.uasset` | `c2c300cedfd93748431d397c3fe1aab923455c1dbee7919a72269fca54300f3b` | `a6227508978da6d2ce435fa8361e54067d40cd192c835de77b474827b83b2520` |
| `weapons/m112_c4explosive_timed.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Equipment/T_m112_c4explosive_timed.uasset` | `a9cd8e22f7fa592b88c30d52357c25fdb8b17d1fffbf8d297104b02591876c13` | `11f4f4f9f5207870721e872abdd27b05f17fe5c7d4e7ef6be3c5f4f4294bbfeb` |
| `weapons/M134.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/VehicleWeapons/T_M134.uasset` | `731bbe412b8ae4dcca5988ecf1f35c2d378a92285e065950c520742255078fc3` | `aed2f37dc8596054248b7a07234e7fc9bfd70a9638f211f7fc0aa82682a430d7` |
| `weapons/M134_Mounted_Heli.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/VehicleWeapons/T_M134_Mounted_Heli.uasset` | `b39a151ef8f2a62c855712e4dbbe1c319ef2b1ae0ab0e6c81bd7fec4e0b86e53` | `0d22661d53d852761820bdb582f9ab801954fc8daa9cf26307704243b422b158` |
| `weapons/M134_Mounted_Heli_Dual.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/VehicleWeapons/T_M134_Mounted_Heli_Dual.uasset` | `1e320fed63ac7bae9706c0da32ad86d2923a09aa330202242abe81967cd0fb36` | `efaabe38e9f0674b0a0ae3448621171d1b0ca63c4cc78f8823135b05f719ae61` |
| `weapons/m14.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_m14.uasset` | `b41507c7058de2ef6c8d6d76931c34b7ae148b15a13bd2cc703d50843626e08e` | `12b21cfb05844438059595cb97bbfa5211e75e395745926173780c7973ed4920` |
| `weapons/M16_Wormpool_Ironsights_CMag_Bipod.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M16_Wormpool_Ironsights_CMag_Bipod.uasset` | `d3eca2134f9846816e9c5c5c6ba0457dc7885d4ae70877b679a4f6052f4b5549` | `65a2389c9f15c05b27944f6a16df519d08c01deff3a48790c1d347e9d043db36` |
| `weapons/M16_Wormpool_Ironsights_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M16_Wormpool_Ironsights_Foregrip.uasset` | `2318995bb6494d2dd6b512f39ce80068cf0fff823b91abb1b018aaedabace54f` | `d83ee1c5668a72430f1547780c9180fe5e694f0a3ed56f10b3e67cce9bd126c1` |
| `weapons/M16A2.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M16A2.uasset` | `cdec2a89a2d4580dc4bd0cfb52ab7647e8fc5cc562410fa97fab5d5032f58f00` | `d174c7df53fdccf0c0c510a22fce85cadf3475fa011c8d74f1a8f008d87bed01` |
| `weapons/M16A2_3x20.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M16A2_3x20.uasset` | `296b34314bc7b31372884bb2410a4501a77291f5548593b316c3127cb12cba2c` | `937f14106ebc3fdfc416eb24d4ce12689221120254b568395550cd2c0a5c5eff` |
| `weapons/M16A2_M203.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M16A2_M203.uasset` | `3da9f0c9c45e353296f1f994e5cc089727fa67b712bc73853099c81209d20003` | `cad1ebbf65341fe3b9e0d51e4820ef1248cc312dcec3bd3640e9913a01cc0c5e` |
| `weapons/M16A4.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/M16A4.uasset` | `989e6b60cd9ea23edb01caacafb6bb6e4d9fb4a18ed4f124809f35e988bc81fe` | `1dae15f0f9a5b44f857f8c6092da9b523f2bd5a0f5ecdb47e40d071c45a456ea` |
| `weapons/M16A4_acog.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/M16A4_acog.uasset` | `80fac14972060efb855fbdc1e2c8e06655b0918b955029854dd1ffd8fce340a8` | `7435d5855d4cd059f370bf0dcedfd014ebba42a24787857c487d9ea811b46ddb` |
| `weapons/M16A4_foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/M16A4_foregrip.uasset` | `d8f71cd7d62ef777334a76c4a33d806773be63997022f8387268987765c36c5b` | `9a72905d56fd8886be7083df4ea0fb577404cc273250155dafb561cb580e2d9a` |
| `weapons/m16a4_m203.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/m16a4_m203.uasset` | `eb066615284d42dbf175adbdff13636d1ca8b2b421a7ad6f2d2484d17e01f2e1` | `65a482555924ad5f0834948fd30154e9e08e95a7be13420f2c611483a708fd69` |
| `weapons/m16a4_m203_acog.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/m16a4_m203_acog.uasset` | `7f96a60221791dc8ef61a35ef32c3911390c8ebbf7f1958094a5de2ee9ae8a0d` | `e98182756600372ee799dd4390ae10ce491eae4e36a30f810309aaf5b92e9d83` |
| `weapons/m17mhs.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Pistols/m17mhs.uasset` | `bdb3e22bea7ded27351b2cd9261e226d2a4d363ae397901894aa406c7d504dfc` | `1be0d51e0ef4e996d2c429d5091c2874d634527552f607d68824980042bedc02` |
| `weapons/M1Carbine.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M1Carbine.uasset` | `88ff9b5c75f8a659c5315e92c84fff964d16cf9249df3749fe1520f5f0b7fe9f` | `690b23ccf32c732acc6591ae2c30833a45c31f7de9811a1ea2efb076a4205e1b` |
| `weapons/m21_scope.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_m21_scope.uasset` | `fcc0515ce7c2bfaa4aebd123be1699c6a84e49000065a0cb9bf1ad1677e65bfe` | `11bc4fdc17d5f39f5cd894ea13336d7d3e79d314613d651cdb4a29112dac7e09` |
| `weapons/m240g_mgo.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/m240g_mgo.uasset` | `d880e1db7c1fd9bf81ba178bfc019d1ae4f328f31ee6b2182f77e89f03c04502` | `99171c340faeea886ed95f7a5201bb986db638acf72a0f0163eb5d7393591650` |
| `weapons/m249_sdo.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/m249_sdo.uasset` | `7f47b9d7f5722f0244795b588ff84793bba83e281b0aae2871c2fda98b407cbc` | `fa4d0be4bfc481a7b6caa2d72719ea5f2267a54521f5e3209078ddb463fdc453` |
| `weapons/M27.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M27.uasset` | `f17698737618f3dba623442d4acfa90fa74ac825461b0f966fd89245ee6f2af6` | `4b136ce4badb4367dbf9754d352c18b8fa91b1918d3c18c6129d278a52b236d2` |
| `weapons/M27_Bipod.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M27_Bipod.uasset` | `bb8d5af9ae2d9bf12a9f3412ac43d0e354871d3f7573ca38260b43cbbd911de4` | `775d9feddad4228cc261060cce2f4a837125568aa001406a5644c86d88c5c81d` |
| `weapons/M27_Optic.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M27_Optic.uasset` | `90f8f89e1845c9ba75d9f1b7353d9508e768112736c4a5be78f20780dd72ccbb` | `4a030f8d7bcc08493027e5f74aaabcc30cf6c6685f60cf1e88624163dcdcf1c7` |
| `weapons/M27_Optic_Bipod.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M27_Optic_Bipod.uasset` | `4280406cfb8f891d785d53fe5a64d6aa4ff8ab5935f31e0aaa57c4d676f5166c` | `caad8951b43f6c5db975a8377cc94d12f98fa32e1737345b43a8512a4bd5f42a` |
| `weapons/m320_he.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/T_m320_he.uasset` | `74f4ab63c1d62c22ce83327d778a323ec3a0fec055bbaef346be814136f5ebff` | `1a5b3d108dd8fc992b162f77926ed19119f108eee9a67dc2a40a6c18d55ec3c3` |
| `weapons/m320_whitesmoke.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/T_m320_whitesmoke.uasset` | `ebcf8a6abef477f28698a9265a9a28a405bc09b7f40670737dcbd55ce3ac6155` | `78f6a7787e6a80e369bf5bcf9fc82bab6a539f007cc579a84ead4021f91fa200` |
| `weapons/M38_DMR.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/M38_DMR.uasset` | `feea5895490a6857f5b839c0c111d7f0b88e9fbd80441e3539e7709dfe3c3961` | `6583ffafc5c69acb723734486eed9835fe38ff88c64a122a6ca4ce685380f3a7` |
| `weapons/M39.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M39.uasset` | `fedb679ba590de5b0a5ae9c383fef84811423d89a5fe90ad6b9ebdfc7cb6b501` | `f7176c4868e5a95a4b124a227964fbd7f88a79cb9cdbb7109258c8dafa316cfc` |
| `weapons/M4_Classic_M68.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/M4_Classic_M68.uasset` | `4c79014debffa5211612f464fb932d1c5f2b4e7a92dc1ecdf9437810bb673b53` | `d9a4a1a689903a10a6e3c1496e4cc85ba33dfdef3841d1941536b2168508b998` |
| `weapons/M4_Classic_Yoloson.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/M4_Classic_Yoloson.uasset` | `021c7d27a406fccd5287b5ccaffd16b1ad6c11cc04fcae7579947ab8df837b95` | `f7a2b700101e63fde6a505563cf433be7bb176c7dcf1f9c991caceaaea21a1b0` |
| `weapons/M4_SimonOffense_EXPS_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M4_SimonOffense_EXPS_Foregrip.uasset` | `6256978a340c3f98df45bf6c22e10cc80431de4ca10c784ea3d12f495b518f74` | `576e7c8ff89fe0352ed571fc14e904b9c1dfd9ddaedb683dfe2ba168ee717256` |
| `weapons/M4_SimonOffense_Ironsights_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M4_SimonOffense_Ironsights_Foregrip.uasset` | `1631466d0940952a0722c515755083a90836b8d0d14175d34e548b1512fb76f2` | `1062ab557cb5f7c80cb5109e6fc4e64139b8b8095e66b106d90eb321a5b2713a` |
| `weapons/M4_SimonOffense_M150_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M4_SimonOffense_M150_Foregrip.uasset` | `7cc79951b7e69af3f74d1be77b2dd363444d92707e2c112ea4a65016ad2d2fc8` | `a75362fa362f32e7c90b34da9baf5f9809a109b88ed78f8de80739f2aa76d475` |
| `weapons/M4_SimonOffense_T800_Foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_M4_SimonOffense_T800_Foregrip.uasset` | `049dfc9e9ff878a235af284ae77570c3f744e536370531a248d21983f225bd00` | `4e28102b9e70981a4bcf5fd471ed010bf30172dacd104cbd929b87493c7295e0` |
| `weapons/malyuk_545_exps.webp` | `pakchunk151-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_545_exps.uasset` | `82da2b33816a40a93b95cc0b3c55b4cfe8944d3b9b38a25ea82fa7218484656c` | `adffab51badf052e0921d24936d43b9d170b045336136617178fd2aeb861000a` |
| `weapons/malyuk_545_foregrip_exps.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_545_foregrip_exps.uasset` | `b421af14804a7cbe814c6f536c9bbc26390632cf80209739ee2808a85d8691ed` | `8b41c350f21ec23e773e621e10553babc1afbce7e051516f7981fbfd7fae3fe4` |
| `weapons/malyuk_545_foregrip_irons.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_545_foregrip_irons.uasset` | `a5420057488bd382fd2e3e9503bf8ba6b40d4c3a3f4d68b8f2230b208d4e653d` | `93a4d8488a9f0972be99b21747976f7b8059f223914b47d159edce6872669f2b` |
| `weapons/malyuk_545_foregrip_m150.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_545_foregrip_m150.uasset` | `1f00eba9c2770b9720ba8a097972b8090a8673106a3ec211fe90d9e5bf3dd7f2` | `6b7a5b1740b065fbf89889866933ca774f2c76c27c935a235f558d14608c67a7` |
| `weapons/malyuk_545_irons.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_545_irons.uasset` | `9f792c96542c06241ade870fc585fff1981cbfbbc0af4396b2e1abb9c7b8bd5e` | `5f65dbd5526e3fe5a6fe4c729ba81cae3b1e13839ef10e6707c37367b3dd9e57` |
| `weapons/malyuk_545_m150.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_545_m150.uasset` | `6b9a3602095a1ed6c4ee242c969a5313bf2406198a02ba0b94ea0b7dd87d18fb` | `cf0a88398f0b65c52a08a5eb2824b5fafb82106b57f75cfba247408fb58decc1` |
| `weapons/malyuk_556_foregrip_Yoloson.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_556_foregrip_Yoloson.uasset` | `9490cbb7d1c0362466fb7bbe0c278e9239b10aec50fd86bbe2598ec9709dc13d` | `b99dba62b75a356508c1ca123fa947adf7638902e386de96194319ea9e7f9987` |
| `weapons/malyuk_556_Yoloson.webp` | `pakchunk151-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_556_Yoloson.uasset` | `fe3eb478e269f2601ebff2315c5791e4b9ad46a0ca4b014a002b88547181217b` | `902efd154d0cfcb546347aafc6b63b0e9a72e3887653a2526277401138e75b76` |
| `weapons/malyuk_762_foregrip_m150.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_762_foregrip_m150.uasset` | `9f3452cf96f9eebef0885f566621da12353727ce95a8e139b94a256bb8b163cc` | `20b7b22e9cf8df134a7e414c2ead4e8d86ca9fa232a38781db9023285e035d30` |
| `weapons/malyuk_762_irons.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_762_irons.uasset` | `b4bb488abce78461c1a085db64c38ee5f31e82e7b151430dd294d6f73331baf4` | `608724057f19285fec37ab58283f9953b21b58d8b98f7c465b2bec1d2fe9a058` |
| `weapons/malyuk_762_irons_foregrip.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_762_irons_foregrip.uasset` | `ea253873c88951eebcc365187f5c8f095bada31cf792b043c3a7f3267dba3c95` | `09459326fea8d7120edc33469635cb1f1c2b23ac249aa92058de4cbe6e1e926d` |
| `weapons/malyuk_762_m150.webp` | `pakchunk151-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_762_m150.uasset` | `95916f346eedbb31f51c3a2dc3d2062e8f7c5b0f0ca5b5a04be897f343bb2d07` | `db395590d7432dec36a8116e9d33992bf8e38450912eeb28494bc1e02beb053c` |
| `weapons/malyuk_762_m68.webp` | `pakchunk151-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_762_m68.uasset` | `c82e0dd21f7840050039061f9617a68728533847ba4b4365f5178c42d726296b` | `e0007d5700be9daf7fcc526dadcce2ef42c4e0f80ce4fcd32b74e0b1c251d893` |
| `weapons/malyuk_762_m68_foregrip.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/Malyuk/UI/malyuk_762_m68_foregrip.uasset` | `1c960aea47882519fa03aebcc9e4da10aff23affe6cfcff40f9ab4a649c80f47` | `a5b1828fb59df4256ae426aa85284ed7c422805f86eb36e11107e1e40ea4c198` |
| `weapons/Maximi.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/T_Maximi.uasset` | `58e6ae591350bd1e947c308c4e04700c8f1905fa2919f1c0f679c4d7819de793` | `d27f8be80ee5de914f472a890be4a3701280268ae0dbcad1d965e58b79f75808` |
| `weapons/MaximiEotech.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/T_MaximiEotech.uasset` | `401abb68fb5137b067670cd6435c8ec275fac386f6c4bc806ce9f0afb8b1fea7` | `ddfd10af10de8731f7a17ca70a9ec6c9b2168ce9c50a96d5319a053c6f116722` |
| `weapons/MaximiSpecter.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/T_MaximiSpecter.uasset` | `b04b858270ffbbd182d93b0227aa1dc85feab593219a5287e849c7cb30e52fae` | `819b0462bd1bb83244b1ddf8b39d6eb05329faef80200437b0a144fbcb496327` |
| `weapons/MG3_Elcan.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/mg3_elcan.uasset` | `cdcf59324f62ed62ac3c276c63fd14db9277f4ef40a43904905af08407e238be` | `9b1d19c2badbd77b6cb9c19da68d5621496789085308e42066f3f7af08c563c0` |
| `weapons/mgl_he.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/MGL/UI/T_mgl_he.uasset` | `af8750315c9ada6ca23f1d73b28ef1c85408059a75d96e34c6250f9f64b49333` | `7e542a728008fec63899ba5bcf61e51899529e7db4c870ce595380ac9f71e8f2` |
| `weapons/mgl_whitesmoke.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/MGL/UI/T_mgl_whitesmoke.uasset` | `74e105c3f3de425dc39dee78f6935b4e39aabe04fabaa37770eccb060831e28a` | `f1d90caab8e50d873dd3e47b8b6e4a9781ae3dc825795cd866c56aa687e200d0` |
| `weapons/MK19.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/VehicleWeapons/T_MK19.uasset` | `9880333cbb536cf2677412464d2be83c0f1a6a1dcb50d2275963617089952927` | `e031aa629dfdb28688a2fc573ce1b800639563479a463f3ec6526482ea68ed53` |
| `weapons/mosin_carbine.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/mosin_carbine.uasset` | `91550cb72bb4c78da0ea35e333051c979fbd797d100595659f7195a851a24a0b` | `3fb19a4bf9f3fcfe5c73acc282d0c37be6f8c2832ae13d075b2d292252a4cb75` |
| `weapons/mosin_sniper.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/mosin_sniper.uasset` | `6bcb0efc3d80dc3016976052db6a6ab2b92d867a151fc03c308783e269e17485` | `082593c01c695b108437e024f0d55ca3458520e587c461b9419bd62180d14982` |
| `weapons/mpt76.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_mpt76.uasset` | `8edfaabfe5b780e74b1f3a617f327622434eefa758df220dbdfa447133a6f00f` | `5c783bc7b55d348661674802709d4f588fdbd1be37eac5f2669118c8670fc294` |
| `weapons/mpt76_a940.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_mpt76_a940.uasset` | `e6ed195f7a70f2c2ee9343aad82485694ad84bd8adce54743889b745ee0be882` | `301ff69890e5cf3b211f021905b8cbc6c7e31b02cd8f288267c3f65f269011c1` |
| `weapons/mpt76_ak40gl.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/MPT-76_AK40GL/UI/T_mpt76_ak40gl.uasset` | `3a54f6c33dc68f5a5529540c39569e9a6df12896bc72e7b72f33c3e02734f3e7` | `977e72122cfd22b894bf2007735330e70b7769460a36f087a3a27a1f623347ac` |
| `weapons/mpt76_ak40gl_a940.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/MPT-76_AK40GL/UI/T_mpt76_ak40gl_a940.uasset` | `b9c7a0fd61e6b3f4ba0adfad04714a2ae9bae2ad45ccf22e3ca9867f93dee958` | `ba3021ef020f37f62c895843bec2a22921da863c3194a4cf2487c26aa71794f5` |
| `weapons/mpt76_foregrip.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_mpt76_foregrip.uasset` | `1fed931d417f01c0fc6899cfd09aa4a499ddce260e1b5734adb21a3902df2366` | `c239995504e81f1cb8d6f15a25bb00cfa960e15c6befa41e87ff29ec533eca3c` |
| `weapons/mpt76_foregrip_a940.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_mpt76_foregrip_a940.uasset` | `53bcab6d2a02472396583cbcaba99d2090bc6b7aa0ab681afc31aed6d93af268` | `ece7ec9f2eda1cdceeec65f70b6e350bb80dd45535f225f3824353fdccb2bc6f` |
| `weapons/mpt76_foregrip_hna.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_mpt76_foregrip_hna.uasset` | `4e845d175d6034328f9eaee5fb9498b4525e61e141c2db2db904199fa59cc9e0` | `66dac31433d83258d6ddf528acd415f62d4359f8a537beb481ebaa6126043a46` |
| `weapons/nlaw.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/NLAW/Textures/nlaw.uasset` | `9b8eeb8c34218ad616806a6acc91989474efd8bf2451597a8a3754b93b5219f9` | `d61926506b89f981159aa923d81cb83bf3cab2331372b9960c0013ad35a53809` |
| `weapons/okc-3s.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Melee/okc-3s.uasset` | `2e1bfe7bad9437a2f765062124f31e2da71ef5342b54191afce3742679dc0df0` | `e8cae2ab341f2e92863034305e051837d0aaeee27e51e01c33622259b6de4a8f` |
| `weapons/pf98_he.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/PF-98/pf98_he.uasset` | `a12dab09e2517b4956dce89486fec5799f5cdd4ab70609c393383001ade65720` | `a554e9656991f0d191779c89f6f6c543da0cfe3fb517d005fd7a95573ad5b0ca` |
| `weapons/pf98_heat.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/PF-98/pf98_heat.uasset` | `c0a0d735f2e72b079172f5383b52e7e5e4584c92801ab0f6894ead38db491006` | `fb3091045fc7b718cc525fd1d5f1444ff18597dfe10035d64820f0b6ec0ce3c4` |
| `weapons/pkm_1p29.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/pkm_1p29.uasset` | `b9291a08b2120b40664748ec4e548ba156878894cda341aa0c9ca62902611a77` | `b76dfac7487f36938e0759e6f602efbafbdea294d94c966bc2544ce194a1219a` |
| `weapons/pkm_M150.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/pkm_M150.uasset` | `e8a9f9187552ef01e73d503197a96c1b36c68536473469869f85e6a7dd2ed92d` | `667d5e5fe28727169c65df65ee23afe033b5a2bf08aafd2b13f1cd0c19d74ef5` |
| `weapons/pmt76_a940.webp` | `pakchunk368-Windows`: `SquadGame/Content/Art/Items/PMT-76/UI/T_pmt76_a940.uasset` | `992d57086051c1ea5f892b372458cce29dc11cf2870a481a4599e8b8472dfb12` | `68218b58181fb8e8fef839ea65881ad619b4d046c94770764ca3b673a9203f31` |
| `weapons/QBU191.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBU-191/Textures/T_QBU191.uasset` | `b1617a5c503cf8a1010d85c513197af78903b0cddae76596c6a0719c2836bfb9` | `5fa947e012e7a322642feecaa4b64281eeec66f19ea14ecb0ef4b3648132e63d` |
| `weapons/QBU191_QMK191.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBU-191/Textures/T_QBU191_QMK191.uasset` | `7f2b453438f2bd4a76cda410d92e74e8355cf949472bb7a450bff72e22663b15` | `7603667ca7ae3605b44bd2d50e5531b74af3f3af31c938aa14cc39cd28f509a5` |
| `weapons/QBU191_QMK191_Suppressor.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBU-191/Textures/T_QBU191_QMK191_Suppressor.uasset` | `e3500b545a500f251eb920268207b4444772e2d78288c7ff5c46830bae0ff5a2` | `f377939a8c21e32efda6267cafd12789db8fc29f345a3850700df4aa76141a21` |
| `weapons/qbu88.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBU-88/qbu88.uasset` | `51726739496dade8732715e39db67ec2aebf6b965ec81b38e0c3d622baaf3610` | `8179a045eef46cd2ea08e58daf3fa94a6fde6c8854f69fc9820e4689bb6a88a8` |
| `weapons/qbu88_irons.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBU-88/qbu88_irons.uasset` | `495efc7a16ec4f2b8de7ffbbba845c7a727d74b1f9e6e5dff37cff402c71110f` | `1153e2842853c3c697f33b66d1da90eeb84ff3a36ecfd9f31130e84e60105a75` |
| `weapons/QBZ191.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191.uasset` | `47105a6fa7d022b7fc30f2d261791c9eada8bc5ad80063b58dcdfa3df9179277` | `b7609ccb29fee3649156829ae32fa76683474d8f7c9af353b1744b144b98888e` |
| `weapons/QBZ191_Grippod.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191_Grippod.uasset` | `8426caa48ee9d45935a3da93fece80dd7ecb36e413e66da4d5f487e0911ffdfa` | `58af4e01508c1a2c90fad52a9f424141b79c9ebb300f44f56814e1db0f44c3ac` |
| `weapons/QBZ191_Grippod_Holo.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_Holo.uasset` | `4afdba0fbb74c341768fdf08cf984a02b2da24e0402e405b8ccfec522ce1d1ef` | `ba55d484769d00055121880132d11bbbda16c925f9bf50c9708495871afb43e9` |
| `weapons/QBZ191_Grippod_Holo_Suppressor.webp` | `pakchunk151-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_Holo_Suppressor.uasset` | `c817f63e22dca10eefa281f9c6bd310779ee8902f72ddf93f9fbae57f767d281` | `8cb9b0640dc8d7b88a26251a4e3bba6b2a120e9346740a1876f76903d8f4c26a` |
| `weapons/QBZ191_Grippod_QMK171A.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_QMK171A.uasset` | `9eb5791f5c211efbbf6735546a87e9f366b6b9475aff8dae0869a8bc4fdc00cc` | `2256a3fdd4e879d7e0ebed97cc90cf1986d07b1c297efbf9c4f5a3e2bdb44516` |
| `weapons/QBZ191_Grippod_QMK171A_Suppressor.webp` | `pakchunk151-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_QMK171A_Suppressor.uasset` | `d002610275764c6f3470d68c1915d6cea4051df56d7838f81889f93b42382ee7` | `bf2fff8150bbef2ce97e04b1f94214e48f078d6c1f651ebdb3377f94e650826e` |
| `weapons/QBZ191_Grippod_Suppressor.webp` | `pakchunk151-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191_Grippod_Suppressor.uasset` | `c568aee7fff68b1afc4490f594d86132e00016e0b58f7562df237fbdb647032c` | `e1cbb8bdd548898a3702efb4622216cd9b36234069937f0e1b1fa2b36347f631` |
| `weapons/QBZ191_Holo.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191_Holo.uasset` | `5ec66fd867ed14cd3bc4494fb22707e47ab9ff9d024137be41cd824aa34bc345` | `1f2895b2a85d8a5a55219584b8017ab6b366404f9ccd9c764ba7073a61bee82e` |
| `weapons/QBZ191_QMK171A.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-191/Textures/T_QBZ191_QMK171A.uasset` | `90cd878feb86b099eb432dd8458a72e9c0f8219d7a84f193855c5b1663cb1b51` | `21c18ae2dee08113914ca55e6cb6d1ccc72a0bbbecde3c265d02d11d490e458c` |
| `weapons/QBZ192.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192.uasset` | `23a25232c0003b322af0b011ecb7ac7f0871666d69c7e528e965513d555b0df8` | `b29c45b1f3f700ff105c25eb2056d7026d12737a375b4f46f91a3e8476b0db8e` |
| `weapons/QBZ192_Grippod.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192_Grippod.uasset` | `cd4852024d8db39e6346c4d634b4ea96bb8b3a25344116a71625bd14192185f9` | `e5c1b7bba0593aee26174284a1d5dbc86a406385b27fc34f0e0b2c5cd6b0a608` |
| `weapons/QBZ192_Grippod_Holo.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_Holo.uasset` | `6eb527d420890c7d50d38c4171c62b78f482ae22c43b70a76248c4e0facf3cf1` | `ab830c7e92f23d78591333355a3a2872ca119e75f44d09f5824c06c5a68e61b1` |
| `weapons/QBZ192_Grippod_Holo_Suppressor.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_Holo_Suppressor.uasset` | `c1e977430cb5664031192a25ecd0956627c839e854f5781539eb16b3bab7c476` | `ec0b7d042f9a1c5e0cd61ff4633e6c88ce7aa6493117d818dad26322ba8befb3` |
| `weapons/QBZ192_Grippod_QMK171A.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_QMK171A.uasset` | `dfad667ab5496663f01b20283d5335aca4e11ce850e63f5f41330049447e9453` | `c437e7dd0e91fa70b19e8443804945b9846722c1974e36567fca699d3b68183d` |
| `weapons/QBZ192_Grippod_QMK171A_Suppressor.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_QMK171A_Suppressor.uasset` | `75834198fdea5be755d83085bccd800ef0b9f07f4f938dbce31040f630e354df` | `0c8d6a52089787a1813df50baca55fdc6db719ed1b640e9816376e96ed17eb5d` |
| `weapons/QBZ192_Grippod_Suppressor.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192_Grippod_Suppressor.uasset` | `b4dc819a0061fa8b9bd672d20f4c8619bb17d6df628f32bd4f7bfa6d8e4b2258` | `0ada4c77ec3e97bb42120ed1452223ceacc668551b0e559b32ccbcaeb447cf52` |
| `weapons/QBZ192_Holo.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192_Holo.uasset` | `096f934311b106d4fa5ac2c18aa5560f22defbdac74e1337ec2507cb59c2a131` | `d914e0ebdbce2d7170b437773d1d7a18ef58967e0a7faa22a8c0ec5d646d74ee` |
| `weapons/QBZ192_QMK171A.webp` | `pakchunk363-Windows`: `SquadGame/Content/Art/Items/QBZ-192/Textures/T_QBZ192_QMK171A.uasset` | `dbfaaa77c8d28b4f50c5ec7e6c71e35c2a7a7cba6c3aa2390be5266d9f7829cf` | `9eba99fb56d84261d82f9f77589dcc30d372996463d3ed6e9c9475dc9533266f` |
| `weapons/qbz95-1.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1/T_qbz95-1.uasset` | `0e81232d6b3b519c6af3a66e82be4736bc4e4f311f93926a3915187dccd12f07` | `f3361acc2dd12d13207c3930977f5df80595982495c088b484615c849484a6e9` |
| `weapons/qbz95-1_holo.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1/T_qbz95-1_holo.uasset` | `55d15480bce3af4ce323dbad7c3a1438fbacf663c650461a6f07845ba52fb39b` | `0f42fc761e6602b0a05405e11860204b909b9775b833cd097b522a6341a7ed5a` |
| `weapons/qbz95-1_qlg10.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1_QLG-10/T_qbz95-1_qlg10.uasset` | `2a45f3a7ee0b71a5eaca76a3d819dec6dcc7c227929e0d255881aea721f13dbe` | `2c65934ea7b042eb6237ef9d521a7745831ec13b1136b597ff417cd6f599d897` |
| `weapons/qbz95-1_qlg10_yma600.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1_QLG-10/T_qbz95-1_qlg10_yma600.uasset` | `ae9543409df3529524af932c7c676fe96edfc3e54df71cc9fc257ea77d805573` | `9baa4d8a3cdeb4faeea617601f8281cb84af293b3bdc888fb23b2bf23859eced` |
| `weapons/qbz95-1_yma600.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1/qbz95-1_yma600.uasset` | `900f92cb76afd465d3d10fb23f88dde8bf08d97d57d2755f79ad7e07730210d5` | `d382d38ed7610b3cf5b3ba5383ea082431f054dc5d9b3108d73b68199a35d4da` |
| `weapons/qbz95b-1.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95B-1/T_qbz95b-1.uasset` | `572405273d0b17c2a912c9a038b1b905f9a2fe77b0366e23da1cbcda262a1121` | `311dc7d72c86e9983b925348336e1b89573f02cea63852dbad402c06c6f89515` |
| `weapons/QCW05.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QCW-05/Textures/QCW05.uasset` | `2007d44821070e0e41eb5016a742b04e77832e85504b352b1a8effee5becc269` | `816f52cf181866f77b4a84204c20f10a66dc2b27454893f0cd9064839f5a5b55` |
| `weapons/QCW05_Holo.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QCW-05/Textures/QCW05_Holo.uasset` | `01dd8dc7dad332b728445bc50aa2b46c8e47a342c067d818b7778520ea530c54` | `7430bab1b381a0bec21d1dc81bf0f6d123d33c9ab67f6f5cd9f80b34773b3215` |
| `weapons/QCW05_Holo_Suppressed.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QCW-05/Textures/QCW05_Holo_Suppressed.uasset` | `316ef8e2a5cb629d192dfbeb5f2460cc06ad6db53a0e62f1cee9fde041e7373d` | `63f2117fc5efb785cc6427bc104fb3d83124ca5a02c01039e637abff2366dbfd` |
| `weapons/QCW05_Suppressed.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QCW-05/Textures/QCW05_Suppressed.uasset` | `eddc5f162522f7f2e6899bde696e0bf684037855a571aa55af91f550c4361947` | `c570469f16f43998d239ec397deba33a187bd8ceb27c9dfbd26a388e6da52b76` |
| `weapons/QJB201_Box.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QJB201/Textures/QJB201_Box.uasset` | `9d78eb615057138ea7ddb4d93bfd826a32ac8352638566519acb0821d071d079` | `fc920446251922d9d3453b1394a5cdfc6c65031b5c02c7c087ba7c3275d577de` |
| `weapons/QJB201_Box_Optic.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QJB201/Textures/QJB201_Box_Optic.uasset` | `4b938fb8dea8a878a2148df7732200cf6d1ef6e662622f2c30eb89b33471cedd` | `afe2012673d26dfe2afbbb8a7e105d348b5c8b0fe6ee99f46868d0557b9716f4` |
| `weapons/qjb95-1.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QJB-95-1_LSW/T_qjb95-1.uasset` | `efb0afd39475bb350880b4eef5374baf563da691c8eebf3147f18051aec6ced4` | `e1ba0ac0b463f130df05bb953b18b507e1f933d7faa11846dc6eb3e95eb0c477` |
| `weapons/qjb95-1_yma600.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QJB-95-1_LSW/T_qjb95-1_yma600.uasset` | `dd1b81fabb1443338a90777ab2e122896dbbfad261bd300c29dffdab99d13e69` | `07f0c25ed10942de1f3c2d9137368372dcb5ad95e70cab82b23d1e8510687d3c` |
| `weapons/QJY201.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QJY201/Textures/QJY201.uasset` | `6e5b42bf02d77c1864544d2579f5713f9f83b1c3267f3179dd3e1bad897170a7` | `e041e046241b63196eaf7787e519a76a3a05c11da9f57bcd3efa9c6160ba2843` |
| `weapons/QJY201_Optic.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QJY201/Textures/QJY201_Optic.uasset` | `029630579a6f03543007af7316347879433913438641e9799d8cc936a2178647` | `dc8d572dcaa5861c83a1cee7e7e3473cd1f125e694210a26418962a7e2dd03a6` |
| `weapons/qjy88.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QJY-88/qjy88.uasset` | `5d47a53284c277df4ca108e551640ae4090bbfa0076168605553b345054e9222` | `c4c0a897be61bf8e0528f9fddd917e7d213858e9d10d9d69a5af4bb0cf7761cb` |
| `weapons/qjy88_scope.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QJY-88/qjy88_scope.uasset` | `3786ca5368dea76acbecbcd3d8b9019b14aa5ba759e4a03ff3c355ef5f6c8e87` | `caf50308dd41f0ddb7787c231b9f0bda1f676a32cc7727f9448fdc032c9643d0` |
| `weapons/qjz89.webp` | `pakchunk301-Windows`: `SquadGame/Content/Vehicles/Emplaced_QJZ-89/qjz89.uasset` | `4d6e5428b77fce68e1c9fb6d3d1d1cf73e4790ffaf96841d779108018a9f3b71` | `ad211b9265d18a760900a983e3d86c3d06af9e860aa89feeaee32a4296bdf8d0` |
| `weapons/qlg10_bluesmoke.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1_QLG-10/qlg10_bluesmoke.uasset` | `cf2d883dd7e99dc1384eebca31af9efebfba77daf2c44c4c322dd000a7a87ae0` | `4ac2c7ec55e38ae7347048c6ae28ee6afaa3f4576d0cf4b8e0cb84c395475737` |
| `weapons/qlg10_gl.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1_QLG-10/qlg10_gl.uasset` | `7286fe48d1be3526ae7d47182599d98ad467490c089875d27e53fb912c98da90` | `99c009292599c4f1527d635c61697dc671c894142853b393b99ddcd35dd3a542` |
| `weapons/qlg10_redsmoke.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1_QLG-10/qlg10_redsmoke.uasset` | `eff48faad07bac7e6b173c4870a06118b918d8915065cf18320e2f2d8b55612c` | `e2a173fe33c13035175f3338cadd33ee7b04b0ba29cd326192f0729e41090405` |
| `weapons/qlg10_whitesmoke.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QBZ-95-1_QLG-10/qlg10_whitesmoke.uasset` | `12c59ae0bebc7fdc10c297da3432267363e72a6365b61acbf5dab7ed787a4a0e` | `13635b6f9caf7917a7beed592b62343959d89452ea88a4d03f74fbb121d745a5` |
| `weapons/QLZ87_HE.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QLZ-87/Textures/T_QLZ87_HE.uasset` | `230e331d75fb8756d9ff95ce1cfeb5d45ec1296f17e2fa1573fc12a0e1435ac5` | `224f787547bdf47bfe9d68787743e69db842837c1908e6c81f1a7727d7d63cad` |
| `weapons/QLZ87_Optic_HE.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QLZ-87/Textures/T_QLZ87_Optic_HE.uasset` | `1a36a51ab843f62a7ce91227c6ee473751fdc030e59a292fe4f559b46b6d69a8` | `451ee8c7545d009111c7899525fb990e0b74add2797c9f466f10498301794343` |
| `weapons/QLZ87_Vehicle_Optic_HE.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QLZ-87/Textures/T_QLZ87_Vehicle_Optic_HE.uasset` | `a872215b07905a420159945ff5d019f8bc1eda6108b39b01e7bb111c2414dd36` | `6bbcd176aff0703b25c6bf7c0973ab477210f806abed50f00a46e493cd7cafb8` |
| `weapons/qsz92.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/QSZ-92_Pistol/qsz92.uasset` | `4cff31d4890e7eaae65c508dc5ee0ef78213c224c8ae95a936f52bd579753909` | `c223982db05cb4b26e0697fcd3506ae30158a686e8a0266ba1f9949c66f5b935` |
| `weapons/rallypoint.webp` | `pakchunk0-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Equipment/rallypoint.uasset` | `e5df90cd8bde4676dd0bc293fe7b74e156e85a65013af70a7a17dd696f89a74c` | `f43c49766255fe3c8ae9a45f1f8b9697e43cc1fcaf651b49bbf4f7452b27cd25` |
| `weapons/rgo.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/RGO/Textures/rgo.uasset` | `314913848c750ba1b7b74beb93b68d0896db26acbfe926dee01bd768bcb526ba` | `701743d5cbff0cf664f7a8ff107d3334442ff2392f4f6c6242b0cf29ee72d772` |
| `weapons/rpg28.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/rpg28.uasset` | `0d3f4d22df9f453f822e3cbde4da5a7852c101a8a00c024757a1f7ff66e6506c` | `5e36cb0bd16d752a805292f5f31d3a63f75989eeeff257949d2f45b5c196adfa` |
| `weapons/rpg29_1p38.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/rpg29_1p38.uasset` | `bf0a13e4f06f94a39806599950b6d4951994e0424fda49ca4680e8034a934116` | `16f9e2611370d90414bca6854667f8969ee4fab65fa18ec4e0a5ecfb86053fe0` |
| `weapons/rpg7v2frag_tex.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/rpg7v2frag.uasset` | `3f88789dd107602ad1caa394b652974b9f31131ee4a3114435dca42a8189ff00` | `e10e61924831599d61a137bb2b6f8c4b869ba04bec898bc592b5436ef808c5c8` |
| `weapons/rpk.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk.uasset` | `2e63755cc81ed4471c9f64d00014fe26b21b4d62a5c3f8d4d184208c70cce571` | `60c0e5c37965530c138e39eda1a3036103fab614360282bb67fe5ba05c3641fb` |
| `weapons/rpk74.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk74.uasset` | `8fa231c514fc2330764c3cfe889bb7e494175407d00a082187c4af6626b590b0` | `5390705989811db26a3ab05a2f421aec78dc0dc0f0772680bbaf68c883fbec7e` |
| `weapons/rpk74_1p29.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk74_1p29.uasset` | `f5d688606a3f36cb3c0e61d49b399c256dec319e6e028f5924a472374886fb64` | `737eccae00306119376df5c5376a6a999f47fa85c84037ddd8607a608c2e08f0` |
| `weapons/rpk74_1p78.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk74_1p78.uasset` | `7a4aac010371d77d9d1afaf84d50471d120c5d2903ece303fe1146fd8f43ee4d` | `8397ef7cbbc685f7a2713c969b5aa5d92b5b2ae92f28bd9c6aed1e8343a1d29d` |
| `weapons/rpk74_m150.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk74_m150.uasset` | `56b5c7a1f48c74a6e1b8af903edb78870f8bcaa5d3e8b6a3f5fd2e6cf9d243e6` | `a98d4ce64292254e3f6e55d907d5f65e9ebae08692b16ef3bad96223b7b21e93` |
| `weapons/rpk74_okp7.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk74_okp7.uasset` | `8615ddd5f5a02cd5993b64a01ed80147e38c77ab444a7e341554867ce2c3057b` | `9176fb019a46f34e1ab0eb0b2e4d1826cc9b58ad1f27426b374dd97de070b8ee` |
| `weapons/rpk_1p29.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk_1p29.uasset` | `92cdfa69e61a4beb81e6de81686e2f46c8d6ded9c45fbdddd16febae277dffac` | `d486cb6bb30e6156b84a1835178178e1250fad7b3af35cd90828d93c7ccca48a` |
| `weapons/rpk_okp7.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk_okp7.uasset` | `87b1c3bbb62b175d8178bd685e19a6848e2b711038bfc30e73da268442858828` | `07166fa0903da3f4b231311b8dff65dfab8e0e69383f4477e696891dc3a63fa4` |
| `weapons/rpk_pso1.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk_pso1.uasset` | `dec793e8843f685069dff00470f8f345d2bde195cefd3261a19571a911f82022` | `0eff4ed99e6b640ecb7d8447dd038e103a895c668a1ad9dea75b8b221ea0915b` |
| `weapons/rpk_Yoloson.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/MachineGuns/rpk_Yoloson.uasset` | `d0bd528526b12d2966b105d30ed7dc911d6e7b315630a6bae82f93c0a1b07611` | `0e95e5329de692d60bc4e4cb8128b6f1d0134953eff47366596dfeb8d11b6a50` |
| `weapons/sar109t.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/SubmachineGuns/T_sar109t.uasset` | `89b29ab4b2c298ff85c43a46bb0ca49a6b98cfcc4e84e14411550183187fbd07` | `8ad5527afd82fb59be46fdfb75ae6d1c1716049cc84e1a10e3f8e27b567a6718` |
| `weapons/sar109t_hna.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/SubmachineGuns/T_sar109t_hna.uasset` | `fd9b9920392cee2320e225f544586dcefdc2d35fef333f7f8ef0d3bc804ebf6a` | `2e5b3d41735d59f842ee67fd19a328e682da7d3e38c1b4bdc89240ae33105026` |
| `weapons/sar9.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Pistols/T_sar9.uasset` | `2c5f16cfabe7004e511961d0cad9493019929f995231467877ee92f7567a68d3` | `1be862e23cba1fb6088d03ce4013547456211c631cb0a77e67586c6cf1e1affa` |
| `weapons/SKSTazco_Ironsight.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_SKSTazco_Ironsight.uasset` | `67bb2d0c67351c2b5b01fd9992baeb90b8e7e86885c511c29dc0de86cc7c6c89` | `c5f70ce20da361143f1547132c4c51d6ac0ed0c93833c517d0b48632b01e71ac` |
| `weapons/SKSTazco_M150.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_SKSTazco_M150.uasset` | `13ece7ce5025df85d9bd196eb6d2ecfcf67e452845ab1fcfbe0543fbde560faf` | `15e1077312705fedeec567850660e88090a6edfb954e7cf6eb1755640a6e00a6` |
| `weapons/SKSTazco_T800.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_SKSTazco_T800.uasset` | `1a67b55811b5350807dc93f6b1129958fe660f612bca228521422d4eaff03a9a` | `9992e2055eea3567c6ee8a67d3d72deab2fa1812be9346751fd91b2ae4e72967` |
| `weapons/sl40_gl.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/T_sl40_gl.uasset` | `3a32a5010e8095b50227bab814725d86ed58c31b37e57fbe5b67f30abf554060` | `67a3f18e5730e722f3c0907254655e060d9bec21fd659d7b1268082747ecd6c3` |
| `weapons/sl40_gl_bluesmoke.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/T_sl40_gl_bluesmoke.uasset` | `94d1b5a2086db3c31e3ce64f3b3bb34a75fd39bb3b860ffd9f71725a600d73ed` | `9acc3c082db354c076bc9d42f3e609b706a4224a594fdd9070dbda77c5006506` |
| `weapons/sl40_gl_redsmoke.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/T_sl40_gl_redsmoke.uasset` | `28cdd3dcac4cdf2fff65591734dcb3be8432da3375a3a37ee0d82528de63e505` | `b273c222936be2d1ee306cbcbd69abbc8d618208ea02e8b321fae967c7fd438e` |
| `weapons/sl40_gl_whitesmoke.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/GrenadeLaunchers/T_sl40_gl_whitesmoke.uasset` | `f20542bf2fd94478df0bcd5fd3b1fd63a3f5eb41ac9077ce886461d8f0f34fa4` | `b9002f034030082c069b6eca262a6193a010870c6e24b1ebe23ea3a85ea38135` |
| `weapons/smaw_heat.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/smaw_heat.uasset` | `dbf924cc4e7402a64f9481a786a736e934a41ed0bd0e461b5558f58e040ce12a` | `e2f85cb4d13214fa0fd9c2a5b3992b7a339c4968867e482340a6879f8691fe89` |
| `weapons/smaw_spottingrifle.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/smaw_spottingrifle.uasset` | `a117b1ae92241f5cf21ec25c510dae60f0d59d3e89a07872562fc95bb9c1bb8a` | `fe7e3047efc9e00aec842c07218a5eb5039a9e56b2f0aac3e3fb14379108d861` |
| `weapons/smaw_tandem.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/RocketLaunchers/smaw_tandem.uasset` | `2ab3778c58811cabd7987ed615bb61eb494457d041f524aeb838454b9eae5540` | `aea669d777214810663494c48038ab921df990e0558124b9e1d756d30743dbc1` |
| `weapons/SOCP_Knife.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Melee/T_SOCP_Knife.uasset` | `902a27a6c28455ee8248d96976babf56bfb55faa59db035b152a878abbea04a0` | `8fa146b99ed2e701f518c0f9763f782c27db094129b236009786e02e13b5ed78` |
| `weapons/Stugna_Laptop.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Equipment/Stugna_Laptop.uasset` | `a3f1d77e43bed9043fa6e51faf21d4675115a1820790a14273a5cd93bf3be74a` | `8c66bf1f68367859bea8986f49fbe97fed8eef1a27c5f93bf0bfa43edff6e329` |
| `weapons/sv98m.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_sv98m.uasset` | `a45fc804a7827753cb4e71e712e67e8945d68b31c90b3bb4ede6ed87bc33608f` | `b12ae78467eef6b2f6665e4d5200012c24d1216305661269b642965459ad99ab` |
| `weapons/SVDM.webp` | `pakchunk328-Windows`: `SquadGame/Content/Art/Items/SVDM/T_SVDM.uasset` | `6f007d4e20be1a15a5a469f06a10f20f094ed3a7cbddc71659250b351f7cf35e` | `0fe8fc9e0d6fb6784a512b66868de59ad2589cbe98ea258cae7d7bc546fd7f87` |
| `weapons/TW_338_SWS.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_TW_338_SWS.uasset` | `6826f7a1b57456713d02d42d360f3510070573485889bd474a51ad8812a0d134` | `4628cdcaf1a4b73148fc723028abdaa185413f38d234afdd100c82ada52b673b` |
| `weapons/type72_mine.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/Type72Mine/type72_mine.uasset` | `bdbefb186b37dfd748b68132b748354d60935f9a015c6191518bb9884520ba11` | `23dc3a87b1cbb6dcf8b43b9993840358a8f61bdca02b124a3bf5169957167744` |
| `weapons/type86p.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/Type86P_Frag/type86p.uasset` | `47eebdcb3710a0290987c1a59771b94a56b3e4bd768b4e067815cce98b14143b` | `4528551cf37de6dce58b73a76b1800b279cd956add4e337a1b7b52441fbe9f96` |
| `weapons/uar10.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/UAR-10/UI/uar10.uasset` | `79fb741c490fecc9cc313a622a38f1814a4445e8262c9f0826db2f174165e06f` | `106e8ac758d3295ae4059fbb57cd17096e27536db84451c03a4306cfe1d44eef` |
| `weapons/uar10_iron.webp` | `pakchunk378-Windows`: `SquadGame/Content/Art/Items/UAR-10/UI/uar10_iron.uasset` | `8e70815413ca0cd8097877e3dff90d7264ca022ced5659d7545ba244a6daa609` | `3aafa589fc658682578c0b924f2cb317d53bddfb10d62e81cbf424f4e7f4e40f` |
| `weapons/VOG17_UZRGM_Frag01.webp` | `pakchunk375-Windows`: `SquadGame/Content/Blueprints/Items/Grenades/VOG17_UZRGM_Frag/T_VOG17_UZRGM_Frag01.uasset` | `ecae6cfd2b23c5175fc65b04007feab21fa85d5b87cf776e15b91c9fe5d4ce61` | `9ed3e33abf5dbb411178f0b36a90b9e03877157e1b28c0a87f2cdd6fee1a933b` |
| `weapons/VSS_Optic.webp` | `pakchunk2-Windows`: `SquadGame/Content/UI/HUD/Inventory/Weapons/Rifles/T_VSS_Optic.uasset` | `257eb38b21a06b7d1f0c1b1acd91f8c05dcb2d4173e44eb1521ddff50efe4f71` | `9655b3fec75158a2e77cfb81b13e25ce88f8f2c7bf75e11d882e6b3d50d9c742` |
| `weapons/WJQ308_Shovel.webp` | `pakchunk302-Windows`: `SquadGame/Content/Art/Items/WJQ-308_Shovel/WJQ308_Shovel.uasset` | `d8d4e6722a140e7c75f16dfc28c8933e56ea070ce1cf7163270352aa601bc7dc` | `0f9d87d2998279f879623a7d3201607c6e58beb19e147f4a2c86864566eb5f53` |
