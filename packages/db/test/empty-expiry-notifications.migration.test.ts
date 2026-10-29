import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

/**
 * Migration 0181 empties the retired `expiry_notifications` table so its `ON DELETE NO ACTION`
 * foreign key no longer blocks the journal prune of `alert_events`.
 */
describeIfDb('migration 0181 empty_expiry_notifications', () => {
  it('removes the rows so the alert event they referenced can be deleted', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(
      DATABASE_URL,
      'db_empty_expiry_notifications',
      { throughMigration: '0180_container_log_cursors' },
    );
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      const [rule] = await sql<{ id: string }[]>`
        INSERT INTO alert_rules (name, type) VALUES ('expiry-rule', 'custom') RETURNING id`;
      const [alert] = await sql<{ id: string }[]>`
        INSERT INTO alert_events (rule_id, payload, severity, delivered)
        VALUES (${rule?.id ?? null}, '{}', 'info', true) RETURNING id`;
      const [player] = await sql<{ id: string }[]>`
        INSERT INTO players (steam_id64, canonical_name, canonical_name_normalized)
        VALUES ('76561190000077702', 'Expiry Player', 'expiry player') RETURNING id`;
      await sql`
        INSERT INTO expiry_notifications
          (player_id, role_id, expires_at, window_days, recipient, alert_event_id)
        VALUES (${player?.id ?? null}, (SELECT id FROM roles LIMIT 1), now(), 7, 'admin', ${alert?.id ?? null})`;

      await migrateThrough(sql, '0181_empty_expiry_notifications');

      const remaining = await sql`SELECT 1 FROM expiry_notifications`;
      expect(remaining.length).toBe(0);
      await sql`DELETE FROM alert_events WHERE id = ${alert?.id ?? null}`;
      const left = await sql`SELECT 1 FROM alert_events WHERE id = ${alert?.id ?? null}`;
      expect(left.length).toBe(0);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
