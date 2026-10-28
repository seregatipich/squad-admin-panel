import { describe, expect, it } from 'vitest';
import { weaponFamily } from './weapon-families';

describe('weaponFamily', () => {
  it.each([
    ['BP_QBZ191_Optic_QMK171A', 'rifle'],
    ['BP_M16_Wormpool_M150', 'rifle'],
    ['BP_EF88_ET552_Foregrip_C_2147480000', 'rifle'],
    ['BP_C7A2_C79A2_M203A1', 'rifle'],
    ['BP_M16A2M203_Rifle', 'rifle'],
    ['BP_Malyuk_762_M150_Foregrip', 'rifle'],
    ['BP_MP5A3_T800_9Mag', 'smg'],
    ['BP_QCW05_Holo_Suppressor', 'smg'],
    ['BP_RPD', 'machine-gun'],
    ['BP_QJB201_Optic', 'machine-gun'],
    ['BP_M240_MGO', 'machine-gun'],
    ['BP_SVDM_Optic', 'sniper'],
    ['BP_QBU-191_DMR_Optic_QMK-191', 'sniper'],
    ['BP_Mosin_M1891_Sniper', 'sniper'],
    ['BP_RPG28_Tandem_Proj', 'launcher'],
    ['BP_35MM_Proj_QLZ87_HEDP', 'launcher'],
    ['BP_NLAW_Proj', 'launcher'],
    ['BP_ZBL08_HJ73C_Desert', 'launcher'],
    ['BP_Type86p_Frag', 'grenade'],
    ['BP_C13Frag', 'grenade'],
    ['BP_Mortarround4', 'artillery'],
    ['BP_BM21_Rocket_Proj2', 'artillery'],
    ['BP_M256A1_coax', 'vehicle-gun'],
    ['Coyote_M252_AP_Woodland', 'vehicle-gun'],
    ['BP_ZBL08_ZPT-99_APFSDS', 'vehicle-gun'],
    ['BP_ZBL08_ZPT-99_HEFrag', 'vehicle-gun'],
    ['BP_M1126_CROWS_M240', 'vehicle-gun'],
    ['BP_M240H_WPMC_DoorGun', 'vehicle-gun'],
    ['BP_SancakRWS_MG3', 'vehicle-gun'],
    ['BP_EmplacedM2_Weapon_ACOG', 'vehicle-gun'],
    ['BP_C16_C6', 'vehicle-gun'],
    ['BP_C6_LUVW_Desert', 'vehicle-gun'],
    ['BP_C6_Commander_Turret_Weapon', 'vehicle-gun'],
    ['BP_PMV_Mag58_Weapon', 'vehicle-gun'],
    ['BP_MRH90_Mag58', 'vehicle-gun'],
  ])('puts %s in the %s family', (weapon, family) => {
    expect(weaponFamily(weapon)).toBe(family);
  });

  it.each([
    ['BP_Soldier_RU_Medic', 'bleedout'],
    ['BP_Soldiers_WPMC_LAT_01', 'bleedout'],
    ['BP_Projectile', 'bullet'],
    ['BP_Projectile_7_62mm', 'bullet'],
    ['BP_Projectile_9mm', 'bullet'],
    ['BP_Projectile_Green_762mm', 'bullet'],
    ['BP_Projectile_RifleGrenade_FNFAL_Frag', 'launcher'],
    ['BP_Projectile_Melee', 'melee'],
    ['BP_Projectile_338', 'sniper'],
    ['BP_Projectile_155mm_Artillery', 'artillery'],
    ['BP_Projectile_500lb_Bomb', 'artillery'],
    ['BP_Projectile_30mm_CAS', 'vehicle-gun'],
    ['Grenade', 'grenade'],
    ['kraz_6322_destroyed', 'wreck'],
    ['BP_M939Truck_Desert_Burn', 'wreck'],
    ['TAPV_obliterate', 'wreck'],
    ['T62_Mil_Ammocook', 'wreck'],
    ['Z8G_Crash', 'wreck'],
    ['2a6_Knockedout', 'wreck'],
    ['btr_82_Destroy', 'wreck'],
    ['BP_HescoWall_AFU_Woodland', 'obstacle'],
    ['BP_ObservationTower_RGF_Desert', 'obstacle'],
    ['BP_Razorwire_Dirty_2', 'obstacle'],
    ['BP_TireFire', 'fire'],
    ['BP_SOCP_Knife_Mystery', 'melee'],
  ])('gives the cause %s the %s glyph', (weapon, family) => {
    expect(weaponFamily(weapon)).toBe(family);
  });

  it('gives no glyph to a logistics truck that is the cause', () => {
    expect(weaponFamily('BP_Technical4Seater_Logi')).toBeNull();
  });

  // The blueprint dump files these under Items/MachineGuns (game-assets.md, "Generic family glyphs").
  it.each([
    'BP_C9A2',
    'BP_C9A2_C79A2',
    'BP_C9A2_Foregrip',
    'BP_C9A2_Holo',
    'BP_C6',
    'BP_C6A1',
    'BP_C6_Tripod',
    'BP_Mag58',
  ])('puts the infantry machine gun %s in the machine-gun family', (weapon) => {
    expect(weaponFamily(weapon)).toBe('machine-gun');
  });

  it.each([
    'BP_C8A3_M203_ET_UGL_HE',
    'BP_M4M203_UGL_Smoke',
    'BP_AK74GP25_UGL_Smoke_Red',
    'BP_FNFAL_GL_HEAT',
    'BP_M3MAAWS_Heat',
    'BP_M3MDFSW_Heat',
    'BP_M320_HE',
    'BP_MGL_HE',
  ])('puts the grenade or rocket launcher %s in the launcher family', (weapon) => {
    expect(weaponFamily(weapon)).toBe('launcher');
  });

  it.each([
    // The dump files both under Items/MachineGuns but draws them from the Rifles HUD
    // folder (an M27 / G3 with another magazine): the dump itself is split.
    'BP_HK416_SDO',
    'BP_G3A3_Drum',
    'BP_G3A3_Drum_Optic',
  ])('gives no glyph to %s, whose kind the dump does not settle', (weapon) => {
    expect(weaponFamily(weapon)).toBeNull();
  });

  it('keeps the rifles of the same families', () => {
    expect(weaponFamily('BP_C7A2_C79A2')).toBe('rifle');
    expect(weaponFamily('BP_C8A3_Ironsights_4mags')).toBe('rifle');
    expect(weaponFamily('BP_HK416_Optic')).toBe('rifle');
    expect(weaponFamily('BP_G3A3')).toBe('rifle');
    expect(weaponFamily('BP_M4M203_Rifle')).toBe('rifle');
  });

  it('gives no glyph to a class that fits no family instead of guessing one', () => {
    expect(weaponFamily('BP_TW_338_SWS')).toBeNull();
    expect(weaponFamily('BP_UAR-10_Optic')).toBeNull();
    expect(weaponFamily('BP_QSZ-92')).toBeNull();
    expect(weaponFamily('BP_BTR80_RUS')).toBeNull();
  });

  it('gives no glyph to an empty value', () => {
    expect(weaponFamily(null)).toBeNull();
    expect(weaponFamily(undefined)).toBeNull();
    expect(weaponFamily('')).toBeNull();
  });
});
