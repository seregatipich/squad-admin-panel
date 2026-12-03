/**
 * Roles domain: the role definitions, their members and the permission catalog. DTOs are hand-written
 * from `crates/panel/src/features/roles/types.rs` (garnison-backend), routes in `roles/routes.rs:40`.
 * Shared by `/settings/groups` and by any screen that lists staff or assigns roles.
 */
import {
  type AssignmentView,
  collectPages,
  type Permission,
  type RoleKind,
} from '@squad/api-client';
import type { Page } from './dto';
import { type CallOptions, getJson, sendEmpty, sendJson } from './transport';

export type { AssignmentView, Permission, RoleKind };

/** Largest `limit` of the role routes (`roles/service.rs`, `MAX_PAGE`). */
export const ROLES_MAX_LIMIT = 200;
/** Limits of `roles/service.rs:25-31`. */
export const ROLE_NAME_MAX = 64;
export const GAME_PERMISSIONS_MAX = 32;
export const BULK_MAX = 500;
export const COMMENT_MAX = 500;

/** `PermissionArea` — `core/permissions.rs:15`: where a permission can be held. */
export type PermissionArea = 'global' | 'server' | 'server_or_global';

/** One entry of `GET /permissions` — `PermissionView`, `roles/types.rs:12`. */
export interface PermissionView {
  permission: Permission;
  area: PermissionArea;
  /** Needs a fresh cookie session; never available to API tokens. */
  dangerous: boolean;
  /** Rank of the lowest built-in role holding it by default. */
  default_min_rank: number;
}

/** `RoleView` — `roles/types.rs:37`. */
export interface RoleView {
  id: number;
  name: string;
  kind: RoleKind;
  /** Rank of a staff role. */
  rank: number | null;
  /** Panel permissions (staff roles only); codes a newer backend adds stay plain strings. */
  permissions: string[];
  /** Group written to `Admins.cfg`. */
  admins_cfg_group: string | null;
  /** Game permissions of the group. */
  game_permissions: string[];
  /** Seeded by the panel; cannot be deleted or renamed. */
  builtin: boolean;
  created_by_player_id: number | null;
  created_at: string;
  updated_at: string;
}

/** `GET /roles/{id}` — `RoleDetailView`, `roles/types.rs:64`: the role plus its active member count. */
export interface RoleDetailView extends RoleView {
  active_members: number;
}

/** Body of `POST /roles` — `CreateRoleRequest`, `roles/types.rs:75` (`deny_unknown_fields`). */
export interface CreateRoleRequest {
  /** 1 to {@link ROLE_NAME_MAX} characters. */
  name: string;
  kind: RoleKind;
  /** Rank of a staff role, below the caller's and below Owner. */
  rank?: number | null;
  /** Must be empty for special roles. */
  permissions?: Permission[];
  /** `[A-Za-z0-9_]+`. */
  admins_cfg_group?: string | null;
  /** `[a-z_]+`, at most {@link GAME_PERMISSIONS_MAX}. */
  game_permissions?: string[];
}

/** Body of `PUT /roles/{id}` — `UpdateRoleRequest`, `roles/types.rs:98`; `kind` cannot change. */
export type UpdateRoleRequest = Omit<CreateRoleRequest, 'kind'>;

/** One member of an export or import — `MemberRecord`, `roles/types.rs:183`. */
export interface MemberRecord {
  steam_id?: string | null;
  eos_id?: string | null;
  /** `null` for global. */
  server_id?: string | null;
  expires_at?: string | null;
  comment?: string | null;
}

/** `GET /roles/{id}/members/export` — `MembersExport`, `roles/types.rs:203`. */
export interface MembersExport {
  role_id: number;
  role_name: string;
  members: MemberRecord[];
}

/** An item a bulk operation did not apply — `Skipped`, `roles/types.rs:230`. */
export interface BulkSkipped {
  /** Index in `members` (import) or the assignment id (bulk delete). */
  item: number;
  /** `own_role`, `insufficient_rank`, `already_assigned`, `staff_role_exists`, `invalid_player`, … */
  code: string;
}

