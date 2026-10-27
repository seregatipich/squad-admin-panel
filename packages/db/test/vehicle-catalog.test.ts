import { readFileSync } from 'node:fs';
import postgres from 'postgres';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { defined } from './helpers/defined.js';
import { describeIfDb } from './helpers/describe-if.js';

const DATABASE_URL = process.env.DATABASE_URL;
const CLIENT_VEHICLES_MIGRATION = readFileSync(
  new URL('../drizzle/0170_vehicle_catalog_client_vehicles.sql', import.meta.url),
  'utf8',
);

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
});

describeIfDb('vehicle_catalog client vehicles (migration 0170, #289)', () => {
  const rowOf = async (assetId: string) =>
    (
      await sql<{ name_en: string; name_ru: string; vehicle_class: string }[]>`
        SELECT name_en, name_ru, vehicle_class FROM vehicle_catalog WHERE asset_id = ${assetId}`
    )[0];

  it('adds the client vehicles with the display name and the class of the client', async () => {
    const { count } = defined(
      (await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM vehicle_catalog`)[0],
    );
    expect(count).toBe(23 + 180);
    expect(await rowOf('Tigr')).toEqual({
      name_en: 'Tigr-M Kord Open-Top',
      name_ru: 'Tigr-M Kord Open-Top',
      vehicle_class: 'Recon',
    });
  });

  it('keeps a row an operator edited and restores a missing one when it runs again', async () => {
    await sql`UPDATE vehicle_catalog SET name_ru = 'Тигр', vehicle_class = 'Transport' WHERE asset_id = 'Tigr'`;
    await sql`DELETE FROM vehicle_catalog WHERE asset_id = 'Tigr_AGS17'`;
    try {
      const before = await sql`SELECT * FROM vehicle_catalog ORDER BY asset_id`;

      await sql.unsafe(CLIENT_VEHICLES_MIGRATION);
      const after = await sql`SELECT * FROM vehicle_catalog ORDER BY asset_id`;

      expect(await rowOf('Tigr')).toMatchObject({ name_ru: 'Тигр', vehicle_class: 'Transport' });
      expect(await rowOf('Tigr_AGS17')).toBeDefined();
      expect(after.length).toBe(before.length + 1);

      await sql.unsafe(CLIENT_VEHICLES_MIGRATION);
      expect(await sql`SELECT * FROM vehicle_catalog ORDER BY asset_id`).toEqual(after);
    } finally {
      await sql`UPDATE vehicle_catalog SET name_ru = name_en, vehicle_class = 'Recon' WHERE asset_id = 'Tigr'`;
    }
  });

  it('leaves the 23 rows of migration 0032 as they were', async () => {
    expect(await rowOf('T72B3')).toEqual({
      name_en: 'T-72B3',
      name_ru: 'Т-72Б3',
      vehicle_class: 'MBT',
    });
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
