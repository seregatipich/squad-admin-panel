import { describe, expect, it } from 'vitest';
import {
  assetKey,
  mapImageSrc,
  vehicleCauseIconSrc,
  vehicleIconSrc,
  weaponIconSrc,
} from './squad-assets';

describe('assetKey', () => {
  it('removes the engine decorations and ignores case and separators', () => {
    expect(assetKey('BP_AK74M_C')).toBe('ak74m');
    expect(assetKey('bp_ak74m')).toBe('ak74m');
    expect(assetKey('Ppsh41_Stick')).toBe(assetKey('ppsh-41_stick'));
  });

  it('removes the instance number that follows the _C suffix', () => {
    expect(assetKey('BP_SVD_C_2147480000')).toBe('svd');
  });

  it('keeps a number that is part of the name', () => {
    expect(assetKey('BP_M4_M203')).toBe('m4m203');
    expect(assetKey('RPG7_Tandem_Heat_Proj2')).toBe('rpg7tandemheatproj2');
  });
});

describe('weaponIconSrc', () => {
  it('matches an icon file by its name', () => {
    expect(weaponIconSrc('BP_AK74M_1P78')).toBe('/weapons/ak74m_1p78.webp');
    expect(weaponIconSrc('BP_M4_Carryhandle_Foregrip')).toBe(
      '/weapons/M4_Carryhandle_foregrip.webp',
    );
    expect(weaponIconSrc('BP_Ppsh41_Stick')).toBe('/weapons/ppsh-41_stick.webp');
  });

  it('resolves an id with the _C suffix and the instance number of a spawned actor', () => {
    expect(weaponIconSrc('BP_SVD_C_2147480000')).toBe('/weapons/svd.webp');
    expect(weaponIconSrc('BP_AKM_C_2147480123')).toBe('/weapons/akm.webp');
    expect(weaponIconSrc('BP_AKM_C')).toBe('/weapons/akm.webp');
  });

  it('follows an explicit alias for the same weapon in another loadout', () => {
    expect(weaponIconSrc('BP_AK74_Pro')).toBe('/weapons/ak74.webp');
    expect(weaponIconSrc('BP_AK74M_1mag')).toBe('/weapons/ak74m.webp');
    expect(weaponIconSrc('BP_AKS74U_Pro_45Rnd')).toBe('/weapons/aks74u_45rnd.webp');
  });

  it('gives a launcher round its own icon instead of the launcher', () => {
    expect(weaponIconSrc('BP_RPG26_Rocket_Proj2')).toBe('/weapons/rpg26.webp');
    expect(weaponIconSrc('BP_AT4_Rocket_Proj2')).toBe('/weapons/at4.webp');
    expect(weaponIconSrc('BP_M3MAAWS_Tandem_Heat_Proj2')).toBe('/weapons/m3maaws_tandem.webp');
  });

  it.each([
    // Only variants of one weapon fire these rounds: the icon is that weapon loaded with the round.
    ['BP_M72A7_Rocket_Proj2', '/weapons/m72law.webp'],
    ['BP_RPG7_Frag_Proj2', '/weapons/rpg7frag.webp'],
    ['BP_RPG7_Heat_Proj2', '/weapons/rpg7heat.webp'],
    ['BP_RPG7_Tandem_Heat_Proj2', '/weapons/rpg7tandem.webp'],
    ['BP_40MM_MK19_Proj', '/weapons/MK19.webp'],
    ['BP_35MM_Proj_QLZ87_HEDP', '/weapons/QLZ87_HE.webp'],
    ['BP_Kornet_Proj2', '/weapons/kornet.webp'],
    ['BP_Mortarround_120mm_Airburst', '/weapons/81mm_mortar_he.webp'],
  ])('gives %s the icon of the one weapon that fires it', (round, icon) => {
    expect(weaponIconSrc(round)).toBe(icon);
  });

  it.each([
    // Different weapons fire these rounds, so the round does not say which one it was.
    'BP_Konkurs_Proj2',
    'BP_SMAW_Heat_Proj2',
    'BP_Projectile_7_62mm',
    'BP_Projectile_Melee',
  ])('gives no icon to %s, which different weapons fire', (round) => {
    expect(weaponIconSrc(round)).toBeNull();
  });

  it('never falls back to a similar-looking name', () => {
    // The old matcher picked the shortest icon whose name is a prefix of the id.
    expect(weaponIconSrc('BP_M4_SomethingNew')).toBeNull();
    expect(weaponIconSrc('BP_MG3_SomethingNew')).toBeNull();
    expect(weaponIconSrc('BP_AK74_SomethingNew')).toBeNull();
    expect(weaponIconSrc('BP_RPG7V2_C')).toBeNull();
    expect(weaponIconSrc('BP_AK74MGP25_Rifle_1P29')).toBeNull();
  });

  it('keeps variants apart where each has its own icon', () => {
    expect(weaponIconSrc('BP_AK74MGP25_Rifle_1P63')).toBe('/weapons/ak74mgp25_1p63.webp');
    expect(weaponIconSrc('BP_AK74MGP25_Rifle_1P78')).toBe('/weapons/ak74mgp25_1p78.webp');
    expect(weaponIconSrc('BP_AKS74U_45Rnd')).toBe('/weapons/aks74u_45rnd.webp');
  });

  it('gives the AK-74 GP-25 with the 1P63 the texture the game uses for that class', () => {
    // BP_AK74GP25_Rifle_1P63 names the HUD texture T_ak74gp25_1p63, not the AK-74M one it used to borrow.
    expect(weaponIconSrc('BP_AK74GP25_Rifle_1P63')).toBe('/weapons/ak74gp25_1p63.webp');
  });

  it('gives no icon to a soldier class or a generic projectile', () => {
    expect(weaponIconSrc('BP_Soldier_RU_Medic')).toBeNull();
    expect(weaponIconSrc('BP_Projectile')).toBeNull();
  });

  it('returns null for empty input and for names that collide with object properties', () => {
    expect(weaponIconSrc(null)).toBeNull();
    expect(weaponIconSrc(undefined)).toBeNull();
    expect(weaponIconSrc('')).toBeNull();
    expect(weaponIconSrc('constructor')).toBeNull();
    expect(weaponIconSrc('__proto__')).toBeNull();
  });
});

