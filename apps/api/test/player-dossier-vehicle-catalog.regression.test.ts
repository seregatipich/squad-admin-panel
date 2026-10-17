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
 */

const OWNER_STEAM_ID = 76561198295000000n + BigInt(Date.now() % 1_000_000_000);

interface VehicleRow {
  vehicle_asset_id: string;
  catalog_asset_id: string | null;
  name_ru: string | null;
  vehicle_class: string | null;
  unlocalized: boolean;
}

interface VehicleKillRow {
  victim_vehicle_asset_id: string;
  catalog_asset_id: string | null;
  name_ru: string | null;
  vehicle_class: string | null;
  unlocalized: boolean;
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
      { playerId, vehicleAssetId: 'BP_MTLB_VMK_MIL', kills: 4, damage: null },
      { playerId, vehicleAssetId: 'BP_RHIB_Logistics', kills: 3, damage: null },
      { playerId, vehicleAssetId: 'BMP2', kills: 2, damage: null },
    ]);
    await h.db.insert(playerVehicleKills).values([
      { playerId, victimVehicleAssetId: 'BP_BTR80_RUS', weapon: 'BP_RPG7', destroyedCount: 5 },
      { playerId, victimVehicleAssetId: 'BP_M1A1_USMC', weapon: 'BP_AT4', destroyedCount: 1 },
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
    const bmp1 = vehicles.find((v) => v.vehicle_asset_id === 'BP_BMP1_INS');

    expect(bmp1).toMatchObject({
      catalog_asset_id: 'BMP1',
      unlocalized: false,
      vehicle_class: 'IFV',
    });
    expect(bmp1?.name_ru).toEqual(expect.any(String));
    expect(vehicles.find((v) => v.vehicle_asset_id === 'BP_MTLB_VMK_MIL')).toMatchObject({
      catalog_asset_id: 'MTLB_VMK',
      unlocalized: false,
    });
  });

  it('resolves the vehicle a player destroyed', async () => {
    const { vehicle_kills: kills } = await dossier();

    expect(kills.find((v) => v.victim_vehicle_asset_id === 'BP_BTR80_RUS')).toMatchObject({
      catalog_asset_id: 'BTR80',
      unlocalized: false,
    });
  });

  it('keeps the exact catalog id working as before', async () => {
    const { vehicles } = await dossier();

    expect(vehicles.find((v) => v.vehicle_asset_id === 'BMP2')).toMatchObject({
      catalog_asset_id: 'BMP2',
      unlocalized: false,
    });
  });

  it('leaves a vehicle the catalog does not know, and a logistics variant, uncatalogued', async () => {
    const { vehicles, vehicle_kills: kills } = await dossier();

    expect(kills.find((v) => v.victim_vehicle_asset_id === 'BP_M1A1_USMC')).toMatchObject({
      catalog_asset_id: null,
      name_ru: null,
      vehicle_class: null,
      unlocalized: true,
    });
    expect(vehicles.find((v) => v.vehicle_asset_id === 'BP_RHIB_Logistics')).toMatchObject({
      catalog_asset_id: null,
      unlocalized: true,
    });
  });
});
