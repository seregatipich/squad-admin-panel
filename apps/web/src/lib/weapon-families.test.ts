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
  ])('puts %s in the %s family', (weapon, family) => {
    expect(weaponFamily(weapon)).toBe(family);
  });

  it.each([
    'BP_Soldier_RU_Medic',
    'BP_Soldiers_Something',
    'BP_Projectile',
    'BP_Projectile_7_62mm',
    'BP_Projectile_155mm_Artillery',
    'BP_Projectile_RifleGrenade_FNFAL_Frag',
    'Grenade',
    'kraz_6322_destroyed',
    'BP_M939Truck_Desert_Burn',
    'TAPV_obliterate',
    'T62_Mil_Ammocook',
    'Z8G_Crash',
    'CTM131_Destroyed',
    'BP_Technical4Seater_Logi',
  ])('gives no glyph to %s, which has none on purpose', (weapon) => {
    expect(weaponFamily(weapon)).toBeNull();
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