describe('weaponIconSrc: imported upstream icons (#174)', () => {
  it.each([
    ['BP_C7A2', '/weapons/c7a2.webp'],
    ['BP_C8A3', '/weapons/c8a3.webp'],
    ['BP_C8A3_C79A2', '/weapons/c8a3_c79a2.webp'],
    ['BP_C8A3_M203', '/weapons/c8a3_m203.webp'],
    ['BP_C9A2', '/weapons/C9A2_Irons.webp'],
    ['BP_C14', '/weapons/c14.webp'],
    ['BP_C6A1', '/weapons/c6a1.webp'],
    ['BP_BrowningHP', '/weapons/browningHP_CAF.webp'],
    ['BP_L7A2', '/weapons/mag58.webp'],
    ['BP_CarlGustavM2', '/weapons/carlgustavm2.webp'],
    ['BP_CarlGustavM2_FFV441D_No78mk1', '/weapons/carlgustavm2_no78mk1.webp'],
    ['BP_G3A3_zpoint', '/weapons/g3a3_zpoint.webp'],
    ['BP_G3KA4_zpoint', '/weapons/g3ka4_zpoint.webp'],
    ['BP_HK51_zpoint', '/weapons/hk51_zpoint.webp'],
  ])('matches the file of %s', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    // The game gives each loadout its own HUD texture (T_c7a2_irons, T_c7a2_eotech_foregrip, ...), so the
    // base icon the 2021 archive offered is no longer borrowed (issue #174, client build 26005399).
    ['BP_C7A2_C79A2', '/weapons/c7a2_standard.webp'],
    ['BP_C7A2_C79A2_Foregrip', '/weapons/c7a2_c79a2_foregrip.webp'],
    ['BP_C7A2_ET552_Foregrip', '/weapons/c7a2_eotech_foregrip.webp'],
    ['BP_C7A2_Ironsights', '/weapons/c7a2_irons.webp'],
    ['BP_C7A2_Ironsights_Foregrip', '/weapons/c7a2_irons_foregrip.webp'],
    ['BP_C7A2_1mag', '/weapons/c7a2_irons.webp'],
    ['BP_C8A3_C79A2_Foregrip', '/weapons/C8A3C79A2_Foregrip.webp'],
    ['BP_C8A3_ET552_Foregrip', '/weapons/C8A3_Eotech_Foregrip.webp'],
    ['BP_C8A3_Ironsights_4mags', '/weapons/C8A3_Ironsight.webp'],
    ['BP_C8A3_Ironsights_Foregrip', '/weapons/C8A3_Ironsight_Foregrip.webp'],
    ['BP_C8A3_ET552_M203', '/weapons/C8A3M203EoTech.webp'],
    ['BP_C9A2_C79A2', '/weapons/c9a2_tex.webp'],
    ['BP_C9A2_Foregrip', '/weapons/c9a2_foregrip_irons.webp'],
    ['BP_BrowningHP_ADF', '/weapons/Browning_HiPower.webp'],
  ])('gives the loadout %s the HUD texture of that very class', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    ['BP_M4_M68', '/weapons/M4_aimpoint.webp'],
    ['BP_M4_M68_Foregrip', '/weapons/m4_aimpoint_foregrip.webp'],
  ])('gives the M4 with the M68 optic the Aimpoint icon: %s', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    ['BP_Kornet_Safir_Weapon', '/weapons/bgm71_tow.webp'],
    ['BP_Deployable_M112_C4Explosive_Timed', '/weapons/m112_c4explosive_timed.webp'],
    ['BP_Razorwire_Dirty_2', '/weapons/razorwire.webp'],
    ['BP_Razorwire_clean_2_C_2147480000', '/weapons/razorwire.webp'],
    ['BP_Barbed_Razor_Wire_02', '/weapons/razorwire.webp'],
    ['BP_Projectile_30mm_HE_Green', '/weapons/30mm_he.webp'],
    ['BP_Projectile_23mm_HE_Green', '/weapons/30mm_he.webp'],
  ])('gives the placed object or the ammunition %s its game icon', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    // The game client settles these: the blueprint of the class (or its parent) names the HUD texture.
    ['BP_C6A1_DoorGun', '/weapons/m240b.webp'],
    ['BP_Kord_Tigr', '/weapons/nsv.webp'],
    ['BP_AK74_45rnd', '/weapons/ak74_45rnd.webp'],
    ['BP_DShK_Technical_Shield', '/weapons/dshk.webp'],
    ['BP_BMP2_2A42_AP', '/weapons/30mm_ap.webp'],
    ['BP_BTR80_RUS_KPVT', '/weapons/14_5mm_ap.webp'],
    ['BP_M1126_CROWS_M2', '/weapons/m2browning.webp'],
    ['BP_InfantryRazorwire', '/weapons/razorwire.webp'],
    // A placed actor takes the icon of the item whose static info places it.
    ['BP_Deployable_IED', '/weapons/IED.webp'],
    ['BP_Deployable_M15Mine', '/weapons/m15_mine.webp'],
    ['BP_Deployable_TM62Mine', '/weapons/tm62_mine.webp'],
    // A round that every blueprint firing it draws with one HUD texture.
    ['BP_Mortarround4', '/weapons/81mm_mortar_he.webp'],
    ['BP_TOW_Proj', '/weapons/bgm71_tow.webp'],
    ['BP_S5_Proj2', '/weapons/s5rocket.webp'],
    ['BP_Projectile_30mm_HE', '/weapons/30mm_he.webp'],
    ['BP_Projectile_120mm_HEAT', '/weapons/tank_heat.webp'],
    ['BP_Projectile_125mm_Frag', '/weapons/tank_frag.webp'],
  ])('gives %s the HUD texture its blueprint names', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });
});

