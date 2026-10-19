import { boolean, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').primaryKey().notNull(),
    name: text('name').notNull(),
    description: text('description'),
    color: text('color').notNull().default('neutral'),
    isSystemRole: boolean('is_system_role').notNull().default(false),
    panelAccess: boolean('panel_access').notNull().default(false),
    canViewIps: boolean('can_view_ips').notNull().default(false),
    canAssignRoles: boolean('can_assign_roles').notNull().default(false),
    canEditRoles: boolean('can_edit_roles').notNull().default(false),
    canManageBanSources: boolean('can_manage_ban_sources').notNull().default(false),
    canManageIntegrations: boolean('can_manage_integrations').notNull().default(false),
    canManageClans: boolean('can_manage_clans').notNull().default(false),
    canManageEconomy: boolean('can_manage_economy').notNull().default(false),
    canManageMedia: boolean('can_manage_media').notNull().default(false),
    canHandleReports: boolean('can_handle_reports').notNull().default(false),
    canManageInfrastructure: boolean('can_manage_infrastructure').notNull().default(false),
    combatView: boolean('combat_view').notNull().default(true),
    /**
     * `true`: with `panel_access` the role holds exactly its `role_permissions` rows (those that pass
     * the flag gates) instead of every ungated catalogue key. See `apps/api/src/lib/rbac.ts`.
     */
    explicitPermissions: boolean('explicit_permissions').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('roles_name_key').on(table.name)],
);

export type RoleRow = typeof roles.$inferSelect;
export type NewRole = typeof roles.$inferInsert;
