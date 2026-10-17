import { describe, expect, it } from 'vitest';
import {
  BLUEPRINT_PREFIX,
  GENERATED_CLASS_SUFFIX,
  INSTANCE_SUFFIX,
  resolveCatalogAssetId,
} from '../src/vehicle-catalog.js';

/** The `vehicle_catalog` ids of the stand (seed migration), the real input of the resolver. */
const CATALOG = [
  'BMP1',
  'BMP2',
  'BTR80',
  'BTR82A',
  'Coyote',
  'FV107',
  'FV4034',
  'FV510',
  'LAV25',
  'Logi_Truck',
  'M1126_CROWS_M2',
  'M1A2',
  'M2A3',
  'MI8',
  'MRAP_M2',
  'MTLB_VMK',
  'RHIB',
  'T62',
  'T72B3',
  'Technical_DShK',
  'Tigr_RWS',
  'UH60',
  'Ural375',
];

describe('resolveCatalogAssetId', () => {
  // Class names are the engine's own: /Game/Vehicles/<folder>/BP_<class> packages of the stand's
  // SquadGame.log and stored combat_events.weapon values (#171). Boundary cases are marked.
  it.each([
    ['BP_M1A2', 'M1A2'],
    ['BP_M1A2_C_2147480000', 'M1A2'],
    ['BP_LAV25', 'LAV25'],
    ['BP_T62', 'T62'],
    ['BP_UH60', 'UH60'],
    ['BP_MI8_AFU', 'MI8'],
    ['BP_BMP1_INS', 'BMP1'],
    ['BP_BTR80_RUS', 'BTR80'],
    ['BP_BTR82A_RUS', 'BTR82A'],
    ['BP_MTLB_VMK_MIL', 'MTLB_VMK'],
    ['BP_RHIB_US_M2', 'RHIB'],
    ['BP_RHIB_DSHK', 'RHIB'],
    ['BP_RHIB_Logistics', null],
    ['BP_M1126_CROWS_M2', 'M1126_CROWS_M2'],
    ['T72B3', 'T72B3'],
    ['Logi_Truck', 'Logi_Truck'],
    ['BP_Logi_Truck', 'Logi_Truck'],
    ['bp_btr80_rus', 'BTR80'],
    ['BP_BMP1TS_ZTM1_AP', null],
    ['BP_MTLB_INS', null],
    ['BP_M1A1_USMC', null],
    ['BP_BTR4_AFU', null],
    ['BP_Ural_375_Logi_MIL', null],
    ['BP_MBT_T72B3', null],
  ])('%s -> %s', (rawId, expected) => {
    expect(resolveCatalogAssetId(rawId, CATALOG)).toBe(expected);
  });

  it('prefers an exact catalog id, even one that is also a prefix of another', () => {
    expect(resolveCatalogAssetId('MRAP_M2', [...CATALOG, 'MRAP'])).toBe('MRAP_M2');
  });

  it('takes the longest matching catalog id', () => {
    expect(resolveCatalogAssetId('BP_MTLB_VMK_MIL', [...CATALOG, 'MTLB'])).toBe('MTLB_VMK');
  });

  it('returns null for a tie between different catalog ids', () => {
    expect(resolveCatalogAssetId('BP_BMP1_INS', ['bmp1', 'BMP1'])).toBeNull();
  });

  it('does not let a variant of another kind borrow the base vehicle', () => {
    const catalog = [...CATALOG, 'Technical4Seater', 'US_Util_USMC'];

    expect(resolveCatalogAssetId('BP_Technical4Seater_Logi', catalog)).toBeNull();
    expect(resolveCatalogAssetId('BP_US_Util_USMC_Desert_Logi', catalog)).toBeNull();
    expect(resolveCatalogAssetId('BP_Technical4Seater_Generic', catalog)).toBe('Technical4Seater');
  });

  it('keeps the model number of a class name: BP_Ural_375 is not an instance number', () => {
    expect(resolveCatalogAssetId('BP_Ural_375', ['Ural_375'])).toBe('Ural_375');
    expect(resolveCatalogAssetId('BP_Ural_375_INS', ['Ural_375'])).toBe('Ural_375');
    expect(resolveCatalogAssetId('BP_Ural_375', CATALOG)).toBeNull();
  });

  it('returns null for an empty catalog', () => {
    expect(resolveCatalogAssetId('BP_BMP1_INS', [])).toBeNull();
  });

  it('shares its suffix patterns with the icon lookup', () => {
    expect('BP_SVD_C_2147480000'.replace(INSTANCE_SUFFIX, '')).toBe('BP_SVD_C');
    expect('BP_SVD_C'.replace(GENERATED_CLASS_SUFFIX, '')).toBe('BP_SVD');
    expect('BP_AK74'.replace(BLUEPRINT_PREFIX, '')).toBe('AK74');
  });
});
