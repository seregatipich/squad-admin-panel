import { describe, expect, it } from 'vitest';
import { assetKey, mapImageSrc, vehicleIconSrc, weaponIconSrc } from './squad-assets';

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
    // BP_HAR66 ("HAR-66", HUD texture T_HAR66) fires the round of the M72A7 LAW.
    'BP_M72A7_Rocket_Proj2',
    // BP_RPG7, BP_RPG7V1 and BP_RPG7V2 fire one round each and carry three different HUD textures.
    'BP_RPG7_Frag_Proj2',
    'BP_RPG7_Heat_Proj2',
    'BP_RPG7_Tandem_Heat_Proj2',
  ])('gives no icon to %s: several launchers with different icons fire that round', (round) => {
    expect(weaponIconSrc(round)).toBeNull();
  });

  it('never falls back to a similar-looking name', () => {
    // The old matcher picked the shortest icon whose name is a prefix of the id.
    expect(weaponIconSrc('BP_M4')).toBeNull();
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
    // BP_AK74GP25_Rifle_1P63 draws the HUD texture ak74mgp25_1p63, not the one of the plain GP-25.
    expect(weaponIconSrc('BP_AK74GP25_Rifle_1P63')).toBe('/weapons/ak74mgp25_1p63.webp');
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
    ['BP_C9A2', '/weapons/c9a2.webp'],
    ['BP_C14', '/weapons/c14.webp'],
    ['BP_C6A1', '/weapons/c6a1.webp'],
    ['BP_BrowningHP', '/weapons/browninghp.webp'],
    ['BP_L7A2', '/weapons/l7a2.webp'],
    ['BP_CarlGustavM2', '/weapons/carlgustavm2.webp'],
    ['BP_CarlGustavM2_FFV441D_No78mk1', '/weapons/carlgustavm2_ffv441d_no78mk1.webp'],
    ['BP_G3A3_zpoint', '/weapons/g3a3_zpoint.webp'],
    ['BP_G3KA4_zpoint', '/weapons/g3ka4_zpoint.webp'],
    ['BP_HK51_zpoint', '/weapons/hk51_zpoint.webp'],
  ])('matches the file of %s', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    // The upstream C7A2 and C7A2_C79A2 files are byte-identical, so one file serves every loadout.
    ['BP_C7A2_C79A2', '/weapons/c7a2.webp'],
    ['BP_C7A2_C79A2_Foregrip', '/weapons/c7a2.webp'],
    ['BP_C7A2_ET552_Foregrip', '/weapons/c7a2.webp'],
    ['BP_C7A2_Ironsights', '/weapons/c7a2.webp'],
    ['BP_C7A2_Ironsights_Foregrip', '/weapons/c7a2.webp'],
    ['BP_C7A2_1mag', '/weapons/c7a2.webp'],
    ['BP_C8A3_C79A2_Foregrip', '/weapons/c8a3_c79a2.webp'],
    ['BP_C8A3_ET552_Foregrip', '/weapons/c8a3.webp'],
    ['BP_C8A3_Ironsights_4mags', '/weapons/c8a3.webp'],
    ['BP_C8A3_Ironsights_Foregrip', '/weapons/c8a3.webp'],
    ['BP_C8A3_ET552_M203', '/weapons/c8a3_m203.webp'],
    ['BP_C9A2_C79A2', '/weapons/c9a2.webp'],
    ['BP_C9A2_Foregrip', '/weapons/c9a2.webp'],
    ['BP_BrowningHP_ADF', '/weapons/browninghp.webp'],
  ])('shares the icon of the same rifle or pistol for the loadout %s', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    ['BP_M4_M68', '/weapons/M4_aimpoint.webp'],
    ['BP_M4_M68_Foregrip', '/weapons/m4_aimpoint_foregrip.webp'],
  ])('gives the M4 with the M68 optic the Aimpoint icon: %s', (weapon, icon) => {
    expect(weaponIconSrc(weapon)).toBe(icon);
  });

  it.each([
    // The C6A1 door gun is a vehicle mount; nothing shows it is drawn like the infantry C6A1.
    'BP_C6A1_DoorGun',
    // Equivalence not confirmed from repository evidence.
    'BP_Kord_Tigr',
    'BP_Mortarround4',
  ])('leaves %s without an icon', (weapon) => {
    expect(weaponIconSrc(weapon)).toBeNull();
  });

  it.each([
    // Aliases removed for lacking a second source (acceptance criterion 5): the shared designation alone is not evidence.
    'BP_AK74_45rnd',
    'BP_Kornet_Proj2',
    'BP_Kornet_Safir_Weapon',
    'BP_TOW_Proj',
    'BP_S5_Proj2',
    'BP_DShK_Technical_Shield',
    'BP_Projectile_30mm_HE',
    'BP_BMP2_2A42_AP',
    'BP_BTR80_RUS_KPVT',
    'BP_Projectile_120mm_HEAT',
    'BP_Projectile_125mm_Frag',
    'BP_M1126_CROWS_M2',
    'BP_Deployable_IED',
    'BP_Deployable_M112_C4Explosive_Timed',
    'BP_Razorwire_Dirty_2',
    'BP_InfantryRazorwire',
  ])('leaves %s without an icon', (weapon) => {
    expect(weaponIconSrc(weapon)).toBeNull();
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
    // The game sets no HUD texture for these weapons, or has one (Malyuk, UAR-10: `Art/Items/*/UI`) whose pixels are not in the repository.
    'BP_QBZ191_Optic_QMK171A',
    'BP_QBZ192_Holo',
    'BP_QBU-191_DMR_Optic_QMK-191',
    'BP_QCW05_Holo_Suppressor',
    'BP_Malyuk_545_M150',
    'BP_SVDM_Optic',
    'BP_UAR-10_Optic',
    // The current game build does not confirm the texture the dump names, or the wiki file is not retrievable.
    'BP_EF88_Specter_Foregrip',
    'BP_C13Frag',
    'BP_HK416_SDO',
    'BP_TW_338_SWS',
    'BP_AK101_PushCO_EXPS',
    'BP_AK101_PushCO_T800_Foregrip',
  ])('leaves %s without an icon', (weapon) => {
    expect(weaponIconSrc(weapon)).toBeNull();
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
    expect(mapImageSrc('Narva Skirmish v1')).toBe('/maps/Narva.webp');
  });

  it('matches the display name of a layer', () => {
    expect(mapImageSrc('Al Basrah Invasion v3')).toBe('/maps/Al_Basrah.webp');
    expect(mapImageSrc("Fool's Road AAS v1")).toBe('/maps/Fools_Road.webp');
    expect(mapImageSrc('Lashkar Valley Insurgency v1')).toBe('/maps/Lashkar_Valley.webp');
  });

  it('follows an alias where the layer name is longer than the image name', () => {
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
