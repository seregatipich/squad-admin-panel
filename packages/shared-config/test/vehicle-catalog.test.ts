import { describe, expect, it } from 'vitest';
import { VEHICLE_BLUEPRINT_CATALOG_IDS } from '../src/vehicle-blueprints.js';
import {
  BLUEPRINT_PREFIX,
  canonicalVehicleAssetId,
  GENERATED_CLASS_SUFFIX,
  INSTANCE_SUFFIX,
  isVehiclePawnClass,
  resolveCatalogAssetId,
  UNPAIRED_TURRET_CLASSES,
} from '../src/vehicle-catalog.js';

/** The `vehicle_catalog` ids of the stand (seed migration 0032), the real input of the resolver. */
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

// Class names are the blueprints of Squad build 26005399 (vehicles.tsv of the owner's client export,
// scripts/client-assets/vehicle_blueprints.py); the display name of the game is the comment.
const CATALOG_VEHICLES: [string, string][] = [
  ['BP_BMP1_INS', 'BMP1'], // BMP-1 IFV
  ['BP_BMP2_Desert', 'BMP2'], // BMP-2 IFV
  ['BP_BTR80_RUS', 'BTR80'], // BTR-80 APC
  ['BP_BTR80_RUS_Desert', 'BTR80'],
  ['BP_BTR82A_RUS', 'BTR82A'], // BTR-82A IFV
  ['BP_MTLB_VMK_MIL', 'MTLB_VMK'], // MT-LB VMK APC
  ['BP_T72B3_Desert', 'T72B3'],
  ['BP_T62_GFI', 'T62'],
  ['BP_M1A2', 'M1A2'],
  ['BP_M1A2_Woodland', 'M1A2'],
  ['BP_LAV25_Woodland', 'LAV25'],
  ['BP_FV510_Woodland', 'FV510'],
  ['BP_FV107', 'FV107'],
  ['BP_FV4034_Woodland', 'FV4034'],
  ['BP_Tigr_RWS_Desert', 'Tigr_RWS'],
  ['BP_MI8_AFU', 'MI8'],
  ['BP_UH60', 'UH60'],
  ['BP_UH60_AUS', 'UH60'],
  ['BP_RHIB_US_M2', 'RHIB'],
  ['BP_RHIB_Transport', 'RHIB'],
  ['BP_RHIB_Logistics', 'RHIB'], // a boat is a boat: the class stays Boat
  // the catalog id is not a prefix of the class name, the game's display name settles it
  ['BP_BFV', 'M2A3'], // M2A3 IFV
  ['BP_BFV_Woodland', 'M2A3'],
  ['BP_LAV2_Coyote_CRF', 'Coyote'], // Coyote Reconnaissance Vehicle
  ['BP_M1126', 'M1126_CROWS_M2'], // M1126 M2HB APC
  ['BP_M1126_Woodland', 'M1126_CROWS_M2'],
  ['BP_MATV', 'MRAP_M2'], // M-ATV M2HB
  ['BP_MATV_USMC_CROWS_Woodland', 'MRAP_M2'], // M-ATV M2HB CROWS
  ['BP_Ural_375_Logi_MIL', 'Ural375'], // Ural 375 Logistics Truck
  ['BP_Armored_Ural_375_Logi_MIL', 'Ural375'],
  ['BP_Kraz_6322_Logi', 'Logi_Truck'], // KrAZ-6322 Logistics Truck
  ['BP_US_Util_USMC_Desert_Logi', 'Logi_Truck'], // M939 Logistics Truck
  ['BP_CTM131_Logistic_Naval', 'Logi_Truck'], // a TruckTransport by type, a logistics truck by name
  ['BP_Technical_Dshk_INS_Armoured', 'Technical_DShK'], // Armored Technical DShK
  ['BP_Technical2Seater_Generic', 'Technical_DShK'], // Technical DShK
  ['BP_Technical2Seater_Camo_DSHK', 'Technical_DShK'], // Technical DSHK
];

