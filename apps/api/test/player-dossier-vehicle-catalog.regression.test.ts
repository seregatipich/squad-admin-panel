import { playerVehicleKills, playerVehicleStats } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';
import { invalidatePermissionCache } from '../src/lib/rbac.js';
import { createSession } from '../src/lib/sessions.js';
import { seedPlayer } from './helpers/seed.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  makeFakeBridge,
} from './integration/harness.js';

/**
 * Regression for #171: the parser stores the engine class name (`BP_BMP1_INS`), the catalog holds
 * `BMP1`; a plain equality join lost the Russian name, the class and the icon of every real vehicle.
 * The class names are blueprints of Squad build 26005399. Rows stored before the blueprint table
 * (one row per class) and rows stored under the catalog id since then are one vehicle in the dossier.
 */

const OWNER_STEAM_ID = 76561198295000000n + BigInt(Date.now() % 1_000_000_000);

interface VehicleRow {
  vehicle_asset_id: string;
  catalog_asset_id: string | null;
  name_ru: string | null;
  vehicle_class: string | null;
  unlocalized: boolean;
  kills: number;
}

interface VehicleKillRow {
  victim_vehicle_asset_id: string;
  catalog_asset_id: string | null;
  name_ru: string | null;
  vehicle_class: string | null;
  unlocalized: boolean;
  destroyed_count: number;
}

