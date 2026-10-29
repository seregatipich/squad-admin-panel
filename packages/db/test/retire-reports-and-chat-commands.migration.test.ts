import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const RETIRED_TABLES = [
  'player_reports',
  'report_evidence',
  'reporter_stats',
  'chat_command_invocations',
];

const RETIRED_COLUMNS = [
  ['moderation_actions', 'report_id'],
  ['server_settings', 'chat_commands_enabled'],
  ['server_settings', 'rules_text'],
  ['roles', 'can_handle_reports'],
] as const;

/**
 * Migration 0177 takes the reports and chat-command tables and columns out of the Drizzle schema
 * without dropping them, so a rollback to the previous release still works.
 */
describeIfDb('migration 0177 retire_reports_and_chat_commands', () => {
  it('keeps the retired tables and columns for the previous release', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(
      DATABASE_URL,
      'db_retire_reports_chat',
      {
        throughMigration: '0176_retire_role_expiry_reminders',
      },
    );
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      await migrateThrough(sql, '0177_retire_reports_and_chat_commands');

      for (const table of RETIRED_TABLES) {
        const rows = await sql`SELECT to_regclass(${table}) IS NOT NULL AS present`;
        expect([...rows], table).toEqual([{ present: true }]);
      }
      for (const [table, column] of RETIRED_COLUMNS) {
        const rows = await sql`
          SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_name = ${table} AND column_name = ${column}`;
        expect([...rows], `${table}.${column}`).toEqual([{ n: 1 }]);
      }
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