// The pawn a gunner sits in: the turret blueprint of a hull of the table, paired by the one rule of
// vehicle_blueprints.py (the `turret` token removed; the result is a hull of the table).
const TURRET_PAWNS: [string, string][] = [
  ['BP_M1A2_Turret', 'M1A2'],
  ['BP_M1A2_Turret_Woodland', 'M1A2'], // shown in docs/components/workers/log-ingest/flows.md
  ['BP_M1A2_Turret_Woodland_C_2147403105', 'M1A2'], // as the log prints it
  ['bp_m1a2_turret_woodland', 'M1A2'],
  ['BP_BFV_Turret_Woodland', 'M2A3'], // the hull is "M2A3 IFV"
  ['BP_LAV2_Coyote_Turret', 'Coyote'],
  ['BP_T72B3_Turret_Desert', 'T72B3'],
  ['BP_BMP2_GFI_Turret', 'BMP2'], // the token is not in the same place in every name
  ['BP_BTR80_RUS_turret_Desert', 'BTR80'], // the token is lower case in the client
  ['BP_RHIB_Turret_PKM', 'RHIB'],
];

// Blueprints of the same build that are another vehicle than the catalog row their name starts with.
const OTHER_VEHICLES = [
  'BP_BMP1_INS_ZU23', // BMP-1 ZU-23 Anti Air APC, not the IFV
  'BP_BMP1_MIL_ZU23',
  'BP_BMP1TS_AFU', // BMP-1TS IFV: BMP1TS is not BMP1
  'BP_BMP1AM',
  'BP_BMP2M',
  'BP_MTLB_INS', // MT-LB PKT, not the VMK
  'BP_MTLB_ZU23_INS',
  'BP_M1126_M240', // M1126 M240 APC: another weapon
  'BP_MATV_M240', // M-ATV M240
  'BP_MATV_TOW',
  'BP_Ural_375', // Ural 375 Transport Truck: the catalog row is the logistics truck
  'BP_Ural_375_ZU23',
  'BP_Technical4Seater_Logi', // Technical Logistics
  'BP_Technical2Seater_White_M2',
  'BP_M1A1_USMC',
  'BP_AAVP7A1',
  'BP_BTR4_AFU',
  'BP_Generic_Helicopter',
  'BP_MATV_CROWS_M240', // "M-ATV M2HB CROWS" by inheritance, the weapon is the M240
  'BP_MATV_CROWS_M240_Woodland',
];

// Turret and seat pawns that must stay unresolved: no hull of the table is left when the token goes,
// or the name has another shape. A wrong vehicle would be worse than none.
const UNPAIRED_PAWNS = [
  'BP_M1A2_Loaders_Turret', // loader's gun: the token is there, the result is no hull
  'BP_M1A2_Loaders_Turret_Woodland',
  'BP_M1A2_Driver', // a seat blueprint the table has no rule for
  'BP_CROWS_Turret', // remote weapon station of the M-ATV: BP_CROWS is no hull
  'BP_CROWS_Turret_M240',
  'BP_LAV25_Pintle_Turret_Woodland', // BP_LAV25_Pintle_Woodland is no hull
  'BP_BTR82A_turret', // the hull is BP_BTR82A_RUS
  'BP_FV510_CTAS40_Turret', // another weapon fit
  'BP_BMP1_Turret_Technical', // a technical, not the BMP-1
  'BP_Technical_Turret', // a hull the catalog has no row for
  'BP_BMP3M_BowTurret_Left', // BowTurret is another token
  'BP_ACV15_OpenTurret_M2_Turret',
  'BP_M1A2_Turret_Turret', // two tokens: not a shape the rule reads
  'BP_Turret', // nothing left
  'BP_M1A2Turret',
  'BP_BMP1_INS_ZU23_Turret', // BP_BMP1_INS_ZU23 is not a hull of the table
];