describeIfDb('dossier vehicles resolve real engine class names to the catalog (#171)', () => {
  let h: IntegrationHarness;
  let cookie: string;
  let playerId: string;

  beforeAll(async () => {
    h = await buildIntegrationApp({
      seedOwner: { steamId64: OWNER_STEAM_ID },
      bridge: makeFakeBridge(),
      reusePublicSchema: true,
    });
    invalidatePermissionCache(h.seed.ownerPlayerId!);
    const { token } = await createSession(h.db, h.redis, {
      playerId: h.seed.ownerPlayerId!,
      ip: null,
      userAgent: 'dossier-vehicle-catalog-test',
      ttlMs: 21_600_000,
    });
    cookie = `__Host-sid=${token}`;

    playerId = await seedPlayer(h.db, { name: 'Vehicle Catalog Player' });
    await h.db.insert(playerVehicleStats).values([
      { playerId, vehicleAssetId: 'BP_BMP1_INS', kills: 6, damage: null },
      { playerId, vehicleAssetId: 'BP_BMP1_MIL', kills: 2, damage: '10' },
      { playerId, vehicleAssetId: 'BMP1', kills: 1, damage: '5' },
      { playerId, vehicleAssetId: 'BP_MTLB_VMK_MIL', kills: 4, damage: null },
      { playerId, vehicleAssetId: 'BP_BFV_Woodland', kills: 3, damage: null },
      { playerId, vehicleAssetId: 'BP_Ural_375_Logi_MIL', kills: 3, damage: null },
      { playerId, vehicleAssetId: 'BP_BMP1_Unlisted_Role', kills: 3, damage: null },
      { playerId, vehicleAssetId: 'BMP2', kills: 2, damage: null },
      { playerId, vehicleAssetId: 'BP_M1A2_Turret_Woodland', kills: 2, damage: null },
      { playerId, vehicleAssetId: 'BP_M1A2_Loaders_Turret', kills: 1, damage: null },
    ]);
    await h.db.insert(playerVehicleKills).values([
      { playerId, victimVehicleAssetId: 'BP_BTR80_RUS', weapon: 'BP_RPG7', destroyedCount: 5 },
      { playerId, victimVehicleAssetId: 'BP_BTR80_INS', weapon: 'BP_RPG7', destroyedCount: 2 },
      { playerId, victimVehicleAssetId: 'BTR80', weapon: 'BP_AT4', destroyedCount: 1 },
      {
        playerId,
        victimVehicleAssetId: 'BP_Unlisted_Hull_Test',
        weapon: 'BP_AT4',
        destroyedCount: 1,
      },
    ]);
  });

  afterAll(async () => {
    await h.db.delete(playerVehicleStats).where(eq(playerVehicleStats.playerId, playerId));
    await h.db.delete(playerVehicleKills).where(eq(playerVehicleKills.playerId, playerId));
    await h.cleanup();
  });

  async function dossier() {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${playerId}/dossier`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { vehicles: VehicleRow[]; vehicle_kills: VehicleKillRow[] };
  }

  it('gives a class name with a faction suffix its catalog name, class and catalog id', async () => {
    const { vehicles } = await dossier();

    expect(vehicles.find((v) => v.vehicle_asset_id === 'BMP1')).toMatchObject({
      catalog_asset_id: 'BMP1',
      unlocalized: false,
      vehicle_class: 'IFV',
      name_ru: expect.any(String),
    });
    expect(vehicles.find((v) => v.vehicle_asset_id === 'MTLB_VMK')).toMatchObject({
      catalog_asset_id: 'MTLB_VMK',
      unlocalized: false,
    });
  });

  it('resolves a vehicle whose class name does not start with its catalog id', async () => {
    const { vehicles } = await dossier();

    expect(vehicles.find((v) => v.vehicle_asset_id === 'M2A3')).toMatchObject({
      catalog_asset_id: 'M2A3',
      vehicle_class: 'IFV',
      unlocalized: false,
    });
    expect(vehicles.find((v) => v.vehicle_asset_id === 'Ural375')).toMatchObject({
      catalog_asset_id: 'Ural375',
      vehicle_class: 'Logi',
      unlocalized: false,
    });
  });

  it('credits a gunner of a turret pawn to the hull, and leaves a turret outside the table alone', async () => {
    const { vehicles } = await dossier();

    expect(vehicles.filter((v) => v.catalog_asset_id === 'M1A2')).toEqual([
      expect.objectContaining({ vehicle_asset_id: 'M1A2', kills: 2, vehicle_class: 'MBT' }),
    ]);
    expect(vehicles.find((v) => v.vehicle_asset_id === 'BP_M1A2_Loaders_Turret')).toMatchObject({
      catalog_asset_id: null,
      unlocalized: true,
      kills: 1,
    });
  });

  it('shows the skins, factions and legacy rows of one vehicle as one row', async () => {
    const { vehicles, vehicle_kills: kills } = await dossier();

    expect(vehicles.filter((v) => v.catalog_asset_id === 'BMP1')).toEqual([
      expect.objectContaining({ vehicle_asset_id: 'BMP1', kills: 9, damage: 15 }),
    ]);
    expect(kills.filter((v) => v.catalog_asset_id === 'BTR80')).toEqual([
      expect.objectContaining({
        victim_vehicle_asset_id: 'BTR80',
        weapon: 'BP_RPG7',
        destroyed_count: 7,
      }),
      expect.objectContaining({
        victim_vehicle_asset_id: 'BTR80',
        weapon: 'BP_AT4',
        destroyed_count: 1,
      }),
    ]);
  });

  it('lists the rows by kills, highest first, after merging', async () => {
    const { vehicles, vehicle_kills: kills } = await dossier();

    expect(vehicles.map((v) => v.kills)).toEqual(
      [...vehicles.map((v) => v.kills)].sort((a, b) => b - a),
    );
    expect(kills.map((v) => v.destroyed_count)).toEqual(
      [...kills.map((v) => v.destroyed_count)].sort((a, b) => b - a),
    );
    expect(vehicles[0]).toMatchObject({ vehicle_asset_id: 'BMP1' });
  });

  it('keeps the exact catalog id working as before', async () => {
    const { vehicles } = await dossier();

    expect(vehicles.find((v) => v.vehicle_asset_id === 'BMP2')).toMatchObject({
      catalog_asset_id: 'BMP2',
      unlocalized: false,
    });
  });

  it('leaves a vehicle the catalog does not know, and another role on the same hull, uncatalogued', async () => {
    const { vehicles, vehicle_kills: kills } = await dossier();

    expect(kills.find((v) => v.victim_vehicle_asset_id === 'BP_Unlisted_Hull_Test')).toMatchObject({
      catalog_asset_id: null,
      name_ru: null,
      vehicle_class: null,
      unlocalized: true,
    });
    expect(vehicles.find((v) => v.vehicle_asset_id === 'BP_BMP1_Unlisted_Role')).toMatchObject({
      catalog_asset_id: null,
      unlocalized: true,
    });
  });
});
