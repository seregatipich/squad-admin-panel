'use client';

import {
  PERMISSION_CATEGORIES,
  PERMISSION_REQUIREMENTS,
  PERMISSIONS,
  type PermissionCategory,
  type PermissionDef,
  type PermissionKey,
  type PermissionRequirement,
} from '@squad/shared-config/permissions';
import { Checkbox, GroupedList, GroupedRow, Switch, WarningIcon } from '@/components/ui';
import { permissionLabel } from './permission-labels';

const CATEGORY_LABEL: Record<PermissionCategory, string> = {
  servers: 'Серверы',
  configs: 'Конфиги',
  players: 'Игроки',
  moderation: 'Модерация',
  admin_groups: 'Админ-группы',
  whitelist: 'Whitelist',
  host: 'Хост',
  audit: 'Аудит',
  events: 'События',
  users: 'Пользователи',
  roles: 'Роли',
  backup: 'Бэкапы',
  api_tokens: 'API-токены',
  discord: 'Discord',
  triggers: 'Авто-правила',
};

const FLAG_LABEL: Record<Extract<PermissionRequirement, { flag: string }>['flag'], string> = {
  can_view_ips: '«Видит историю IP»',
  combat_view: '«Видит боевые данные»',
  can_assign_roles: '«Может выдавать роли»',
  can_edit_roles: '«Может редактировать роли»',
  can_manage_integrations: '«Может управлять интеграциями»',
  can_manage_infrastructure: '«Может управлять инфраструктурой»',
};

/** The role fields {@link missingRequirements} reads. */
export interface RoleRequirementState {
  squad_permissions: readonly string[];
  can_view_ips: boolean;
  /** Read-only `roles.combat_view`: the panel has no switch for it. */
  combat_view: boolean;
  can_assign_roles: boolean;
  can_edit_roles: boolean;
  can_manage_integrations: boolean;
  can_manage_infrastructure: boolean;
}

/**
 * What the role still lacks before an explicit row of `key` takes effect.
 *
 * @returns Russian names of the missing flags and in-game (Squad) rights; empty when the row works.
 */
export function missingRequirements(role: RoleRequirementState, key: PermissionKey): string[] {
  const missing: string[] = [];
  for (const requirement of PERMISSION_REQUIREMENTS[key] ?? []) {
    if ('squad' in requirement) {
      if (!role.squad_permissions.includes(requirement.squad)) {
        missing.push(`право в игре ${requirement.squad}`);
      }
    } else if (!role[requirement.flag]) {
      missing.push(FLAG_LABEL[requirement.flag]);
    }
  }
  return missing;
}

const KEYS_BY_CATEGORY = PERMISSION_CATEGORIES.map((category) => ({
  category,
  permissions: (PERMISSIONS as readonly PermissionDef[]).filter(
    (permission) => permission.category === category && !permission.unimplemented,
  ),
})).filter((group) => group.permissions.length > 0);

/**
 * «Права в панели» of a role: the «Явный набор прав» switch and, when it is on, a checklist of the
 * catalogue keys. In explicit mode the role holds exactly the ticked keys (`role_permissions`);
 * a key whose flag or Squad permission the role lacks stays inert and is greyed out with the
 * reason, so a tick never promises more than the role gets.
 */
export function RolePanelPermissions({
  role,
  canEdit,
  onChange,
}: {
  role: RoleRequirementState & {
    panel_access: boolean;
    explicit_permissions: boolean;
    panel_permissions: readonly string[];
  };
  canEdit: boolean;
  onChange: (patch: { explicit_permissions?: boolean; panel_permissions?: string[] }) => void;
}) {
  const toggleKey = (key: string) => {
    if (!canEdit) return;
    const has = role.panel_permissions.includes(key);
    onChange({
      panel_permissions: has
        ? role.panel_permissions.filter((held) => held !== key)
        : [...role.panel_permissions, key],
    });
  };

  return (
    <GroupedList title="Права в панели" headingLevel={3}>
      <GroupedRow
        label="Явный набор прав"
        description="Роль получает только отмеченные ниже права, а не все, что открывает доступ к панели. Подходит для стажёров и наблюдателей."
        control={
          <Switch
            label="Явный набор прав"
            checked={role.explicit_permissions}
            disabled={!canEdit || !role.panel_access}
            onChange={(value) => onChange({ explicit_permissions: value })}
          />
        }
      />
      {role.explicit_permissions ? (
        <div className="space-y-4 px-4 py-3">
          {role.panel_permissions.length === 0 ? (
            <p className="text-xs text-warn-ink">
              Ничего не отмечено: роль откроет панель, но не пустит ни в один раздел.
            </p>
          ) : null}
          {KEYS_BY_CATEGORY.map(({ category, permissions }) => (
            <fieldset key={category} className="space-y-1">
              <legend className="mb-1 text-xs font-medium text-ink-2">
                {CATEGORY_LABEL[category]}
              </legend>
              <ul className="grid grid-cols-1 gap-1 md:grid-cols-2">
                {permissions.map((permission) => {
                  const key = permission.key as PermissionKey;
                  const missing = missingRequirements(role, key);
                  return (
                    <li key={permission.key}>
                      <Checkbox
                        checked={role.panel_permissions.includes(permission.key)}
                        disabled={!canEdit || missing.length > 0}
                        onChange={() => toggleKey(permission.key)}
                        label={
                          <span className="inline-flex flex-wrap items-center gap-1">
                            <span>{permissionLabel(permission)}</span>
                            {permission.dangerous ? (
                              <span className="inline-flex text-warn" title="Опасное право">
                                <WarningIcon className="size-3.5" />
                                <span className="sr-only">опасное право</span>
                              </span>
                            ) : null}
                            {missing.length > 0 ? (
                              <span className="text-2xs text-ink-3">
                                (нужно: {missing.join(', ')})
                              </span>
                            ) : null}
                          </span>
                        }
                      />
                    </li>
                  );
                })}
              </ul>
            </fieldset>
          ))}
        </div>
      ) : null}
    </GroupedList>
  );
}