describe('resolveCatalogAssetId', () => {
  it.each(CATALOG_VEHICLES)('%s -> %s', (rawId, expected) => {
    expect(resolveCatalogAssetId(rawId, CATALOG)).toBe(expected);
  });

  it.each(OTHER_VEHICLES)('%s is not a catalog vehicle', (rawId) => {
    expect(resolveCatalogAssetId(rawId, CATALOG)).toBeNull();
  });

  it.each(TURRET_PAWNS)('turret pawn %s -> %s', (rawId, expected) => {
    expect(resolveCatalogAssetId(rawId, CATALOG)).toBe(expected);
  });

  it.each(UNPAIRED_PAWNS)('%s stays unresolved', (rawId) => {
    expect(resolveCatalogAssetId(rawId, CATALOG)).toBeNull();
  });

  it.each([
    ['BP_M1A2_C_2147480000', 'M1A2'],
    ['BP_BTR80_RUS_C', 'BTR80'],
    ['bp_btr80_rus', 'BTR80'],
  ])('reads a log spelling of the class: %s -> %s', (rawId, expected) => {
    expect(resolveCatalogAssetId(rawId, CATALOG)).toBe(expected);
  });

  it('lets a catalog id win, including one an operator added for a raw class name', () => {
    expect(resolveCatalogAssetId('T72B3', CATALOG)).toBe('T72B3');
    expect(resolveCatalogAssetId('Logi_Truck', CATALOG)).toBe('Logi_Truck');
    expect(resolveCatalogAssetId('BP_BMP1_INS', [...CATALOG, 'BP_BMP1_INS'])).toBe('BP_BMP1_INS');
  });

  it('resolves a vehicle of the extended table once the catalog has its row (#289)', () => {
    expect(resolveCatalogAssetId('BP_Tigr_MIL', [...CATALOG, 'Tigr'])).toBe('Tigr');
    expect(resolveCatalogAssetId('BP_Tigr_MIL_C_2147480000', [...CATALOG, 'Tigr'])).toBe('Tigr');
    expect(resolveCatalogAssetId('BP_Tigr_MIL', CATALOG)).toBeNull();
  });

  it('does not guess a vehicle from a class name that is not in the table', () => {
    expect(resolveCatalogAssetId('BP_MBT_T72B3', CATALOG)).toBeNull();
    expect(resolveCatalogAssetId('BP_BMP1_NewSkin', CATALOG)).toBeNull();
    expect(resolveCatalogAssetId('BP_Logi_Truck', CATALOG)).toBeNull();
  });

  it('returns null when the catalog no longer has the row the table points to', () => {
    expect(
      resolveCatalogAssetId(
        'BP_BMP1_INS',
        CATALOG.filter((id) => id !== 'BMP1'),
      ),
    ).toBeNull();
    expect(resolveCatalogAssetId('BP_BMP1_INS', [])).toBeNull();
  });

  it('is not fooled by names of Object.prototype', () => {
    expect(resolveCatalogAssetId('constructor', CATALOG)).toBeNull();
    expect(resolveCatalogAssetId('__proto__', CATALOG)).toBeNull();
  });
});

describe('canonicalVehicleAssetId', () => {
  it('stores a table class under its catalog id', () => {
    expect(canonicalVehicleAssetId('BP_BTR80_RUS')).toBe('BTR80');
    expect(canonicalVehicleAssetId('BP_BFV_Woodland')).toBe('M2A3');
  });

  it('stores a turret pawn under the catalog id of its hull', () => {
    expect(canonicalVehicleAssetId('BP_M1A2_Turret_Woodland')).toBe('M1A2');
    expect(canonicalVehicleAssetId('BP_M1A2_Turret_Woodland')).toBe(
      canonicalVehicleAssetId('BP_M1A2_Woodland'),
    );
  });

  it('keeps every other id as it is', () => {
    expect(canonicalVehicleAssetId('BP_M1A2_Loaders_Turret')).toBe('BP_M1A2_Loaders_Turret');
    expect(canonicalVehicleAssetId('BP_NoSuchVehicle')).toBe('BP_NoSuchVehicle');
    expect(canonicalVehicleAssetId('BP_Tigr_Kord_Turret')).toBe('BP_Tigr_Kord_Turret');
    expect(canonicalVehicleAssetId('BTR80')).toBe('BTR80');
    expect(canonicalVehicleAssetId('bp_btr80_rus')).toBe('bp_btr80_rus');
    expect(canonicalVehicleAssetId('constructor')).toBe('constructor');
    expect(canonicalVehicleAssetId('__proto__')).toBe('__proto__');
  });
});

