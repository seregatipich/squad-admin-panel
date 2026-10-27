export const PERMISSION_CATEGORIES = [
  'servers',
  'configs',
  'players',
  'moderation',
  'admin_groups',
  'whitelist',
  'host',
  'audit',
  'events',
  'users',
  'roles',
  'backup',
  'api_tokens',
  'discord',
  'triggers',
] as const;
export type PermissionCategory = (typeof PERMISSION_CATEGORIES)[number];

export interface PermissionDef {
  readonly key: string;
  readonly category: PermissionCategory;
  readonly label: string;
  readonly dangerous?: true;
  readonly unimplemented?: true;
}

export const PERMISSIONS = [
  { key: 'server:view', category: 'servers', label: 'Видеть серверы и их статус' },
  { key: 'server:install', category: 'servers', label: 'Устанавливать серверы', dangerous: true },
  { key: 'server:start', category: 'servers', label: 'Start сервера' },
  { key: 'server:stop', category: 'servers', label: 'Stop (graceful)' },
  { key: 'server:force_stop', category: 'servers', label: 'Force-stop (kill)', dangerous: true },
  { key: 'server:restart', category: 'servers', label: 'Restart' },
  {
    key: 'server:delete',
    category: 'servers',
    label: 'Удалить сервер с очисткой',
    dangerous: true,
  },
  {
    key: 'server:edit_settings',
    category: 'servers',
    label: 'Resource limits, ports, max_players',
  },
  {
    key: 'server:update',
    category: 'servers',
    label: 'app_update через SteamCMD (общий depot всех серверов)',
    dangerous: true,
  },
  {
    key: 'server:download_logs',
    category: 'servers',
    label: 'Просмотр и скачивание файлов логов сервера',
  },
  {
    key: 'server:message',
    category: 'servers',
    label: 'Сообщения игрокам в игре (всем, отряду, личные)',
  },
  {
    key: 'server:change_map',
    category: 'servers',
    label: 'Смена карты, следующая карта, конец матча',
  },
  { key: 'server:seeding_settings', category: 'servers', label: 'Пороги сидинга' },
  {
    key: 'server:rcon_pause',
    category: 'servers',
    label: 'Приостановить RCON-подключение панели к серверу на время',
  },
  {
    key: 'server:squad_actions',
    category: 'servers',
    label: 'Перекинуть игрока, убрать из отряда, распустить отряд',
  },
  { key: 'config:view', category: 'configs', label: 'Читать .cfg файлы' },
  { key: 'config:edit', category: 'configs', label: 'Редактировать через Monaco', dangerous: true },
  {
    key: 'config:rollback',
    category: 'configs',
    label: 'Откат к предыдущей версии',
    dangerous: true,
  },
  { key: 'player:view', category: 'players', label: 'Список игроков, ник, SteamID' },
  { key: 'player:view_ips', category: 'players', label: 'История IP' },
  {
    key: 'player:manage_alt_detection',
    category: 'players',
    label: 'Настраивать детект мультиаккаунтов (веса, пороги, игнор-лист IP)',
    dangerous: true,
  },
  {
    key: 'player:set_flags',
    category: 'players',
    label: 'Ставить и снимать метки игроков',
  },
  {
    key: 'mod:kick',
    category: 'moderation',
    label: 'Kick через UI',
    dangerous: true,
  },
  { key: 'mod:warn', category: 'moderation', label: 'Warn' },
  {
    key: 'mod:ban_temp',
    category: 'moderation',
    label: 'Temp ban',
    dangerous: true,
  },
  {
    key: 'mod:ban_perm',
    category: 'moderation',
    label: 'Permanent ban',
    dangerous: true,
  },
  { key: 'mod:unban', category: 'moderation', label: 'Unban' },
  {
    key: 'ban_source:view',
    category: 'moderation',
    label: 'Видеть источники внешних банов',
  },
  {
    key: 'message_template:manage',
    category: 'moderation',
    label: 'Управлять шаблонами сообщений',
  },
  {
    key: 'banlist:read',
    category: 'moderation',
    label: 'Читать публикуемый банлист (федерация)',
  },
  {
    key: 'admin_group:view',
    category: 'admin_groups',
    label: 'Видеть Admins.cfg',
  },
  {
    key: 'admin_group:edit',
    category: 'admin_groups',
    label: 'Редактировать Admins.cfg',
    dangerous: true,
  },
  { key: 'whitelist:view', category: 'whitelist', label: 'Видеть whitelist' },
  {
    key: 'whitelist:edit',
    category: 'whitelist',
    label: 'Управлять whitelist',
  },
  { key: 'host:view', category: 'host', label: 'Dashboard host info' },
  { key: 'host:metrics', category: 'host', label: 'Метрики (CPU/RAM/Disk/Net + история)' },
  {
    key: 'host:manage',
    category: 'host',
    label: 'Управление хост-демоном (restart bridge)',
    dangerous: true,
  },
  { key: 'audit:view', category: 'audit', label: 'Читать audit log' },
  { key: 'events:view', category: 'events', label: 'Game events log' },
  // Derived only while the role has combat_view; lets an API token carry that flag (#256).
  {
    key: 'combat:view',
    category: 'events',
    label: 'Боевые данные: убийства, тимкиллы, хронология матча',
  },
  { key: 'user:view', category: 'users', label: 'Список пользователей панели' },
  { key: 'user:manage_roles', category: 'users', label: 'Назначать роли', dangerous: true },
  { key: 'role:view', category: 'roles', label: 'Видеть роли' },
  { key: 'role:create', category: 'roles', label: 'Создавать роли' },
  { key: 'role:edit', category: 'roles', label: 'Редактировать роли' },
  { key: 'role:delete', category: 'roles', label: 'Удалять роли', dangerous: true },
  {
    key: 'backup:restore',
    category: 'backup',
    label: 'Restore из snapshot',
    dangerous: true,
    unimplemented: true,
  },
  // Derived for roles with can_manage_infrastructure; POST /me/tokens requires it.
  {
    key: 'api_token:create',
    category: 'api_tokens',
    label: 'Создавать API tokens',
    dangerous: true,
  },
  // No route revokes another player's token: DELETE /me/tokens/:id is
  // ownership-only, so this key gates nothing until an admin revoke exists.
  {
    key: 'api_token:revoke',
    category: 'api_tokens',
    label: 'Ревокать tokens',
    unimplemented: true,
  },
  {
    key: 'integration:manage',
    category: 'discord',
    label: 'Управлять интеграциями (Discord)',
    dangerous: true,
  },
  { key: 'trigger:view', category: 'triggers', label: 'Видеть авто-правила' },
  {
    key: 'trigger:edit',
    category: 'triggers',
    label: 'Редактировать авто-правила',
    dangerous: true,
  },
] as const satisfies readonly PermissionDef[];

