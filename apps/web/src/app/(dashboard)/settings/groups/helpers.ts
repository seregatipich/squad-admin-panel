import { PERMISSIONS } from '@squad/api-client';
import {
  type CreateRoleRequest,
  GAME_PERMISSIONS_MAX,
  type Permission,
  type PermissionArea,
  type PermissionView,
  ROLE_NAME_MAX,
  type RoleKind,
  type RoleView,
} from '@/lib/data/roles';

/** Highest rank the form accepts: Owner's own (a built-in role keeps it); the API refuses a custom one that is not below the caller's. */
export const MAX_RANK = 50;

/** Highest rank a custom staff role may take: below Owner (`core/permissions.rs`, `Rank::OWNER` = 50). */
export const MAX_CUSTOM_RANK = 49;

export interface RoleForm {
  name: string;
  kind: RoleKind;
  rank: string;
  permissions: ReadonlySet<string>;
  adminsCfgGroup: string;
  /** Space or comma separated `[a-z_]+` codes. */
  gamePermissions: string;
}

export const EMPTY_ROLE_FORM: RoleForm = {
  name: '',
  kind: 'staff',
  rank: '',
  permissions: new Set(),
  adminsCfgGroup: '',
  gamePermissions: '',
};

export function formFromRole(role: RoleView): RoleForm {
  return {
    name: role.name,
    kind: role.kind,
    rank: role.rank === null ? '' : String(role.rank),
    permissions: new Set(role.permissions),
    adminsCfgGroup: role.admins_cfg_group ?? '',
    gamePermissions: role.game_permissions.join(' '),
  };
}

const ADMINS_CFG_GROUP = /^[A-Za-z0-9_]+$/;
const GAME_PERMISSION = /^[a-z_]+$/;

export function splitGamePermissions(text: string): string[] {
  return text.split(/[\s,]+/).filter(Boolean);
}

export type RoleRequestResult =
  | { ok: true; body: CreateRoleRequest }
  | { ok: false; error: string };

/** The `POST /roles` / `PUT /roles/{id}` body for the form, or the first problem in Russian. */
export function requestFromForm(form: RoleForm): RoleRequestResult {
  const name = form.name.trim();
  if (!name || [...name].length > ROLE_NAME_MAX) {
    return { ok: false, error: `Название — от 1 до ${ROLE_NAME_MAX} символов.` };
  }
  let rank: number | null = null;
  if (form.kind === 'staff') {
    rank = Number(form.rank);
    if (form.rank.trim() === '' || !Number.isInteger(rank) || rank < 1 || rank > MAX_RANK) {
      return {
        ok: false,
        error: `Ранг — целое число от 1 до ${MAX_RANK}; новая роль — ниже вашего собственного.`,
      };
    }
  }
  const group = form.adminsCfgGroup.trim();
  if (group && !ADMINS_CFG_GROUP.test(group)) {
    return { ok: false, error: 'Группа Admins.cfg: только латиница, цифры и «_».' };
  }
  const game = splitGamePermissions(form.gamePermissions);
  if (game.length > GAME_PERMISSIONS_MAX || !game.every((code) => GAME_PERMISSION.test(code))) {
    return {
      ok: false,
      error: `Игровые права — до ${GAME_PERMISSIONS_MAX} кодов из строчных латинских букв и «_».`,
    };
  }
  const known = new Set<string>(PERMISSIONS);
  const permissions =
    form.kind === 'staff'
      ? [...form.permissions].filter((code): code is Permission => known.has(code))
      : [];
  return {
    ok: true,
    body: {
      name,
      kind: form.kind,
      rank,
      permissions,
      admins_cfg_group: group || null,
      game_permissions: game,
    },
  };
}

const AREA_ORDER: readonly PermissionArea[] = ['server_or_global', 'server', 'global'];

export const AREA_TITLES: Record<PermissionArea, string> = {
  server_or_global: 'На сервере или глобально',
  server: 'На сервере',
  global: 'Только глобально',
};

/** The catalog grouped by where a permission can be held, in catalog order inside a group. */
export function groupByArea(
  catalog: readonly PermissionView[],
): Array<{ area: PermissionArea; items: PermissionView[] }> {
  return AREA_ORDER.map((area) => ({
    area,
    items: catalog.filter((entry) => entry.area === area),
  })).filter((group) => group.items.length > 0);
}

/** Messages for the machine codes of the role routes (`roles/service.rs`). */
export const ROLE_ERRORS: Record<string, string> = {
  role_name_taken: 'Роль с таким названием уже есть.',
  role_rank_taken: 'Роль с таким рангом уже есть.',
  builtin_role: 'Встроенную роль нельзя переименовать или удалить.',
  unknown_role: 'Роль не найдена.',
  not_found: 'Роль не найдена.',
  reauth_required: 'Для этого действия нужен свежий вход через Steam.',
};
