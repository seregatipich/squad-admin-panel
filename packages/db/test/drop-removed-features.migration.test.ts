import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  MIGRATIONS_FOLDER,
} from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;

const SEED_CALL_MANUAL = '00000000-0000-7000-8000-000000000077';
const SEED_CALL_AUTOMATIC = '00000000-0000-7000-8000-000000000078';
const LEDGER_TIME = '2026-10-10T12:00:00.000Z';

describeIfDb('migration 0159 drops the features removed in #206', () => {
  it('cleans up their rows, keeps balances and drops the tables and columns', async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_drop_206', {
      throughMigration: '0158_retire_removed_feature_columns',
    });
    const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
    try {
      const [player] = await sql<{ id: string }[]>`
        INSERT INTO players (steam_id64, canonical_name, canonical_name_normalized)
        VALUES (76561190000020601, 'drop206', 'drop206') RETURNING id`;
      const [other] = await sql<{ id: string }[]>`
        INSERT INTO players (steam_id64, canonical_name, canonical_name_normalized)
        VALUES (76561190000020602, 'drop206b', 'drop206b') RETURNING id`;
      if (!player || !other) throw new Error('player insert returned no row');
      const [role] = await sql<{ id: string }[]>`
        INSERT INTO roles (id, name) VALUES (gen_random_uuid(), 'drop206-role') RETURNING id`;
      const [server] = await sql<{ id: string }[]>`
        INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'drop206', 'drop206') RETURNING id`;
      if (!role || !server) throw new Error('role/server insert returned no row');

      await sql`
        INSERT INTO role_permissions (role_id, permission_key)
        VALUES (${role.id}, 'issue:view'), (${role.id}, 'player:view')`;
      await sql`
        INSERT INTO player_api_tokens (id, name, token_hash, player_id, scopes)
        VALUES (gen_random_uuid(), 'drop206', 'drop206-hash', ${player.id},
                ARRAY['issue:view', 'player:view'])`;

      const [media] = await sql<{ id: string }[]>`
        INSERT INTO media_files
          (id, kind, original_filename, mime_type, size_bytes, sha256, storage_path)
        VALUES (gen_random_uuid(), 'video', 'clip.mp4', 'video/mp4', 1, 'drop206-sha', 'a/clip.mp4')
        RETURNING id`;
      if (!media) throw new Error('media insert returned no row');
      await sql`
        INSERT INTO media_links (id, media_id, entity_type, entity_id) VALUES
          (gen_random_uuid(), ${media.id}, 'issue', gen_random_uuid()),
          (gen_random_uuid(), ${media.id}, 'player', ${player.id})`;
      await sql`
        INSERT INTO media_upload_tokens
          (id, token_hash, expires_at, max_size_bytes, target_entity_type, target_entity_id)
        VALUES (gen_random_uuid(), 'drop206-token', now() + interval '1 day', 1, 'issue',
                gen_random_uuid())`;

      const [layerTask] = await sql<{ id: string }[]>`
        INSERT INTO scheduled_tasks (server_id, name, task_type, params, recurrence)
        VALUES (${server.id}, 'next layer', 'set_next_layer', '{"layer":"Narva_RAAS_v1"}',
                '0 10 * * 6')
        RETURNING id`;
      if (!layerTask) throw new Error('scheduled task insert returned no row');
      await sql`
        INSERT INTO scheduled_task_runs (task_id, status) VALUES (${layerTask.id}, 'executed')`;
      await sql`
        INSERT INTO scheduled_tasks (server_id, name, task_type, params, recurrence)
        VALUES (${server.id}, 'restart', 'restart', '{}', '0 6 * * *')`;

      await sql`
        INSERT INTO alert_events (rule_id, payload)
        VALUES (${SEED_CALL_AUTOMATIC}, '{"event_kind":"server.seeding_started"}')`;

      await sql`
        INSERT INTO discord_webhooks (id, event_type, webhook_url_encrypted)
        VALUES (gen_random_uuid(), 'seed_needed', 'enc')`;

      // One earn_seed row with an earn_online twin (same idempotency key), one without.
      await sql`
        INSERT INTO bonus_transactions
          (player_id, amount, type, reference_type, reference_id, created_at) VALUES
          (${player.id}, 5, 'earn_online', 'daily_presence', '2026-10-10', ${LEDGER_TIME}),
          (${player.id}, 3, 'earn_seed', 'daily_presence', '2026-10-10', ${LEDGER_TIME}),
          (${other.id}, 4, 'earn_seed', 'daily_presence', '2026-10-10', ${LEDGER_TIME})`;

      await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS_FOLDER });

      expect(
        await sql`SELECT permission_key FROM role_permissions WHERE role_id = ${role.id}`,
      ).toEqual([{ permission_key: 'player:view' }]);
      const [token] = await sql<{ scopes: string[] }[]>`
        SELECT scopes FROM player_api_tokens WHERE token_hash = 'drop206-hash'`;
      expect(token?.scopes).toEqual(['player:view']);

      expect(await sql`SELECT entity_type FROM media_links WHERE media_id = ${media.id}`).toEqual([
        { entity_type: 'player' },
      ]);
      const [uploadToken] = await sql`
        SELECT target_entity_type, target_entity_id FROM media_upload_tokens
        WHERE token_hash = 'drop206-token'`;
      expect(uploadToken).toEqual({ target_entity_type: null, target_entity_id: null });

      expect(
        await sql`SELECT task_type FROM scheduled_tasks WHERE server_id = ${server.id}`,
      ).toEqual([{ task_type: 'restart' }]);
      expect(
        await sql`SELECT 1 FROM scheduled_task_runs WHERE task_id = ${layerTask.id}`,
      ).toHaveLength(0);

      expect(
        await sql`SELECT 1 FROM alert_rules WHERE id IN (${SEED_CALL_MANUAL}, ${SEED_CALL_AUTOMATIC})`,
      ).toHaveLength(0);
      expect(
        await sql`SELECT 1 FROM discord_webhooks WHERE event_type = 'seed_needed'`,
      ).toHaveLength(0);
      expect(
        await sql`SELECT 1 FROM discord_message_templates WHERE event_type = 'seed_needed'`,
      ).toHaveLength(0);

      const ledger = await sql<{ player_id: string; type: string; amount: number }[]>`
        SELECT player_id, type, amount FROM bonus_transactions
        WHERE player_id IN (${player.id}, ${other.id}) ORDER BY amount`;
      expect(ledger).toEqual([
        { player_id: other.id, type: 'earn_online', amount: 4 },
        { player_id: player.id, type: 'earn_online', amount: 8 },
      ]);

      const tables = await sql<{ table_name: string }[]>`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_name IN (
          'ban_appeals', 'game_votes', 'game_vote_ballots', 'issues', 'issue_comments',
          'issue_labels', 'issue_label_links', 'issue_links', 'map_vote_candidates',
          'map_vote_picks', 'media_publications', 'media_publish_settings',
          'rotation_profiles', 'rotation_schedule', 'seed_schedule', 'seed_subscriptions')`;
      expect(tables).toEqual([]);
      const columns = await sql<{ column: string }[]>`
        SELECT table_name || '.' || column_name AS column FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND (column_name IN ('k_seed', 'seed_threshold', 'seed_reward_threshold_hours_per_month',
                               'seed_reward_role_id', 'can_manage_issues')
               OR column_name LIKE 'map\\_vote\\_%')`;
      expect(columns).toEqual([]);

      await expect(
        sql`INSERT INTO scheduled_tasks (server_id, name, task_type, recurrence)
            VALUES (${server.id}, 'layer', 'change_layer', '0 10 * * 6')`,
      ).rejects.toThrow(/scheduled_tasks_task_type_check/);
      await expect(
        sql`INSERT INTO bonus_transactions (player_id, amount, type)
            VALUES (${player.id}, 1, 'earn_seed')`,
      ).rejects.toThrow(/bonus_transactions_type_chk/);
    } finally {
      await sql.end({ timeout: 5 }).catch(() => undefined);
      await isolated.drop();
    }
  }, 120_000);
});
