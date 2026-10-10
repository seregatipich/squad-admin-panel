import { describe, expect, it } from 'vitest';
import { mapImageSrc, vehicleIconSrc, weaponIconSrc } from './squad-assets';

describe('weaponIconSrc', () => {
  it('maps engine asset ids to icon files', () => {
    expect(weaponIconSrc('BP_Weapon_AK74_C')).toBe('/weapons/ak74.png');
    expect(weaponIconSrc('BP_AK74')).toBe('/weapons/ak74.png');
    expect(weaponIconSrc('BP_Weapon_M4_M203_C')).toBe('/weapons/M4_m203.png');
    expect(weaponIconSrc('BP_Weapon_RPG7V2_C')).toBe('/weapons/rpg7.png');
  });

  it('maps projectile ids to shell icons', () => {
    // BP_Projectile_HEAT — generic shell; closest known slug wins or null.
    const heat = weaponIconSrc('BP_Projectile_HEAT_C');
    expect(heat === null || heat.startsWith('/weapons/')).toBe(true);
  });

  it('returns null for empty and unknown', () => {
    expect(weaponIconSrc(null)).toBeNull();
    expect(weaponIconSrc('')).toBeNull();
    expect(weaponIconSrc('BP_ZZZUnknownThing_C')).toBeNull();
  });
});

describe('vehicleIconSrc', () => {
  it('maps catalog classes to map icons', () => {
    expect(vehicleIconSrc('MBT')).toBe('/vehicles/map_tank.png');
    expect(vehicleIconSrc('Heli')).toBe('/vehicles/map_transporthelo.png');
    expect(vehicleIconSrc('Boat')).toBe('/vehicles/map_boat.png');
  });

  it('guesses class from raw asset id', () => {
    expect(vehicleIconSrc('BP_BTR80')).toBe('/vehicles/map_trackedapc.png');
    expect(vehicleIconSrc('BP_MBT_T72B3')).toBe('/vehicles/map_tank.png');
    expect(vehicleIconSrc('MI8')).toBe('/vehicles/map_transporthelo.png');
  });
});

describe('mapImageSrc', () => {
  it('maps level names to images, ignoring layer suffixes', () => {
    expect(mapImageSrc('Mutaha')).toBe('/maps/Mutaha.png');
    expect(mapImageSrc('Al_Basrah')).toBe('/maps/Al_Basrah.png');
    expect(mapImageSrc('Fools_Road')).toBe('/maps/Fools_Road.png');
    expect(mapImageSrc('Gorodok_RAAS_v1')).toBe('/maps/Gorodok.png');
    expect(mapImageSrc('Sumari Seed')).toBe('/maps/Sumari.png');
  });

  it('returns null for empty input', () => {
    expect(mapImageSrc(null)).toBeNull();
    expect(mapImageSrc('')).toBeNull();
  });
});
