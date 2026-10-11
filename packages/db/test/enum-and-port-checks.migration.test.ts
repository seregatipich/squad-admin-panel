import postgres from 'postgres';
import { expect, it } from 'vitest';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';
import { migrationBySlug } from './helpers/migration-by-slug.js';

/**
 * Columns whose value set is closed in code (reload outcome, chat command
 * response source, Discord event type, message template category and locale,
 * server ports) get a CHECK, added NOT VALID: it guards every later write
 * without failing the deploy on a row an older release stored.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const MIGRATION = migrationBySlug('enum_and_port_checks');

const CONSTRAINTS = [
  'admins_cfg_sync_outbox_reload_outcome_chk',
  'chat_command_invocations_response_source_chk',
  'discord_webhooks_event_type_chk',
  'message_templates_category_chk',
  'message_templates_locale_chk',
  'server_settings_game_port_chk',
  'server_settings_query_port_chk',
  'server_settings_beacon_port_chk',
  'server_settings_rcon_port_chk',
];

describeIfDb('migration enum_and_port_checks', () => {
  it(
    'rejects values outside each closed set, keeps rows written before it and is idempotent',
    { timeout: 120_000 },
    async () => {
      if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
      const isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_enum_checks', {
        throughMigration: MIGRATION.previousTag,
      });
      const sql = postgres(isolated.url, { max: 1, onnotice: () => undefined });
      try {
        const [server] = await sql<{ id: string }[]>`
        INSERT INTO servers (id, display_name, slug)
        VALUES (gen_random_uuid(), 'Checks', 'enum-checks') RETURNING id`;
        const serverId = server?.id as string;
        const insertSettings = (ports: [number, number, number, number], slug: string) =>
          sql.begin(async (tx) => {
            const [row] = await tx<{ id: string }[]>`
            INSERT INTO servers (id, display_name, slug)
            VALUES (gen_random_uuid(), ${slug}, ${slug}) RETURNING id`;
            await tx`
            INSERT INTO server_settings (server_id, install_path, game_port, query_port, beacon_port, rcon_port)
            VALUES (${row?.id as string}, '/x', ${ports[0]}, ${ports[1]}, ${ports[2]}, ${ports[3]})`;
          });

        // A row an older release stored outside the set stays readable.
        await sql`
        INSERT INTO message_templates (id, title, body, category, locale)
        VALUES (gen_random_uuid(), 'legacy', 'body', 'legacy-category', 'en')`;

        await sql.unsafe(MIGRATION.sql);
        await sql.unsafe(MIGRATION.sql);

        const constraints = await sql<{ conname: string; convalidated: boolean }[]>`
        SELECT conname, convalidated FROM pg_constraint WHERE conname = ANY(${CONSTRAINTS})`;
        expect(constraints.map((c) => c.conname).sort()).toEqual([...CONSTRAINTS].sort());
        expect(constraints.every((c) => !c.convalidated)).toBe(true);
        const [legacy] = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM message_templates WHERE category = 'legacy-category'`;
        expect(legacy?.n).toBe(1);

        // admins_cfg_sync_outbox.reload_outcome
        const insertOutbox = (outcome: string | null) => sql`
        INSERT INTO admins_cfg_sync_outbox (server_id, payload, reload_outcome)
        VALUES (${serverId}, '{}'::jsonb, ${outcome})`;
        await insertOutbox(null);
        await insertOutbox('confirmed');
        await insertOutbox('invalid_result');
        await expect(insertOutbox('enqueued')).rejects.toThrow(
          /admins_cfg_sync_outbox_reload_outcome_chk/,
        );

        // chat_command_invocations.response_source
        const insertInvocation = (source: string | null) => sql`
        INSERT INTO chat_command_invocations (server_id, command, response_source)
        VALUES (${serverId}, 'stats', ${source})`;
        await insertInvocation(null);
        await insertInvocation('rcon_warn');
        await insertInvocation('none');
        await expect(insertInvocation('discord')).rejects.toThrow(
          /chat_command_invocations_response_source_chk/,
        );

        // discord_webhooks.event_type
        const insertWebhook = (eventType: string) => sql`
        INSERT INTO discord_webhooks (id, event_type, webhook_url_encrypted)
        VALUES (gen_random_uuid(), ${eventType}, '\\x00')`;
        await insertWebhook('ban_issued');
        await expect(insertWebhook('ban_deleted')).rejects.toThrow(
          /discord_webhooks_event_type_chk/,
        );

        // message_templates.category and locale
        const insertTemplate = (category: string, locale: string) => sql`
        INSERT INTO message_templates (id, title, body, category, locale)
        VALUES (gen_random_uuid(), 't', 'b', ${category}, ${locale})`;
        await insertTemplate('vip', 'ru');
        await expect(insertTemplate('promo', 'en')).rejects.toThrow(
          /message_templates_category_chk/,
        );
        await expect(insertTemplate('info', 'de')).rejects.toThrow(/message_templates_locale_chk/);

        // server_settings ports: 1..65535 for each of the four
        await insertSettings([1, 65535, 7787, 21114], 'ports-edge');
        await expect(insertSettings([0, 27165, 15000, 21114], 'ports-game')).rejects.toThrow(
          /server_settings_game_port_chk/,
        );
        await expect(insertSettings([7787, 65536, 15000, 21114], 'ports-query')).rejects.toThrow(
          /server_settings_query_port_chk/,
        );
        await expect(insertSettings([7787, 27165, -1, 21114], 'ports-beacon')).rejects.toThrow(
          /server_settings_beacon_port_chk/,
        );
        await expect(insertSettings([7787, 27165, 15000, 70000], 'ports-rcon')).rejects.toThrow(
          /server_settings_rcon_port_chk/,
        );
      } finally {
        await sql.end({ timeout: 5 }).catch(() => undefined);
        await isolated.drop();
      }
    },
  );
});
