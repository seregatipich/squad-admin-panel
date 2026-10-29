import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase, migrateThrough } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const DROPPED_TABLES = [
  'clan_guard_settings',
  'role_expiry_settings',
  'expiry_notifications',
  'chat_command_invocations',
  'player_reports',
  'report_evidence',
  'reporter_stats',
];

const DROPPED_COLUMNS = [
  ['clans', 'is_tag_protected'],
  ['moderation_actions', 'report_id'],
  ['server_settings', 'chat_commands_enabled'],
  ['server_settings', 'rules_text'],
  ['roles', 'can_handle_reports'],
] as const;

/**
 * Migration 0182 is push 2 of the two-release removal: it drops the tables and columns that
 * 0175-0177 took out of the Drizzle schema, deletes the `player_report` Discord rows and narrows
 * the Discord event-type CHECKs to the remaining types.
 */
describeIfDb('migration 0182 drop_retired_feature_schema', () => {
  it('drops the retired schema, its player_report rows and narrows the Discord CHECKs', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(
      DATABASE_URL,
      'db_drop_retired_schema',
      { throughMigration: '0181_empty_expiry_notifications' },
    );
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      const [server] = await sql<{ id: string }[]>`
        INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'Retired', 'retired-schema') RETURNING id`;
      const [player] = await sql<{ id: string }[]>`
        INSERT INTO players (steam_id64, canonical_name, canonical_name_normalized)
        VALUES ('76561190000051001', 'Retired Player', 'retired player') RETURNING id`;
      const [media] = await sql<{ id: string }[]>`
        INSERT INTO media_files
          (id, kind, original_filename, mime_type, size_bytes, sha256, storage_path)
        VALUES (gen_random_uuid(), 'image', 'e.png', 'image/png', 1, repeat('0', 64), 'r/e.png')
        RETURNING id`;
      const serverId = server?.id ?? null;
      const playerId = player?.id ?? null;
      await sql`INSERT INTO clan_guard_settings (id) VALUES (1) ON CONFLICT DO NOTHING`;
      await sql`INSERT INTO role_expiry_settings (id) VALUES (1) ON CONFLICT DO NOTHING`;
      await sql`
        INSERT INTO expiry_notifications (player_id, role_id, expires_at, window_days, recipient)
        VALUES (${playerId}, (SELECT id FROM roles LIMIT 1), now(), 7, 'admin')`;
      await sql`
        INSERT INTO chat_command_invocations (server_id, command) VALUES (${serverId}, 'stats')`;
      const [report] = await sql<{ id: string }[]>`
        INSERT INTO player_reports (server_id, body, source)
        VALUES (${serverId}, 'retired', 'ui') RETURNING id`;
      await sql`
        INSERT INTO report_evidence (report_id, media_file_id)
        VALUES (${report?.id ?? null}, ${media?.id ?? null})`;
      await sql`INSERT INTO reporter_stats (player_id) VALUES (${playerId})`;
      await sql`
        INSERT INTO discord_webhooks (id, event_type, webhook_url_encrypted)
        VALUES (gen_random_uuid(), 'player_report', '\\x00')`;
      await sql`
        INSERT INTO discord_message_templates (event_type, locale, template)
        VALUES ('player_report', 'en', '{}'::jsonb)
        ON CONFLICT (event_type) DO NOTHING`;

      await migrateThrough(sql, '0182_drop_retired_feature_schema');

      for (const table of DROPPED_TABLES) {
        const rows = await sql`SELECT to_regclass(${table}) IS NOT NULL AS present`;
        expect([...rows], table).toEqual([{ present: false }]);
      }
      for (const [table, column] of DROPPED_COLUMNS) {
        const rows = await sql`
          SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_name = ${table} AND column_name = ${column}`;
        expect([...rows], `${table}.${column}`).toEqual([{ n: 0 }]);
      }
      const index = await sql`SELECT to_regclass('moderation_actions_report_idx') AS idx`;
      expect([...index]).toEqual([{ idx: null }]);
      for (const table of ['discord_webhooks', 'discord_message_templates']) {
        const rows = await sql`
          SELECT count(*)::int AS n FROM ${sql(table)} WHERE event_type = 'player_report'`;
        expect([...rows], table).toEqual([{ n: 0 }]);
      }

      await expect(sql`
        INSERT INTO discord_message_templates (event_type, locale, template)
        VALUES ('player_report', 'en', '{}'::jsonb)`).rejects.toThrow(
        /discord_message_templates_event_type_chk/,
      );
      await expect(sql`
        INSERT INTO discord_webhooks (id, event_type, webhook_url_encrypted)
        VALUES (gen_random_uuid(), 'player_report', '\\x00')`).rejects.toThrow(
        /discord_webhooks_event_type_chk/,
      );
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
