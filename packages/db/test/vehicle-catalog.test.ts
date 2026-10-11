import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { VEHICLE_CATALOG_SEED } from '../src/schema/vehicle-catalog.js';
import { defined } from './helpers/defined.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;

const SERVER_ID = '000000e1-0000-4000-8000-0000000000e1';

let sql: ReturnType<typeof postgres>;

beforeAll(async () => {
  if (!DATABASE_URL) return;
  sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
  await sql`
    INSERT INTO servers (id, display_name, slug) VALUES
      (${SERVER_ID}, 'vehicle-cat-srv', 'vehicle-cat-srv')
    ON CONFLICT (id) DO NOTHING
  `;
}, 60_000);

afterAll(async () => {
  if (!sql) return;
  await sql`DELETE FROM combat_events WHERE server_id = ${SERVER_ID}`;
  await sql`DELETE FROM servers WHERE id = ${SERVER_ID}`;
  await sql.end({ timeout: 5 });
});

describeIfDb('vehicle_catalog seed', () => {
  it('materializes the localization catalog with EN/RU names and a class', async () => {
    const row = defined(
      (
        await sql<{ name_en: string; name_ru: string; vehicle_class: string }[]>`
      SELECT name_en, name_ru, vehicle_class FROM vehicle_catalog WHERE asset_id = 'T72B3'
    `
      )[0],
    );
    expect(row.name_en).toBe('T-72B3');
    expect(row.name_ru).toBe('Т-72Б3');
    expect(row.vehicle_class).toBe('MBT');
  });

  it('keeps VEHICLE_CATALOG_SEED identical to the rows seeded by migration 0032', async () => {
    const rows = await sql<
      { assetId: string; nameEn: string; nameRu: string; vehicleClass: string }[]
    >`
      SELECT asset_id AS "assetId", name_en AS "nameEn", name_ru AS "nameRu",
             vehicle_class AS "vehicleClass"
      FROM vehicle_catalog ORDER BY asset_id
    `;
    const expected = [...VEHICLE_CATALOG_SEED].sort((a, b) => (a.assetId < b.assetId ? -1 : 1));
    expect(rows.map((row) => ({ ...row }))).toEqual(expected);
  });
});

describeIfDb('combat_events vehicle rows', () => {
  it('accepts a vehicle_destroyed row with a NULL victim player and a raw victim_vehicle', async () => {
    await sql`
      INSERT INTO combat_events
        (event_type, server_id, attacker_player_id, victim_player_id, victim_vehicle, attacker_vehicle, weapon, occurred_at)
      VALUES
        ('vehicle_destroyed', ${SERVER_ID}, NULL, NULL, 'T72B3', 'BTR82A', 'BP_Projectile_HEAT', date_trunc('month', now()))
    `;
    const row = defined(
      (
        await sql<{ victim_player_id: string | null; victim_vehicle: string }[]>`
      SELECT victim_player_id, victim_vehicle FROM combat_events
      WHERE event_type = 'vehicle_destroyed' AND victim_vehicle = 'T72B3'
    `
      )[0],
    );
    expect(row.victim_player_id).toBeNull();
    expect(row.victim_vehicle).toBe('T72B3');
  });

  it('writes a vehicle_destroyed row even when the asset_id is unknown to the catalog', async () => {
    const { known } = defined(
      (
        await sql<{ known: string }[]>`
      SELECT count(*)::int AS known FROM vehicle_catalog WHERE asset_id = 'MysteryHovercraft'
    `
      )[0],
    );
    expect(Number(known)).toBe(0);
    await sql`
      INSERT INTO combat_events
        (event_type, server_id, attacker_player_id, victim_player_id, victim_vehicle, occurred_at)
      VALUES
        ('vehicle_destroyed', ${SERVER_ID}, NULL, NULL, 'MysteryHovercraft', date_trunc('month', now()))
    `;
    const row = defined(
      (
        await sql<{ victim_vehicle: string }[]>`
      SELECT victim_vehicle FROM combat_events WHERE victim_vehicle = 'MysteryHovercraft'
    `
      )[0],
    );
    expect(row.victim_vehicle).toBe('MysteryHovercraft');
  });

  it('still rejects an event_type outside the extended CHECK set', async () => {
    await expect(
      sql`
        INSERT INTO combat_events
          (event_type, server_id, victim_player_id, occurred_at)
        VALUES
          ('teleport', ${SERVER_ID}, NULL, date_trunc('month', now()))
      `,
    ).rejects.toThrow();
  });
});