/** Result of an import or bulk delete — `BulkResult`, `roles/types.rs:241`. */
export interface BulkResult {
  applied: number;
  skipped: BulkSkipped[];
}

/** Body of `POST /players/{id}/roles` — `AssignRoleRequest`, `roles/types.rs:155`. */
export interface AssignRoleRequest {
  role_id: number;
  /** Absent or `null` for a global assignment. */
  server_id?: string | null;
  /** In the future. */
  expires_at?: string | null;
  /** At most {@link COMMENT_MAX} characters. */
  comment?: string | null;
}

export const isStaffRole = (role: Pick<RoleView, 'kind'>): boolean => role.kind === 'staff';

/** `GET /permissions` — the whole catalog (`roles:read`, `roles/routes.rs:49`). */
export async function listPermissionCatalog(options?: CallOptions): Promise<PermissionView[]> {
  const page = await getJson<Page<PermissionView>>('/permissions', undefined, options);
  return [...page.items];
}

/** `GET /roles` — every role definition, paged by id (`roles:read`). */
export function listRoles(options?: CallOptions): Promise<RoleView[]> {
  return collectPages<RoleView>({
    fetchPage: (cursor) =>
      getJson<Page<RoleView>>('/roles', { cursor, limit: ROLES_MAX_LIMIT }, options),
    maxPages: 3,
  });
}

/** `GET /roles/{id}` (`roles:read`). */
export function getRole(id: number, options?: CallOptions): Promise<RoleDetailView> {
  return getJson<RoleDetailView>(`/roles/${id}`, undefined, options);
}

/** `POST /roles` (`roles:manage`, dangerous: needs a fresh session; audited `roles.create`; `201`). */
export function createRole(body: CreateRoleRequest): Promise<RoleView> {
  return sendJson<RoleView>('POST', '/roles', body);
}

/**
 * `PUT /roles/{id}` replaces the changeable columns (`roles:manage`, `roles.update`).
 * `409 builtin_role | role_name_taken | role_rank_taken`.
 */
export function updateRole(id: number, body: UpdateRoleRequest): Promise<RoleView> {
  return sendJson<RoleView>('PUT', `/roles/${id}`, body);
}

/** `DELETE /roles/{id}` — a custom role and its assignments (`roles:manage`, `roles.delete`; `204`). */
export function deleteRole(id: number): Promise<void> {
  return sendEmpty('DELETE', `/roles/${id}`);
}

/** One page of `GET /roles/{id}/members` (`roles:read`): assignments of the role, cursor-paged. */
export function listRoleMembers(
  roleId: number,
  query: { cursor?: string | null; limit?: number } = {},
  options?: CallOptions,
): Promise<Page<AssignmentView>> {
  return getJson<Page<AssignmentView>>(
    `/roles/${roleId}/members`,
    { cursor: query.cursor, limit: query.limit },
    options,
  );
}

/** `GET /roles/{id}/members/export` — active members in the import format (`roles:read`). */
export function exportRoleMembers(roleId: number, options?: CallOptions): Promise<MembersExport> {
  return getJson<MembersExport>(`/roles/${roleId}/members/export`, undefined, options);
}

/** `POST /roles/{id}/members/import` — at most {@link BULK_MAX} members (`roles:manage`, `roles.members_import`). */
export function importRoleMembers(roleId: number, members: MemberRecord[]): Promise<BulkResult> {
  return sendJson<BulkResult>('POST', `/roles/${roleId}/members/import`, { members });
}

/** `POST /roles/{id}/members/bulk-delete` — at most {@link BULK_MAX} assignments (`roles:manage`). */
export function bulkDeleteRoleMembers(
  roleId: number,
  assignmentIds: number[],
): Promise<BulkResult> {
  return sendJson<BulkResult>('POST', `/roles/${roleId}/members/bulk-delete`, {
    assignment_ids: assignmentIds,
  });
}

/** `GET /staff` — active staff assignments, one page (`roles:read`). */
export function listStaff(
  query: { serverId?: string; cursor?: string | null; limit?: number } = {},
  options?: CallOptions,
): Promise<Page<AssignmentView>> {
  return getJson<Page<AssignmentView>>(
    '/staff',
    { server_id: query.serverId, cursor: query.cursor, limit: query.limit },
    options,
  );
}