describe('weaponIconSrc: game HUD textures (#241)', () => {
  it.each([
    // A class named like its texture file.
    ['BP_MP5A3', '/weapons/mp5a3.webp'],
    ['BP_MP5A3_T800', '/weapons/MP5A3_T800.webp'],
    ['BP_Mosin_M1891', '/weapons/mosinm1891.webp'],
    ['BP_M4_Wormpool_T800', '/weapons/M4_Wormpool_T800.webp'],
    ['BP_M14_M68', '/weapons/m14_m68.webp'],
    ['BP_RPD', '/weapons/rpd.webp'],
    ['BP_MG3', '/weapons/mg3.webp'],
    ['BP_F89_Specter', '/weapons/f89_specter.webp'],
    ['BP_MPT76_HNA', '/weapons/mpt76_hna.webp'],
    ['BP_C7A2_C79A2_M203A1', '/weapons/C7A2_c79a2_m203a1.webp'],
  ])('matches the texture file of %s by name', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    // A class whose HUD texture has another name: one alias, the texture of that very class.
    ['BP_M16_Wormpool_M150', '/weapons/M16_Wormpool_M150_Foregrip.webp'],
    ['BP_M16_Wormpool_M150_Semi', '/weapons/M16_Wormpool_M150_Foregrip.webp'],
    ['BP_M16_Wormpool_EXPS', '/weapons/M16_Wormpool_EXPS_Foregrip.webp'],
    ['BP_M16_Wormpool_T800', '/weapons/M16_Wormpool_T800_Foregrip.webp'],
    ['BP_M16_Wormpool_Meupold', '/weapons/M16_Wormpool_Meupold_Bipod.webp'],
    ['BP_M16A4_M150_Foregrip', '/weapons/M16A4_acog_foregrip.webp'],
    ['BP_M4_SimonOffense_EXPS', '/weapons/M4_SimonOffense_EXPS_Foregrip.webp'],
    ['BP_M4_SimonOffense_T800', '/weapons/M4_SimonOffense_T800_Foregrip.webp'],
    ['BP_M4_Wormpool_EXPS', '/weapons/M4_Wormpool_EXPS_Foregrip.webp'],
    ['BP_M4_Wormpool_M150', '/weapons/M4_Wormpool_M150_Foregrip.webp'],
    ['BP_M4_Wormpool_Ironsights', '/weapons/M4_Wormpool_Ironsights_Foregrip.webp'],
    ['BP_EF88_ET552_Foregrip', '/weapons/EF88_Eotech.webp'],
    ['BP_EF88_ET552_Grippod', '/weapons/EF88_Eotech_Grippod.webp'],
    ['BP_EF88_Specter_Grippod', '/weapons/EF88_Grippod.webp'],
    ['BP_EF88_Specter_SL40', '/weapons/EF88_SL40.webp'],
    ['BP_HK417_Optic', '/weapons/HK417.webp'],
    ['BP_AUG', '/weapons/F88.webp'],
    ['BP_MP5A3_T800_9Mag', '/weapons/MP5A3_T800.webp'],
  ])('follows the alias of %s to the texture the game gives that class', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    // The dedicated server build strips the texture references of these weapons; the game client names them (issue #174).
    ['BP_QBZ191_Optic_QMK171A', '/weapons/QBZ191_QMK171A.webp'],
    ['BP_QBZ192_Holo', '/weapons/QBZ192_Holo.webp'],
    ['BP_QBU-191_DMR_Optic_QMK-191', '/weapons/QBU191_QMK191.webp'],
    ['BP_QCW05_Holo_Suppressor', '/weapons/QCW05_Holo_Suppressed.webp'],
    ['BP_Malyuk_545_M150', '/weapons/malyuk_545_m150.webp'],
    ['BP_SVDM_Optic', '/weapons/SVDM.webp'],
    ['BP_UAR-10_Optic', '/weapons/uar10.webp'],
    ['BP_EF88_Specter_Foregrip', '/weapons/EF88.webp'],
    ['BP_HK416_SDO', '/weapons/M27_Optic_Bipod.webp'],
    ['BP_TW_338_SWS', '/weapons/TW_338_SWS.webp'],
    ['BP_AK101_PushCO_EXPS', '/weapons/AK101_HNA.webp'],
    ['BP_AK101_PushCO_T800_Foregrip', '/weapons/AK101_T800_Foregrip.webp'],
  ])('gives %s the texture the game client names for that class', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });
});

