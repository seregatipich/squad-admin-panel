import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

/** The id migration 0092 seeded the `role_expiring` system rule under. */
const ROLE_EXPIRING_RULE_ID = '00000000-0000-7000-8000-000000000170';

/**
 * Migration 0183 deletes the seeded `role_expiring` system alert rule and its `alert_events`,
 * then narrows `alert_rules_type_chk` so the type can no longer be stored.
 */
describeIfDb('migration 0183 drop_role_expiring_rule', () => {
  it('deletes the role_expiring rule and its events and rejects the type afterwards', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(
      DATABASE_URL,
      'db_drop_role_expiring',
      { throughMigration: '0182_drop_retired_feature_schema' },
    );
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await sql`
        INSERT INTO alert_rules (id, name, type)
        VALUES (${ROLE_EXPIRING_RULE_ID}, 'Истечение VIP', 'role_expiring')
        ON CONFLICT (id) DO NOTHING`;
      await sql`
        INSERT INTO alert_events (rule_id, severity, payload)
        VALUES (${ROLE_EXPIRING_RULE_ID}, 'info', '{"event_kind":"role_expiring"}'::jsonb)`;

      await migrateThrough(sql, '0183_drop_role_expiring_rule');

      const rules = await sql`
        SELECT count(*)::int AS n FROM alert_rules WHERE type = 'role_expiring'`;
      expect([...rules]).toEqual([{ n: 0 }]);
      const events = await sql`
        SELECT count(*)::int AS n FROM alert_events WHERE rule_id = ${ROLE_EXPIRING_RULE_ID}`;
      expect([...events]).toEqual([{ n: 0 }]);
      await expect(sql`
        INSERT INTO alert_rules (name, type) VALUES ('Manual expiry', 'role_expiring')`).rejects.toThrow(
        /alert_rules_type_chk/,
      );
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