/** `GET /players/{id}/roles` — role assignments of a player (`roles:read`). */
export function listPlayerRoles(
  playerId: number,
  options?: CallOptions,
): Promise<AssignmentView[]> {
  return collectPages<AssignmentView>({
    fetchPage: (cursor) =>
      getJson<Page<AssignmentView>>(
        `/players/${playerId}/roles`,
        { cursor, limit: ROLES_MAX_LIMIT },
        options,
      ),
    maxPages: 3,
  });
}

/** `POST /players/{id}/roles` (`roles:assign`, audited `roles.assign`). */
export function assignRole(playerId: number, body: AssignRoleRequest): Promise<AssignmentView> {
  return sendJson<AssignmentView>('POST', `/players/${playerId}/roles`, body);
}

/** `DELETE /players/{id}/roles/{assignmentId}` (`roles:assign`, audited `roles.unassign`). */
export function unassignRole(playerId: number, assignmentId: number): Promise<void> {
  return sendEmpty('DELETE', `/players/${playerId}/roles/${assignmentId}`);
}

/** Russian names of the 44 permission codes, for pickers and badges; unknown codes show as the code. */
export const PERMISSION_NAMES: Readonly<Record<string, string>> = {
  'api_token:create': 'Свои API-токены',
  'service_accounts:manage': 'Сервисные аккаунты',
  'roles:read': 'Просмотр ролей и состава персонала',
  'roles:assign': 'Выдача и снятие ролей ниже своего ранга',
  'roles:manage': 'Создание и правка определений ролей',
  'servers:read': 'Просмотр серверов, состояния, логов и конфигов',
  'servers:control': 'Запуск, остановка, перезапуск, расписание',
  'servers:config': 'Правка конфигов, модов, Server.cfg',
  'servers:manage': 'Создание, удаление серверов, лицензия, сборки',
  'players:read': 'Профили игроков, досье, присутствие',
  'players:view_ip': 'IP-адреса игроков и GeoIP',
  'players:erase': 'Стирание персональных данных игрока',
  'moderation:command': 'Предупреждения, кики, сообщения, команды отрядов',
  'moderation:map': 'Смена карты, завершение и рестарт матча',
  'moderation:bulk': 'Массовые действия модерации',
  'moderation:revert': 'Откат действия модерации',
  'bans:read': 'Просмотр банов, правил наказаний, внешних списков',
  'bans:write': 'Выдача, правка и снятие банов',
  'bans:rules_manage': 'Правила наказаний, имён, IP, внешние источники, флаги чата',
  'alts:read': 'Кандидаты в альты и связи игроков',
  'alts:manage': 'Подтверждение связей, игнорируемые IP, настройки оценки',
  'marks:read': 'Просмотр меток и подозреваемых',
  'marks:write': 'Добавление и снятие меток',
  'marks:types_manage': 'Типы меток',
  'notes:read': 'Просмотр и экспорт заметок',
  'notes:write': 'Свои заметки',
  'reports:read': 'Просмотр жалоб',
  'reports:manage': 'Обработка жалоб и вердикты',
  'media:read': 'Просмотр и скачивание записей',
  'media:write': 'Загрузка записей, таймкоды, токены загрузки',
  'whitelist:manage': 'Заявки и состав whitelist',
  'history:read': 'Журнал событий и подписка',
  'history:view_ip': 'IP в журнале событий',
  'history:export': 'Экспорт журнала событий',
  'matches:read': 'Матчи, лидерборды, каталоги',
  'stats:manage': 'Сезоны и каталоги техники и оружия',
  'clans:read': 'Просмотр кланов',
  'clans:manage': 'Управление кланами и приоритетом',
  'automation:manage': 'Правила автоматизации',
  'alerts:read': 'Просмотр алертов',
  'alerts:manage': 'Правила алертов',
  'integrations:manage': 'Discord и GeoIP',
  'ops:read': 'Задачи, проекции, метрики, архив, аудит',
  'ops:manage': 'Пересборка проекций',
};

export function permissionName(code: string): string {
  return PERMISSION_NAMES[code] ?? code;
}
