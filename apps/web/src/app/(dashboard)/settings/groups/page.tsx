'use client';

import { buildManagedSegmentBody } from '@squad/shared-config/admins-config';
import { isRoleColor, type RoleColor, roleColorToHex } from '@squad/shared-config/role-colors';
import {
  SQUAD_PERMISSIONS,
  type SquadPermissionDef,
  type SquadPermissionKey,
} from '@squad/shared-config/squad-permissions';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { RoleColorDot } from '@/components/RoleColorDot';
import { RoleName } from '@/components/RoleIcon';
import {
  AlertDialog,
  Badge,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  EmptyState,
  FieldRow,
  GroupedList,
  GroupedRow,
  IconButton,
  InlineBanner,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  TextInput,
  TrashIcon,
  WarningIcon,
} from '@/components/ui';
import { ApiError, apiFetch, apiSend } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

const SAVE_DEBOUNCE_MS = 500;

interface RoleRow {
  id: string;
  name: string;
  color: string;
  description: string | null;
  is_system_role: boolean;
  panel_access: boolean;
  can_view_ips: boolean;
  can_assign_roles: boolean;
  can_edit_roles: boolean;
  can_manage_ban_sources: boolean;
  can_manage_clans: boolean;
  can_manage_economy: boolean;
  can_manage_infrastructure: boolean;
  can_manage_issues: boolean;
  can_manage_integrations: boolean;
  can_manage_media: boolean;
  can_handle_reports: boolean;
  squad_permissions: SquadPermissionKey[];
  assigned_users_count: number;
  /**
   * Отпечаток состояния роли от API: уходит в `expected_etag` при сохранении,
   * чтобы чужая правка не затёрлась молча (#157). Старый API его не отдаёт.
   */
  etag?: string;
}

interface Me {
  permissions: string[];
}

/** Флаги доступа роли в панели. `panel_access` — ворота ко всем остальным. */
type FlagKey =
  | 'panel_access'
  | 'can_view_ips'
  | 'can_assign_roles'
  | 'can_edit_roles'
  | 'can_manage_ban_sources'
  | 'can_manage_clans'
  | 'can_manage_economy'
  | 'can_manage_infrastructure'
  | 'can_manage_issues'
  | 'can_manage_integrations'
  | 'can_manage_media'
  | 'can_handle_reports';

const ACCESS_FLAGS: ReadonlyArray<{ key: FlagKey; label: string; description?: string }> = [
  {
    key: 'panel_access',
    label: 'Доступ к панели',
    description: 'Без него остальные флаги ничего не дают и выключаются вместе с ним.',
  },
  { key: 'can_view_ips', label: 'Видит историю IP' },
  { key: 'can_assign_roles', label: 'Может выдавать роли' },
  { key: 'can_edit_roles', label: 'Может редактировать роли' },
  { key: 'can_manage_ban_sources', label: 'Может управлять источниками банов' },
  { key: 'can_manage_clans', label: 'Может управлять кланами' },
  { key: 'can_manage_economy', label: 'Может управлять экономикой' },
  {
    key: 'can_manage_infrastructure',
    label: 'Может управлять инфраструктурой',
    description:
      'Установка, удаление, обновление и force-stop серверов, хост-демон, правка конфигов и Admins.cfg, выпуск API-токенов.',
  },
  { key: 'can_manage_issues', label: 'Может управлять обращениями (issues)' },
  { key: 'can_manage_integrations', label: 'Может управлять интеграциями' },
  {
    key: 'can_manage_media',
    label: 'Может управлять медиа',
    description: 'Чужие записи и ссылки на них, публикации и настройки публикации медиа.',
  },
  { key: 'can_handle_reports', label: 'Может обрабатывать жалобы' },
];

/** Флаги, которые без `panel_access` ничего не дают и выключаются вместе с ним. */
const PANEL_DEPENDENT_FLAGS = ACCESS_FLAGS.map((flag) => flag.key).filter(
  (key) => key !== 'panel_access',
);

function chunk<T>(arr: readonly T[], cols: number): T[][] {
  const perCol = Math.ceil(arr.length / cols);
  const out: T[][] = Array.from({ length: cols }, () => []);
  arr.forEach((item, idx) => {
    const c = Math.floor(idx / perCol);
    if (c < cols) out[c]?.push(item);
  });
  return out;
}

