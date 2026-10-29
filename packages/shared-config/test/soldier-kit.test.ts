import { describe, expect, it } from 'vitest';
import { resolveKit, rolesOfSoldierPawn, SOLDIER_PAWN_ROLE_IDS } from '../src/soldier-kit.js';

describe('rolesOfSoldierPawn', () => {
  it('lists the roles of a pawn and none for an unknown pawn', () => {
    expect(rolesOfSoldierPawn('BP_Soldier_ADF_MachineGunner')).toEqual([
      'ADF_MachineGunner_01',
      'ADF_MachineGunner_02',
      'ADF_MachineGunner_03',
      'ADF_MachineGunner_04',
      'ADF_Raider_01',
    ]);
    expect(rolesOfSoldierPawn('BP_Soldier_Mystery')).toEqual([]);
  });

  it('treats the names of Object.prototype members as unknown pawns', () => {
    expect(rolesOfSoldierPawn('constructor')).toEqual([]);
    expect(rolesOfSoldierPawn('toString')).toEqual([]);
  });
});

describe('resolveKit', () => {
  const shared = 'BP_Soldier_ADF_MachineGunner';
  const [first, second] = SOLDIER_PAWN_ROLE_IDS[shared] as readonly string[];
  const single = Object.entries(SOLDIER_PAWN_ROLE_IDS).find(([, roles]) => roles.length === 1);
  const [singlePawn, singleRoles] = single as [string, readonly string[]];

  it('takes the roster role when it is one of the pawn roles, whatever its case', () => {
    expect(resolveKit(shared, second as string)).toBe(second);
    expect(resolveKit(shared, (first as string).toUpperCase())).toBe(first);
  });

  it('takes the only role of a pawn when the roster is silent or names another role', () => {
    expect(resolveKit(singlePawn, null)).toBe(singleRoles[0]);
    expect(resolveKit(singlePawn, 'RU_Medic_01')).toBe(singleRoles[0]);
  });

  it('keeps a pawn shared by several roles when the roster does not settle it', () => {
    expect(resolveKit(shared, null)).toBe(shared);
    expect(resolveKit(shared, 'RU_Medic_01')).toBe(shared);
  });

  it('falls back to the roster role without a known pawn, and to an unknown pawn without a role', () => {
    expect(resolveKit(null, 'RU_Medic_01')).toBe('RU_Medic_01');
    expect(resolveKit('BP_Soldier_Mystery', 'RU_Medic_01')).toBe('RU_Medic_01');
    expect(resolveKit('BP_Soldier_Mystery', null)).toBe('BP_Soldier_Mystery');
    expect(resolveKit(null, null)).toBeNull();
  });
});