describe('VEHICLE_BLUEPRINT_CATALOG_IDS', () => {
  const entries = Object.entries(VEHICLE_BLUEPRINT_CATALOG_IDS);

  it('reaches every id seeded by migration 0032 and the 180 that migration 0170 adds', () => {
    const ids = new Set(entries.map(([, id]) => id));
    expect(CATALOG.filter((id) => !ids.has(id))).toEqual([]);
    expect(ids.size).toBe(CATALOG.length + 180);
  });

  it('holds classes in the stored form: BP_ prefix, no _C, no instance number', () => {
    for (const [blueprintClass] of entries) {
      expect(blueprintClass).toMatch(BLUEPRINT_PREFIX);
      expect(blueprintClass).toBe(
        blueprintClass.replace(INSTANCE_SUFFIX, '').replace(GENERATED_CLASS_SUFFIX, ''),
      );
    }
  });

  it('gives every turret entry the id of the hull that remains when its turret token goes', () => {
    const turrets = entries.filter(([blueprintClass]) =>
      blueprintClass.split('_').some((token) => token.toLowerCase() === 'turret'),
    );
    expect(turrets.length).toBeGreaterThan(0);
    for (const [turretClass, catalogId] of turrets) {
      const hullClass = turretClass
        .split('_')
        .filter((token) => token.toLowerCase() !== 'turret')
        .join('_');
      expect(VEHICLE_BLUEPRINT_CATALOG_IDS[hullClass], turretClass).toBe(catalogId);
    }
  });

  it('has no two classes that differ only in case', () => {
    expect(new Set(entries.map(([blueprintClass]) => blueprintClass.toLowerCase())).size).toBe(
      entries.length,
    );
  });
});

describe('isVehiclePawnClass', () => {
  it.each([
    'BP_BTR80_RUS',
    'BP_BTR80_RUS_C_2147481000',
    'bp_btr80_rus',
    'BP_M1A2_Turret_Woodland',
    'BP_Tigr_Kord_Turret',
    'BP_Tigr_Kord_Turret_C_2147403106',
    'BP_Tigr_MIL',
    'BP_ACV-15',
  ])('%s is a vehicle of the client export', (pawn) => {
    expect(isVehiclePawnClass(pawn)).toBe(true);
  });

  it.each([
    'SQDeployableChildActor_GEN_VARIABLE_BP_PP87Mortar_Baseplate_C_CAT',
    'SQDeployableChildActor_GEN_VARIABLE_BP_PP87Mortar_Baseplate_C_CAT_C_2147481000',
    'BP_EmplacedDshk_Tripod',
    'BP_PP87Mortar_Baseplate',
    'BP_ZU23Vehicle_Base',
    'BP_Soldier_RU_Rifleman_C_2147481003',
    'BTR80',
    'constructor',
    '',
  ])('%s is not', (pawn) => {
    expect(isVehiclePawnClass(pawn)).toBe(false);
  });

  it('knows every unpaired turret pawn and none of them resolves to a catalog id', () => {
    expect(UNPAIRED_TURRET_CLASSES).toHaveLength(244);
    for (const turretClass of UNPAIRED_TURRET_CLASSES) {
      expect(isVehiclePawnClass(turretClass), turretClass).toBe(true);
      expect(VEHICLE_BLUEPRINT_CATALOG_IDS[turretClass], turretClass).toBeUndefined();
    }
  });
});

describe('suffix patterns', () => {
  it('are shared with the icon lookup', () => {
    expect('BP_SVD_C_2147480000'.replace(INSTANCE_SUFFIX, '')).toBe('BP_SVD_C');
    expect('BP_SVD_C'.replace(GENERATED_CLASS_SUFFIX, '')).toBe('BP_SVD');
    expect('BP_AK74'.replace(BLUEPRINT_PREFIX, '')).toBe('AK74');
  });

  it('keep the model number of a class name: BP_Ural_375 is not an instance number', () => {
    expect('BP_Ural_375'.replace(INSTANCE_SUFFIX, '')).toBe('BP_Ural_375');
  });
});