export default function GroupsPage() {
  const [rows, setRows] = useState<RoleRow[] | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [savingByRole, setSavingByRole] = useState<Record<string, boolean>>({});
  const [presetRoleId, setPresetRoleId] = useState('');
  const [pendingDelete, setPendingDelete] = useState<RoleRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Последний известный etag каждой роли: из списка и из ответа на PUT.
  const etagByRole = useRef<Record<string, string | undefined>>({});
  // Сохранения одной роли идут строго по очереди: каждое ждёт etag,
  // который вернёт предыдущее, иначе вторая правка споткнулась бы о первую.
  const saveQueueByRole = useRef<Record<string, Promise<void>>>({});
  // Растёт при конфликте: правки, сделанные до перезагрузки роли, отбрасываются.
  const conflictGenerationByRole = useRef<Record<string, number>>({});

  const refresh = useCallback(async () => {
    const [rolesResult, meResult] = await Promise.allSettled([
      apiFetch<RoleRow[]>('/api/v1/roles'),
      apiFetch<Me>('/api/v1/me'),
    ]);
    // A transport failure of either read voids the whole load, as before; an
    // error status only fails its own half.
    const transportFailure = [rolesResult, meResult].some(
      (result) => result.status === 'rejected' && !(result.reason instanceof ApiError),
    );
    if (transportFailure) {
      setGlobalErr('Не удалось загрузить список ролей: ошибка сети.');
      return;
    }
    let loadErr: string | null = null;
    if (rolesResult.status === 'fulfilled') {
      for (const role of rolesResult.value) etagByRole.current[role.id] = role.etag;
      setRows(rolesResult.value);
    } else {
      loadErr = `Не удалось загрузить список ролей: ${(rolesResult.reason as ApiError).status}`;
    }
    if (meResult.status === 'fulfilled') {
      setMe(meResult.value);
    } else {
      loadErr ??= `Не удалось загрузить данные пользователя: ${(meResult.reason as ApiError).status}`;
    }
    setGlobalErr(loadErr);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canEdit = me?.permissions.includes('role:edit') ?? false;
  const canCreate = me?.permissions.includes('role:create') ?? false;
  const canDelete = me?.permissions.includes('role:delete') ?? false;

  function applyLocalUpdate(roleId: string, patch: Partial<RoleRow>) {
    setRows((prev) => (prev ? prev.map((r) => (r.id === roleId ? { ...r, ...patch } : r)) : prev));
  }

  /**
   * Ставит правку роли в очередь её сохранений. Правка, сделанная до того,
   * как конфликт перезагрузил роль, не отправляется: она считалась от
   * устаревшего состояния и затёрла бы чужое изменение.
   */
  function saveRolePatch(role: RoleRow, patch: Partial<RoleRow>): Promise<void> {
    const generation = conflictGenerationByRole.current[role.id] ?? 0;
    const previous = saveQueueByRole.current[role.id] ?? Promise.resolve();
    const next = previous.then(async () => {
      if ((conflictGenerationByRole.current[role.id] ?? 0) !== generation) return;
      await sendRolePatch(role, patch);
    });
    saveQueueByRole.current[role.id] = next;
    return next;
  }

  /** Роль изменилась на сервере после загрузки: показываем свежую версию. */
  function applyConflict(role: RoleRow, fresh: RoleRow | null | undefined) {
    conflictGenerationByRole.current[role.id] =
      (conflictGenerationByRole.current[role.id] ?? 0) + 1;
    setGlobalErr(
      `Роль «${role.name}» уже изменил кто-то другой. Загружена актуальная версия — повторите изменение.`,
    );
    if (!fresh) {
      void refresh();
      return;
    }
    etagByRole.current[role.id] = fresh.etag;
    setRows((prev) => (prev ? prev.map((r) => (r.id === role.id ? fresh : r)) : prev));
  }

  async function sendRolePatch(role: RoleRow, patch: Partial<RoleRow>) {
    setSavingByRole((p) => ({ ...p, [role.id]: true }));
    setGlobalErr(null);
    try {
      const body: Record<string, unknown> = {};
      if (patch.name !== undefined) body.name = patch.name;
      if (patch.color !== undefined) body.color = patch.color;
      if (patch.panel_access !== undefined) body.panel_access = patch.panel_access;
      if (patch.can_view_ips !== undefined) body.can_view_ips = patch.can_view_ips;
      if (patch.can_assign_roles !== undefined) body.can_assign_roles = patch.can_assign_roles;
      if (patch.can_edit_roles !== undefined) body.can_edit_roles = patch.can_edit_roles;
      if (patch.can_manage_ban_sources !== undefined)
        body.can_manage_ban_sources = patch.can_manage_ban_sources;
      if (patch.can_manage_clans !== undefined) body.can_manage_clans = patch.can_manage_clans;
      if (patch.can_manage_economy !== undefined)
        body.can_manage_economy = patch.can_manage_economy;
      if (patch.can_manage_infrastructure !== undefined)
        body.can_manage_infrastructure = patch.can_manage_infrastructure;
      if (patch.can_manage_issues !== undefined) body.can_manage_issues = patch.can_manage_issues;
      if (patch.can_manage_integrations !== undefined)
        body.can_manage_integrations = patch.can_manage_integrations;
      if (patch.can_manage_media !== undefined) body.can_manage_media = patch.can_manage_media;
      if (patch.can_handle_reports !== undefined)
        body.can_handle_reports = patch.can_handle_reports;
      if (patch.squad_permissions !== undefined) body.squad_permissions = patch.squad_permissions;
      const expectedEtag = etagByRole.current[role.id];
      if (expectedEtag !== undefined) body.expected_etag = expectedEtag;
      let fresh: RoleRow;
      try {
        fresh = await apiFetch<RoleRow>(`/api/v1/roles/${role.id}`, { method: 'PUT', json: body });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        if (e.status === 409 && e.codeOrStatus() === 'role_changed') {
          applyConflict(role, e.jsonBody<{ role?: RoleRow | null }>()?.role);
          return;
        }
        setGlobalErr(`Ошибка сохранения роли «${role.name}»: ${e.codeOrStatus()}`);
        await refresh();
        return;
      }
      etagByRole.current[role.id] = fresh.etag;
      setRows((prev) =>
        prev
          ? prev.map((r) => {
              if (r.id !== role.id) return r;
              // Only accept the server's value for a field sent in this
              // request if nothing has changed it locally since the request
              // was sent (i.e. it still equals what we asked the server to
              // set). Otherwise a newer, still-unsent local edit (applied by
              // `onLocal` while this request — or an even older, now-stale
              // one — was in flight) would be silently discarded (#694).
              const merged = { ...r };
              for (const key of Object.keys(patch) as (keyof RoleRow)[]) {
                if (JSON.stringify(r[key]) === JSON.stringify(patch[key])) {
                  (merged as Record<string, unknown>)[key] = fresh[key];
                }
              }
              return merged;
            })
          : prev,
      );
    } catch (err) {
      setGlobalErr(`Ошибка сети: ${describeLoadError(err)}`);
      await refresh();
    } finally {
      setSavingByRole((p) => ({ ...p, [role.id]: false }));
    }
  }

  async function createRole() {
    setGlobalErr(null);
    const preset = presetRoleId ? rows?.find((r) => r.id === presetRoleId) : undefined;
    const body = {
      name: 'Новая роль',
      color: '#737373',
      squad_permissions: preset ? [...preset.squad_permissions] : [],
      panel_access: false,
      can_view_ips: false,
      can_assign_roles: false,
      can_edit_roles: false,
      can_manage_ban_sources: false,
      can_manage_clans: false,
      can_manage_economy: false,
      can_manage_infrastructure: false,
      can_manage_issues: false,
      can_manage_integrations: false,
      can_manage_media: false,
      can_handle_reports: false,
    };
    let attempt = 0;
    while (attempt < 5) {
      const trial = attempt === 0 ? body : { ...body, name: `Новая роль ${attempt + 1}` };
      try {
        await apiSend('/api/v1/roles', { method: 'POST', json: trial });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        if (e.status === 409) {
          attempt += 1;
          continue;
        }
        setGlobalErr(`Ошибка создания: ${e.codeOrStatus()}`);
        return;
      }
      await refresh();
      return;
    }
    setGlobalErr('Не удалось придумать уникальное имя — переименуйте существующие роли.');
  }

  async function removeRole(role: RoleRow) {
    if (!canDelete) return;
    setDeleting(true);
    setGlobalErr(null);
    try {
      try {
        await apiSend(`/api/v1/roles/${role.id}`, { method: 'DELETE' });
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        setGlobalErr(`Ошибка удаления: ${e.codeOrStatus()}`);
        return;
      }
      await refresh();
    } finally {
      setDeleting(false);
      setPendingDelete(null);
    }
  }

  return (
    <>
      <PageHeader
        title="Группы и роли"
        subtitle={
          <>
            Inline-редактор ролей и прав. Изменения сразу синхронизируются с Admins.cfg на всех
            серверах.{' '}
            <a
              className="text-accent no-underline hover:brightness-110"
              href="https://squad.fandom.com/wiki/Server_Administration"
              target="_blank"
              rel="noreferrer"
            >
              Больше информации по правам
            </a>
            .
          </>
        }
        actions={
          canCreate ? (
            <>
              <Select
                aria-label="Скопировать права из роли"
                value={presetRoleId}
                onChange={(e) => setPresetRoleId(e.target.value)}
                className="w-64"
              >
                <option value="">Без пресета (пустая)</option>
                {(rows ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    Скопировать права из «{r.name}»
                  </option>
                ))}
              </Select>
              <Button variant="primary" onClick={() => void createRole()}>
                Создать роль
              </Button>
            </>
          ) : null
        }
      />

      {globalErr ? (
        <InlineBanner
          tone="crit"
          title={globalErr}
          onDismiss={() => setGlobalErr(null)}
          dismissLabel="Скрыть сообщение"
          action={
            !rows || !me ? (
              <Button size="sm" onClick={() => void refresh()}>
                Повторить
              </Button>
            ) : undefined
          }
        />
      ) : null}

      {!rows || !me ? (
        <Skeleton variant="card" count={3} label="Загрузка списка ролей" />
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState
            title="Ролей пока нет"
            description="Создайте первую роль, чтобы выдавать доступ к панели и права на серверах."
          />
        </Card>
      ) : (
        rows.map((role) => (
          <RoleCard
            key={role.id}
            role={role}
            canEdit={canEdit && !(role.is_system_role && role.name === 'Owner')}
            canDelete={canDelete && !(role.is_system_role && role.name === 'Owner')}
            saving={!!savingByRole[role.id]}
            onLocal={(patch) => applyLocalUpdate(role.id, patch)}
            onSave={(patch) => saveRolePatch(role, patch)}
            onDelete={() => setPendingDelete(role)}
          />
        ))
      )}

      {/* Единственное необратимо разрушающее действие раздела: роль исчезает
          вместе с назначениями, и Admins.cfg переписывается на всех серверах.
          Поэтому и критический тон, и ввод имени роли — набрать его случайно
          нельзя (дизайн-система, §5). */}
      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => {
          if (deleting) return;
          setPendingDelete(null);
        }}
        title="Удалить роль"
        body={
          pendingDelete
            ? `Роль «${pendingDelete.name}» будет удалена. Её потеряют ${pendingDelete.assigned_users_count} пользователей, и Admins.cfg пересинхронизируется на всех серверах. Восстановить роль нельзя.`
            : ''
        }
        confirmLabel="Удалить роль"
        cancelLabel="Отмена"
        tone="destructive"
        busy={deleting}
        challenge={
          pendingDelete
            ? {
                expected: pendingDelete.name,
                label: 'Введите имя роли, чтобы подтвердить',
                hint: `Ожидается: ${pendingDelete.name}`,
              }
            : undefined
        }
        onConfirm={() => {
          if (pendingDelete) void removeRole(pendingDelete);
        }}
      />
    </>
  );
}

