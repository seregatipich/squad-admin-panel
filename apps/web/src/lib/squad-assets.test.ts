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
    expect(weaponIconSrc('BP_RPG7_Heat_Proj2')).toBe('/weapons/rpg7heat.webp');
    expect(weaponIconSrc('BP_RPG7_Tandem_Heat_Proj2')).toBe('/weapons/rpg7tandem.webp');
  });

  it('never falls back to a similar-looking name', () => {
    // The old matcher picked the shortest icon whose name is a prefix of the id.
    expect(weaponIconSrc('BP_M4')).toBeNull();
    expect(weaponIconSrc('BP_MG3')).toBeNull();
    expect(weaponIconSrc('BP_AK74_SomethingNew')).toBeNull();
    expect(weaponIconSrc('BP_RPG7V2_C')).toBeNull();
    expect(weaponIconSrc('BP_AK74MGP25_Rifle_1P29')).toBeNull();
  });

  it('keeps variants apart where each has its own icon', () => {
    expect(weaponIconSrc('BP_AK74MGP25_Rifle_1P63')).toBe('/weapons/ak74mgp25_1p63.webp');
    expect(weaponIconSrc('BP_AK74MGP25_Rifle_1P78')).toBe('/weapons/ak74mgp25_1p78.webp');
    expect(weaponIconSrc('BP_AKS74U_45Rnd')).toBe('/weapons/aks74u_45rnd.webp');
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