describe('weaponIconSrc: game client HUD textures (#174)', () => {
  it.each([
    // A parent blueprint that is a real weapon sets the texture its variants inherit.
    ['BP_M4', '/weapons/M4_ironsights.webp'],
    ['BP_AK74_Pro', '/weapons/ak74.webp'],
    ['BP_AK74_EXPS_Pro', '/weapons/ak74_exps.webp'],
    ['BP_M4M203_Rifle_Woodland', '/weapons/M4_m203.webp'],
    ['BP_CarlGustavM2_FFV551_No78Mk1', '/weapons/carlgustavm2_no78mk1.webp'],
  ])('follows the blueprint chain of %s', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    // The name of the class equals the file of another texture: that texture got a `_tex` suffix.
    ['BP_BrowningHP', '/weapons/browningHP_CAF.webp'],
    ['BP_Browning_P35_5Mags', '/weapons/browninghp_tex.webp'],
    ['BP_C9A2', '/weapons/C9A2_Irons.webp'],
    ['BP_RPG7V2_Frag', '/weapons/rpg7frag.webp'],
    ['BP_RPG7V1_Frag_2Mag', '/weapons/rpg7v2frag_tex.webp'],
  ])('keeps the class and the texture of %s apart', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    // The class sets no texture, so the game draws the default of its `BP_Generic*` base (or
    // `BP_TankGun`): that is the icon a player holding the weapon sees.
    ['BP_Bayonet2000_C_2147480000', '/weapons/m9_bayonet.webp'],
    ['BP_C13Frag', '/weapons/m67.webp'],
    ['BP_AGS-17_Weapon', '/weapons/m2browning.webp'],
    ['BP_Emplaced_F2_Milan', '/weapons/bgm71_tow.webp'],
    ['BP_L131A1', '/weapons/glock17.webp'],
    ['BP_M256A1_AP', '/weapons/tank_sabot.webp'],
    ['BP_2A46M_AP', '/weapons/tank_sabot.webp'],
    ['BP_EmplacedM2_Weapon_ACOG', '/weapons/m2browning.webp'],
    ['BP_Technical_M252mortar', '/weapons/81mm_mortar_he.webp'],
    // No `BP_` prefix, so the client export skipped them; the server build names the texture.
    ['LAV_M252_AP', '/weapons/30mm_ap.webp'],
    ['Coyote_M252_HE_Woodland', '/weapons/30mm_he.webp'],
    ['ASLAV_762', '/weapons/coaxialmachinegun_m240c.webp'],
    ['BP_MTLB_PKT_Militia', '/weapons/coaxialmachinegun.webp'],
  ])('gives %s the texture the game draws for it', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it('keeps the abstract generic bases themselves without an icon', () => {
    expect(weaponIconSrc('BP_GenericMelee')).toBeNull();
    expect(weaponIconSrc('BP_TankGun')).toBeNull();
  });
});

