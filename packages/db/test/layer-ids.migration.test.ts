import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';
import { migrationBySlug } from './helpers/migration-by-slug.js';

const DATABASE_URL = process.env.DATABASE_URL;

/** The migration under test, found by slug so a renumbering does not break the test. */
const MIGRATION = migrationBySlug('layer_ids');

/** The 17 rows of 0042 whose display name names a layer of 10.6, with the id each must get. */
const MAPPED_LEGACY: Record<string, string> = {
  'Sumari Bala AAS v1': 'Sumari_AAS_v1',
  "Fool's Road AAS v1": 'FoolsRoad_AAS_v1',
  'Gorodok RAAS v1': 'Gorodok_RAAS_v1',
  'Al Basrah Invasion v3': 'AlBasrah_Invasion_v3',
  'Mestia RAAS v1': 'Mestia_RAAS_v1',
  'Narva Skirmish v1': 'Narva_Skirmish_v1',
  'Mutaha TC v1': 'Mutaha_TC_v1',
  'Kohat Toi RAAS v2': 'Kohat_RAAS_v2',
  'Black Coast RAAS v2': 'BlackCoast_RAAS_v2',
  'Harju Skirmish v1': 'Harju_Skirmish_v1',
  'Chora RAAS v1': 'Chora_RAAS_v1',
  'Anvil RAAS v1': 'Anvil_RAAS_v1',
  'Manicouagan RAAS v1': 'Manicouagan_RAAS_v1',
  'Lashkar Valley Insurgency v1': 'Lashkar_Insurgency_v1',
  'Kamdesh Highlands RAAS v1': 'Kamdesh_RAAS_v1',
  'Sumari Seed v1': 'Sumari_Seed_v1',
  'Mutaha Seed v1': 'Mutaha_Seed_v1',
};

interface LayerSnapshot {
  id: string;
  name: string;
  layer_id: string | null;
  map: string;
  gamemode: string;
  deprecated: boolean;
  teams: unknown;
}

describeIfDb(`migration ${MIGRATION.tag} (#260)`, () => {
  it('adds ids to the 24 legacy rows by name, seeds the rest of 10.6 and loses no row', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_layer_ids', {
      throughMigration: MIGRATION.previousTag,
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    const snapshot = () =>
      sql<LayerSnapshot[]>`
        SELECT id, name, layer_id, map, gamemode, deprecated, teams FROM layers ORDER BY name`;
    try {
      const before = await sql<LayerSnapshot[]>`
        SELECT id, name, map, gamemode, deprecated, teams FROM layers ORDER BY name`;
      expect(before).toHaveLength(24);
      const beforeByName = new Map(before.map((row) => [row.name, row]));

      await sql.unsafe(MIGRATION.sql);
      const after = await snapshot();
      const afterByName = new Map(after.map((row) => [row.name, row]));

      // 24 legacy rows + 209 playable layers - the 17 that are both.
      expect(after).toHaveLength(216);
      for (const name of beforeByName.keys()) expect(afterByName.has(name), name).toBe(true);

      // A mapped legacy row keeps its uuid, name and teams, and takes the id and 10.6 gamemode.
      for (const [name, layerId] of Object.entries(MAPPED_LEGACY)) {
        const legacy = beforeByName.get(name);
        expect(afterByName.get(name), name).toMatchObject({
          id: legacy?.id,
          layer_id: layerId,
          deprecated: false,
          teams: legacy?.teams,
        });
      }
      expect(afterByName.get('Mutaha TC v1')?.gamemode).toBe('TerritoryControl');

      // The other 7 name no layer of the game: kept, without an id, flagged deprecated.
      const unmapped = before.filter((row) => !(row.name in MAPPED_LEGACY));
      expect(unmapped).toHaveLength(7);
      for (const row of unmapped) {
        expect(afterByName.get(row.name), row.name).toMatchObject({
          id: row.id,
          layer_id: null,
          deprecated: true,
        });
      }

      // Every seeded id is a token of the game's charset and no display name is stored as one.
      const [counts] = await sql<{ ids: string; spaced: string }[]>`
        SELECT count(layer_id) AS ids, count(*) FILTER (WHERE layer_id ~ '[^A-Za-z0-9_-]') AS spaced
        FROM layers`;
      expect(counts).toEqual({ ids: '209', spaced: '0' });

      // A second run changes nothing.
      await sql.unsafe(MIGRATION.sql);
      expect(await snapshot()).toEqual(after);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
