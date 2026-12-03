import { describe, expect, it } from 'vitest';
import { kitDisplay } from './helpers';

describe('kitDisplay', () => {
  it('returns null for a row without a kit', () => {
    expect(kitDisplay(null)).toBeNull();
  });

  it('shows a role id as one kit with its icon', () => {
    expect(kitDisplay('RU_Medic_01')).toEqual({
      label: 'Medic',
      iconSrc: '/kits/medic.png',
      title: 'RU_Medic_01',
    });
  });

  it('shows every role of a shared pawn, without an icon when the roles draw different ones', () => {
    expect(kitDisplay('BP_Soldier_ADF_MachineGunner')).toEqual({
      label: 'MachineGunner / Raider',
      iconSrc: null,
      title:
        'ADF_MachineGunner_01, ADF_MachineGunner_02, ADF_MachineGunner_03, ADF_MachineGunner_04, ADF_Raider_01',
    });
  });

  it('keeps the icon of a shared pawn whose roles all draw it', () => {
    const display = kitDisplay('BP_Soldier_RU_Medic');
    expect(display?.iconSrc).toBe('/kits/medic.png');
    expect(display?.label).toBe('Medic');
  });

  it('shows an unknown pawn class as it is', () => {
    expect(kitDisplay('BP_Soldier_Unknown')).toMatchObject({
      iconSrc: null,
      title: 'BP_Soldier_Unknown',
    });
  });
});
