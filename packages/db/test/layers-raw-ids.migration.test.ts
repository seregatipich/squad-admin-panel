import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';
import { migrationBySlug } from './helpers/migration-by-slug.js';

const DATABASE_URL = process.env.DATABASE_URL;

/** The migration under test, found by slug so a renumbering does not break the test. */
const MIGRATION = migrationBySlug('layers_raw_ids');

interface CatalogCounts {
  total: string;
  invalid_names: string;
  spaced_names: string;
  seeds: string;
  seeds_by_gamemode: string;
  deprecated: string;
}

describeIfDb(`migration ${MIGRATION.tag} (#260)`, () => {
  it('replaces the 24 legacy rows and a hand-added row with the 209 playable layers named by raw id', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_layers_raw_ids', {
      throughMigration: MIGRATION.previousTag,
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    const counts = async () => {
      const [row] = await sql<CatalogCounts[]>`
        SELECT count(*) AS total,
               count(*) FILTER (WHERE name !~ '^[A-Za-z0-9_-]+$') AS invalid_names,
               count(*) FILTER (WHERE name LIKE '% %') AS spaced_names,
               count(*) FILTER (WHERE is_seed) AS seeds,
               count(*) FILTER (WHERE is_seed = (gamemode = 'Seed')) AS seeds_by_gamemode,
               count(*) FILTER (WHERE deprecated) AS deprecated
        FROM layers`;
      if (!row) throw new Error('no counts');
      return row;
    };
    const catalog = () =>
      sql<{ id: string; name: string; map: string; gamemode: string; version: string }[]>`
        SELECT id, name, map, gamemode, version FROM layers ORDER BY name`;
    try {
      const [legacy] = await sql<{ total: string }[]>`SELECT count(*) AS total FROM layers`;
      expect(legacy?.total).toBe('24');
      await sql`
        INSERT INTO layers (id, name, map, gamemode, version)
        VALUES ('019f46a1-4333-72e9-ba7a-000000000001', 'HandAdded_RAAS_v1', 'Hand', 'RAAS', 'v1')`;

      await sql.unsafe(MIGRATION.sql);

      expect(await counts()).toEqual({
        total: '209',
        invalid_names: '0',
        spaced_names: '0',
        seeds: '14',
        seeds_by_gamemode: '209',
        deprecated: '0',
      });
      const rows = await catalog();
      const byName = new Map(rows.map((row) => [row.name, row]));
      expect(byName.has('HandAdded_RAAS_v1')).toBe(false);
      expect(byName.get('Kohat_RAAS_v1')).toMatchObject({
        map: 'Kohat',
        gamemode: 'RAAS',
        version: 'v1',
      });
      expect(byName.get('Chora_TC_v1')).toMatchObject({
        map: 'Chora',
        gamemode: 'TerritoryControl',
        version: 'v1',
      });
      expect(byName.get('AlBasrah_AAS_v3_CL')).toMatchObject({
        map: 'Al Basrah',
        version: 'v3_CL',
      });
      expect(byName.get('FoolsRoad_AAS_v1')).toMatchObject({ map: "Fool's Road" });
      expect(byName.get('Sanxian_AAS_v1')).toMatchObject({ map: 'Sanxian' });
      expect(byName.get('Manicouagan_Seed_v2_CL')).toMatchObject({
        gamemode: 'Seed',
        version: 'v2_CL',
      });

      // A second run ends with the identical catalog: same 209 rows, same ids.
      await sql.unsafe(MIGRATION.sql);
      expect((await counts()).total).toBe('209');
      expect(await catalog()).toEqual(rows);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