function RoleCard({
  role,
  canEdit,
  canDelete,
  saving,
  onLocal,
  onSave,
  onDelete,
}: {
  role: RoleRow;
  canEdit: boolean;
  canDelete: boolean;
  saving: boolean;
  onLocal: (patch: Partial<RoleRow>) => void;
  onSave: (patch: Partial<RoleRow>) => void;
  onDelete: () => void;
}) {
  const uid = useId();
  const colorInputId = `${uid}-color`;
  const debouncerRef = useRef<{
    patch: Partial<RoleRow>;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const debounce = useCallback(
    (patch: Partial<RoleRow>) => {
      const next = { ...(debouncerRef.current?.patch ?? {}), ...patch };
      if (debouncerRef.current?.timer) clearTimeout(debouncerRef.current.timer);
      const timer = setTimeout(() => {
        debouncerRef.current = null;
        onSave(next);
      }, SAVE_DEBOUNCE_MS);
      debouncerRef.current = { patch: next, timer };
    },
    [onSave],
  );

  const [permFilter, setPermFilter] = useState('');
  const permGrid = useMemo(() => {
    const q = permFilter.trim().toLowerCase();
    const all = SQUAD_PERMISSIONS as readonly SquadPermissionDef[];
    const filtered = q
      ? all.filter(
          (p) =>
            p.key.toLowerCase().includes(q) ||
            p.label.toLowerCase().includes(q) ||
            p.description.toLowerCase().includes(q),
        )
      : all;
    return { filtered, columns: chunk(filtered, 3) };
  }, [permFilter]);

  const togglePerm = (key: SquadPermissionKey) => {
    if (!canEdit) return;
    const has = role.squad_permissions.includes(key);
    const next = has
      ? role.squad_permissions.filter((k) => k !== key)
      : [...role.squad_permissions, key];
    onLocal({ squad_permissions: next });
    debounce({ squad_permissions: next });
  };

  const setFlag = (key: FlagKey, value: boolean) => {
    if (!canEdit) return;
    const patch: Partial<RoleRow> = { [key]: value } as Partial<RoleRow>;
    if (key === 'panel_access' && !value) {
      for (const dependent of PANEL_DEPENDENT_FLAGS) patch[dependent] = false;
    }
    onLocal(patch);
    debounce(patch);
  };

  const setName = (name: string) => {
    if (!canEdit) return;
    onLocal({ name });
    if (!name.trim() || name.length > 64) {
      // Invalid intermediate value — the server would reject it (400/409),
      // which would bounce back through refresh() mid-edit. Show it locally
      // only; persisting happens once the name is valid again.
      return;
    }
    debounce({ name });
  };

  const setColor = (color: string) => {
    if (!canEdit) return;
    if (!isRoleColor(color)) {
      // intermediate keystroke (e.g. user is typing a hex value) — show
      // it locally without persisting.
      onLocal({ color });
      return;
    }
    onLocal({ color });
    debounce({ color });
  };

  const isOwner = role.is_system_role && role.name === 'Owner';

  return (
    <Card as="section" padding="none">
      <CardHeader
        title={
          <span className="inline-flex items-center gap-2">
            <RoleColorDot color={role.color as RoleColor | string} />
            <RoleName name={role.name} color={role.color as RoleColor | string} />
          </span>
        }
        actions={
          <>
            {saving ? <span className="text-xs text-ink-3">Сохраняем…</span> : null}
            {isOwner ? <Badge>Системная</Badge> : null}
            <ButtonLink href={`/settings/groups/${role.id}/members`} size="sm">
              Участники ({role.assigned_users_count})
            </ButtonLink>
            {canDelete ? (
              <IconButton
                icon={<TrashIcon />}
                label="Удалить роль"
                tone="destructive"
                onClick={onDelete}
              />
            ) : null}
          </>
        }
      />

      <CardBody className="space-y-6">
        {isOwner ? (
          <InlineBanner
            tone="warn"
            title="Системная роль"
            description={`Имя, цвет и права нельзя редактировать через интерфейс — Owner всегда имеет все ${ACCESS_FLAGS.length} флагов доступа и все ${SQUAD_PERMISSIONS.length} Squad permissions.`}
          />
        ) : null}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <FieldRow label="Название">
            <TextInput
              value={role.name}
              disabled={!canEdit}
              onChange={(e) => setName(e.target.value)}
            />
          </FieldRow>
          {/* Образец цвета — нативный `<input type="color">`: примитива под него
              в дизайн-системе нет, а `TextInput` растянул бы его во всю строку. */}
          <div className="flex flex-col gap-1">
            <label htmlFor={colorInputId} className="text-xs font-medium text-ink-2">
              Цвет
            </label>
            <input
              id={colorInputId}
              type="color"
              value={roleColorToHex(role.color)}
              disabled={!canEdit}
              onChange={(e) => setColor(e.target.value.toUpperCase())}
              className="h-8 w-12 cursor-pointer rounded-ctl border border-line bg-raised disabled:cursor-not-allowed disabled:opacity-40"
            />
          </div>
          <FieldRow label="HEX">
            <TextInput
              value={role.color}
              disabled={!canEdit}
              onChange={(e) => setColor(e.target.value)}
              className="font-mono uppercase"
            />
          </FieldRow>
        </div>

        <GroupedList title="Доступ к панели" headingLevel={3}>
          {ACCESS_FLAGS.map((flag) => (
            <GroupedRow
              key={flag.key}
              label={flag.label}
              description={flag.description}
              control={
                <Switch
                  label={flag.label}
                  checked={role[flag.key]}
                  disabled={!canEdit || (flag.key !== 'panel_access' && !role.panel_access)}
                  onChange={(value) => setFlag(flag.key, value)}
                />
              }
            />
          ))}
        </GroupedList>

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-[13px] font-semibold text-ink">Squad permissions</h3>
            {/* Фильтр работает по массиву из 21 элемента, поэтому это обычное
                поле, а не `SearchField`: отложенная отправка нужна запросу в
                базу, а здесь она была бы задержкой ради задержки. */}
            <div className="w-48">
              <TextInput
                type="search"
                size="sm"
                value={permFilter}
                onChange={(e) => setPermFilter(e.target.value)}
                placeholder="Фильтр прав…"
                aria-label="Фильтр прав"
              />
            </div>
          </div>
          {permGrid.filtered.length === 0 ? (
            <EmptyState
              variant="filtered"
              title={`Ничего не найдено по фильтру «${permFilter}»`}
              description="Проверьте написание или очистите фильтр."
              action={
                <Button size="sm" onClick={() => setPermFilter('')}>
                  Сбросить фильтр
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-1 md:grid-cols-3">
              {permGrid.columns.map((col, idx) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: layout columns are stable
                <ul key={idx} className="space-y-1">
                  {col.map((perm) => {
                    const permKey = perm.key as SquadPermissionKey;
                    return (
                      <li key={perm.key}>
                        <Checkbox
                          checked={role.squad_permissions.includes(permKey)}
                          disabled={!canEdit}
                          onChange={() => togglePerm(permKey)}
                          label={
                            <span
                              className="inline-flex items-center gap-1"
                              title={perm.description}
                            >
                              <span className="font-mono">{perm.label}</span>
                              {perm.dangerous ? (
                                <span className="inline-flex text-warn" title="Опасное право">
                                  <WarningIcon className="size-3.5" />
                                  <span className="sr-only">опасное право</span>
                                </span>
                              ) : null}
                            </span>
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              ))}
            </div>
          )}
        </section>

        <details className="text-xs text-ink-3">
          <summary className="cursor-pointer transition-colors duration-150 hover:text-ink">
            Как это выглядит в Admins.cfg
          </summary>
          <pre
            data-testid="admins-cfg-preview"
            className="mt-2 overflow-auto rounded-ctl border border-line bg-bg p-2 font-mono text-2xs text-ink-2"
          >
            {
              buildManagedSegmentBody({
                roles: [{ name: role.name, squadPermissions: role.squad_permissions }],
                admins: [],
              }).body
            }
          </pre>
          <p className="mt-1 text-2xs text-ink-3">
            Рендер из того же генератора, что и config-sync (SYNC-2) — побайтно совпадает с файлом.
            {role.squad_permissions.length === 0
              ? ' У роли нет Squad permissions, поэтому строка Group= не пишется.'
              : ''}
          </p>
        </details>
      </CardBody>
    </Card>
  );
}
