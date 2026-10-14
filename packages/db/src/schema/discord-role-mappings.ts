import { boolean, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { roles } from './roles.js';

/** Panel role → Discord guild role mapping. */
export const discordRoleMappings = pgTable(
  'discord_role_mappings',
  {
    id: uuid('id').primaryKey().notNull(),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    discordRoleId: text('discord_role_id').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('discord_role_mappings_role_id_key').on(table.roleId),
    index('discord_role_mappings_discord_role_id_idx').on(table.discordRoleId),
  ],
);

export type DiscordRoleMappingRow = typeof discordRoleMappings.$inferSelect;
export type NewDiscordRoleMapping = typeof discordRoleMappings.$inferInsert;