describe('vehicleCauseIconSrc', () => {
  it.each([
    ['BP_BTR82A_RUS', '/vehicles/map_ifv.webp'],
    ['BP_BFV_C_2147480000', '/vehicles/map_trackedifv.webp'],
    ['BP_MI8_AFU', '/vehicles/map_transporthelo.webp'],
    ['BP_M1A2', '/vehicles/map_tank.webp'],
    ['BP_M1A2_Turret_Woodland', '/vehicles/map_tank.webp'],
  ])('gives the vehicle %s the map symbol its blueprint names', (cause, icon) => {
    expect(vehicleCauseIconSrc(cause)).toBe(icon);
  });

  it('gives no symbol to a weapon, a wreck cause, an unknown class or an empty value', () => {
    expect(vehicleCauseIconSrc('BP_AK74M')).toBeNull();
    expect(vehicleCauseIconSrc('btr_82_Destroy')).toBeNull();
    expect(vehicleCauseIconSrc('BP_Mystery_C')).toBeNull();
    expect(vehicleCauseIconSrc('constructor')).toBeNull();
    expect(vehicleCauseIconSrc(null)).toBeNull();
  });
});

describe('vehicleIconSrc', () => {
  it('uses the catalog class for a vehicle without its own entry', () => {
    expect(vehicleIconSrc('Tigr_RWS', 'Recon')).toBe('/vehicles/map_jeep_turret.webp');
    expect(vehicleIconSrc('M1A2', 'MBT')).toBe('/vehicles/map_tank.webp');
    expect(vehicleIconSrc('MI8', 'Heli')).toBe('/vehicles/map_transporthelo.webp');
    expect(vehicleIconSrc('RHIB', 'Boat')).toBe('/vehicles/map_boat.webp');
    expect(vehicleIconSrc('Ural375', 'Logi')).toBe('/vehicles/map_truck_logistics.webp');
  });

  it('gives a wheeled APC or IFV the generic symbol, never a tracked hull', () => {
    expect(vehicleIconSrc('BTR80', 'APC')).toBe('/vehicles/map_apc.webp');
    expect(vehicleIconSrc('M1126_CROWS_M2', 'APC')).toBe('/vehicles/map_apc.webp');
    expect(vehicleIconSrc('LAV25', 'IFV')).toBe('/vehicles/map_ifv.webp');
    expect(vehicleIconSrc('BTR82A', 'IFV')).toBe('/vehicles/map_ifv.webp');
    expect(vehicleIconSrc('SomeNewWheeledAPC', 'APC')).toBe('/vehicles/map_apc.webp');
  });

  it('gives a known tracked vehicle its tracked silhouette', () => {
    expect(vehicleIconSrc('BMP2', 'IFV')).toBe('/vehicles/map_trackedifv.webp');
    expect(vehicleIconSrc('M2A3', 'IFV')).toBe('/vehicles/map_trackedifv.webp');
    expect(vehicleIconSrc('MTLB_VMK', 'APC')).toBe('/vehicles/map_trackedapc.webp');
  });

  it('gives a reconnaissance hull and the technical the symbol the game client names for them', () => {
    expect(vehicleIconSrc('FV107', 'Recon')).toBe('/vehicles/map_trackedrecon.webp');
    expect(vehicleIconSrc('Coyote', 'Recon')).toBe('/vehicles/map_wheeledrecon.webp');
    expect(vehicleIconSrc('Technical_DShK', 'Transport')).toBe('/vehicles/map_jeep.webp');
  });

  it('resolves an asset id with the engine decorations', () => {
    expect(vehicleIconSrc('BP_BMP1_C_2147480000')).toBe('/vehicles/map_trackedifv.webp');
    expect(vehicleIconSrc('BP_BMP1_C')).toBe('/vehicles/map_trackedifv.webp');
  });

  it('shows nothing for an unknown vehicle without a class, or with a class too broad for one symbol', () => {
    expect(vehicleIconSrc('BP_Mystery_C')).toBeNull();
    expect(vehicleIconSrc('BP_Mystery_C', null)).toBeNull();
    expect(vehicleIconSrc('BP_Mystery_C', 'Other')).toBeNull();
    expect(vehicleIconSrc('BP_Mystery_C', 'Emplacement')).toBeNull();
    expect(vehicleIconSrc('BP_Mystery_C', 'constructor')).toBeNull();
    expect(vehicleIconSrc(null)).toBeNull();
  });

  it('does not guess a class from the name', () => {
    expect(vehicleIconSrc('BP_MBT_T72B3_C')).toBeNull();
    expect(vehicleIconSrc('BP_BTR80')).toBeNull();
  });
});