export type PermissionKey = (typeof PERMISSIONS)[number]['key'];
export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key) as readonly PermissionKey[];

const PERMISSION_KEY_SET: ReadonlySet<string> = new Set(PERMISSION_KEYS);
export function isPermissionKey(x: string): x is PermissionKey {
  return PERMISSION_KEY_SET.has(x);
}

/**
 * What a role must hold, besides `panel_access`, for an explicit `role_permissions` row of the key
 * to take effect; every entry is required. Mirrors the flag gates of `apps/api/src/lib/rbac.ts`
 * (`apps/api/test/rbac-permission-requirements.test.ts` keeps the two equal), so the role editor
 * can tell which rows of an explicit-permissions role are inert. `trigger:edit` and
 * `message_template:manage` are absent: an explicit row grants them without any flag.
 */
export type PermissionRequirement =
  | {
      readonly flag:
        | 'can_view_ips'
        | 'combat_view'
        | 'can_assign_roles'
        | 'can_edit_roles'
        | 'can_manage_integrations'
        | 'can_manage_infrastructure';
    }
  | { readonly squad: 'kick' | 'ban' | 'chat' | 'changemap' | 'manageserver' | 'forceteamchange' };

const NEEDS_INFRASTRUCTURE = [{ flag: 'can_manage_infrastructure' }] as const;
const NEEDS_KICK = [{ squad: 'kick' }] as const;
const NEEDS_BAN = [{ squad: 'ban' }] as const;
const NEEDS_CHAT = [{ squad: 'chat' }] as const;
const NEEDS_CHANGEMAP = [{ squad: 'changemap' }] as const;
const NEEDS_MANAGESERVER = [{ squad: 'manageserver' }] as const;
const NEEDS_FORCETEAMCHANGE = [{ squad: 'forceteamchange' }] as const;

export const PERMISSION_REQUIREMENTS: Partial<
  Record<PermissionKey, readonly PermissionRequirement[]>
> = {
  'user:manage_roles': [{ flag: 'can_assign_roles' }],
  'role:create': [{ flag: 'can_edit_roles' }],
  'role:edit': [{ flag: 'can_edit_roles' }],
  'role:delete': [{ flag: 'can_edit_roles' }],
  'integration:manage': [{ flag: 'can_manage_integrations' }],
  'player:view_ips': [{ flag: 'can_view_ips' }],
  'combat:view': [{ flag: 'combat_view' }],
  'player:manage_alt_detection': [{ flag: 'can_view_ips' }, { flag: 'can_edit_roles' }],
  'mod:kick': NEEDS_KICK,
  'mod:warn': NEEDS_KICK,
  'mod:ban_temp': NEEDS_BAN,
  'mod:ban_perm': NEEDS_BAN,
  'mod:unban': NEEDS_BAN,
  'server:message': NEEDS_CHAT,
  'server:change_map': NEEDS_CHANGEMAP,
  'server:seeding_settings': NEEDS_MANAGESERVER,
  'server:rcon_pause': NEEDS_MANAGESERVER,
  'server:squad_actions': NEEDS_FORCETEAMCHANGE,
  'host:manage': NEEDS_INFRASTRUCTURE,
  'server:install': NEEDS_INFRASTRUCTURE,
  'server:delete': NEEDS_INFRASTRUCTURE,
  'server:force_stop': NEEDS_INFRASTRUCTURE,
  'server:update': NEEDS_INFRASTRUCTURE,
  'config:edit': NEEDS_INFRASTRUCTURE,
  'config:rollback': NEEDS_INFRASTRUCTURE,
  'admin_group:edit': NEEDS_INFRASTRUCTURE,
  'api_token:create': NEEDS_INFRASTRUCTURE,
  'backup:restore': NEEDS_INFRASTRUCTURE,
};