describe('mapImageSrc', () => {
  it('ignores the game mode and the version of a layer id', () => {
    expect(mapImageSrc('Mutaha')).toBe('/maps/Mutaha.webp');
    expect(mapImageSrc('Gorodok_RAAS_v1')).toBe('/maps/Gorodok.webp');
    expect(mapImageSrc('Yehorivka_AAS_v11')).toBe('/maps/Yehorivka.webp');
    expect(mapImageSrc('Sumari_Seed_v1')).toBe('/maps/Sumari.webp');
    expect(mapImageSrc('Narva_Skirmish_v1')).toBe('/maps/Narva.webp');
    expect(mapImageSrc('AlBasrah_AAS_v3_CL')).toBe('/maps/Al_Basrah.webp');
    expect(mapImageSrc('Manicouagan_Seed_v2_CL')).toBe('/maps/Manic.webp');
    expect(mapImageSrc('Yehorivka_AAS_v1_WP')).toBe('/maps/Yehorivka.webp');
    expect(mapImageSrc('FoolsRoad_AAS_v1')).toBe('/maps/Fools_Road.webp');
  });

  it('finds the image of an id whose map is spelled longer in the layer list', () => {
    expect(mapImageSrc('Sumari_AAS_v1')).toBe('/maps/Sumari.webp');
    expect(mapImageSrc('Kohat_RAAS_v2')).toBe('/maps/Kohat.webp');
    expect(mapImageSrc('Tallil_RAAS_v1')).toBe('/maps/Tallil.webp');
  });

  it('has no image for the short map name of the Lashkar layers (the image is Lashkar_Valley)', () => {
    expect(mapImageSrc('Lashkar_Insurgency_v1')).toBeNull();
  });

  // The match log prints the spaced form (`... on layer Harju RAAS v1`), not the layer id.
  it('matches the spaced layer name the match log prints', () => {
    expect(mapImageSrc('Al Basrah Invasion v3')).toBe('/maps/Al_Basrah.webp');
    expect(mapImageSrc("Fool's Road AAS v1")).toBe('/maps/Fools_Road.webp');
    expect(mapImageSrc('Lashkar Valley Insurgency v1')).toBe('/maps/Lashkar_Valley.webp');
  });

  it('follows an alias where the spaced layer name is longer than the image name', () => {
    expect(mapImageSrc('Sumari Bala AAS v1')).toBe('/maps/Sumari.webp');
    expect(mapImageSrc('Kohat Toi RAAS v2')).toBe('/maps/Kohat.webp');
    expect(mapImageSrc('Manicouagan_RAAS_v1')).toBe('/maps/Manic.webp');
    expect(mapImageSrc('Tallil Outskirts Destruction v1')).toBe('/maps/Tallil.webp');
  });

  it('returns null for a map without an image, an empty name and prefix lookalikes', () => {
    expect(mapImageSrc('Harju_RAAS_v1')).toBeNull();
    expect(mapImageSrc('BlackCoast_AAS_v1')).toBeNull();
    expect(mapImageSrc('Narvalike_AAS_v1')).toBeNull();
    expect(mapImageSrc('')).toBeNull();
    expect(mapImageSrc(null)).toBeNull();
    expect(mapImageSrc(undefined)).toBeNull();
  });
});
