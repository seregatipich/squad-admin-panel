'use client';

import { buildManagedSegmentBody } from '@squad/shared-config/admins-config';
import { isRoleColor, roleColorToHex } from '@squad/shared-config/role-colors';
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
  PlusIcon,
  Select,
  Skeleton,
  Switch,
  TextInput,
  TrashIcon,
  WarningIcon,
} from '@/components/ui';
import { handleTablistKeyDown } from '@/components/ui/roving-tabs';
import { ApiError, apiFetch, apiSend } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { useLatestRequest } from '@/lib/use-latest-request';
import { Code } from '../../servers/[id]/settings/sections';
import { RolePanelPermissions } from './RolePanelPermissions';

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
  can_manage_infrastructure: boolean;
  can_manage_integrations: boolean;
  can_manage_media: boolean;
  /** Только чтение: в панели переключателя нет, API отдаёт его для серых строк `combat:view`. */
  combat_view: boolean;
  squad_permissions: SquadPermissionKey[];
  /** Роль держит ровно `panel_permissions`, а не все права, открытые доступом к панели. */
  explicit_permissions: boolean;
  panel_permissions: string[];
  assigned_users_count: number;
  /** Отпечаток состояния роли от API: обязательный `expected_etag` при сохранении, чтобы чужая правка не затёрлась молча. */
  etag: string;
}

/** Флаги доступа роли в панели. `panel_access` — ворота ко всем остальным. */
type FlagKey =
  | 'panel_access'
  | 'can_view_ips'
  | 'can_assign_roles'
  | 'can_edit_roles'
  | 'can_manage_ban_sources'
  | 'can_manage_clans'
  | 'can_manage_infrastructure'
  | 'can_manage_integrations'
  | 'can_manage_media';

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
  {
    key: 'can_manage_infrastructure',
    label: 'Может управлять инфраструктурой',
    description:
      'Установка, удаление, обновление и принудительная остановка серверов, хост-демон, правка конфигов и Admins.cfg, выпуск API-токенов.',
  },
  { key: 'can_manage_integrations', label: 'Может управлять интеграциями' },
  {
    key: 'can_manage_media',
    label: 'Может управлять медиа',
    description: 'Чужие записи и ссылки на них, таймкоды к записям.',
  },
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
  const { me } = useMe();
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [savingByRole, setSavingByRole] = useState<Record<string, boolean>>({});
  const [presetRoleId, setPresetRoleId] = useState('');
  const [pendingDelete, setPendingDelete] = useState<RoleRow | null>(null);
  const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
  const roleEditorId = useId();
  const [deleting, setDeleting] = useState(false);
  const [creating, setCreating] = useState(false);
  // Последний известный etag каждой роли: из списка и из ответа на PUT.
  const etagByRole = useRef<Record<string, string>>({});
  // Сохранения одной роли идут строго по очереди: каждое ждёт etag,
  // который вернёт предыдущее, иначе вторая правка споткнулась бы о первую.
  const saveQueueByRole = useRef<Record<string, Promise<void>>>({});
  // Растёт при конфликте: правки, сделанные до перезагрузки роли, отбрасываются.
  const conflictGenerationByRole = useRef<Record<string, number>>({});

  const startRequest = useLatestRequest();
  const refresh = useCallback(async () => {
    const request = startRequest();
    try {
      const roles = await apiFetch<RoleRow[]>('/api/v1/roles', request);
      if (request.signal.aborted) return;
      for (const role of roles) etagByRole.current[role.id] = role.etag;
      setRows(roles);
      setGlobalErr(null);
    } catch (error) {
      if (request.signal.aborted) return;
      setGlobalErr(
        error instanceof ApiError
          ? `Не удалось загрузить список ролей: ${error.status}`
          : 'Не удалось загрузить список ролей: ошибка сети.',
      );
    }
  }, [startRequest]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canEdit = hasPermission(me, 'role:edit');
  const canCreate = hasPermission(me, 'role:create');
  const canDelete = hasPermission(me, 'role:delete');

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
      if (patch.can_manage_infrastructure !== undefined)
        body.can_manage_infrastructure = patch.can_manage_infrastructure;
      if (patch.can_manage_integrations !== undefined)
        body.can_manage_integrations = patch.can_manage_integrations;
      if (patch.can_manage_media !== undefined) body.can_manage_media = patch.can_manage_media;
      if (patch.squad_permissions !== undefined) body.squad_permissions = patch.squad_permissions;
      if (patch.explicit_permissions !== undefined)
        body.explicit_permissions = patch.explicit_permissions;
      if (patch.panel_permissions !== undefined) body.panel_permissions = patch.panel_permissions;
      body.expected_etag = etagByRole.current[role.id] ?? role.etag;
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
              // Accept the server's value for a field sent in this request only if nothing changed it locally since;
              // otherwise a newer, still-unsent local edit would be silently discarded.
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
    if (creating) return;
    setCreating(true);
    setGlobalErr(null);
    try {
      await postNewRole();
    } catch (err) {
      setGlobalErr(`Ошибка сети: ${describeLoadError(err)}`);
    } finally {
      setCreating(false);
    }
  }

  async function postNewRole() {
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
      can_manage_infrastructure: false,
      can_manage_integrations: false,
      can_manage_media: false,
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

  // Выбранная вкладка роли; пока не выбрана (или удалена) — первая роль списка.
  const selectedRole = rows?.find((r) => r.id === selectedRoleId) ?? rows?.[0] ?? null;

  return (
    <>
      <PageHeader
        title="Группы"
        subtitle="Роли и права; изменения сразу уходят на серверы."
        subtitleDetails={
          <>
            Права в игре записываются в Admins.cfg на каждом сервере.{' '}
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
              <Button variant="primary" loading={creating} onClick={() => void createRole()}>
                <PlusIcon />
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
        // Ж2 / спека §2.G: роли — вкладками, ниже редактор одной выбранной роли, а не все
        // редакторы подряд (было 9 584px). Данные и сохранение те же, меняется только раскладка.
        <div className="space-y-3">
          <div
            role="tablist"
            aria-label="Роли"
            className="flex flex-wrap gap-1.5"
            onKeyDown={(event) =>
              selectedRole &&
              handleTablistKeyDown(
                event,
                rows.map((r) => r.id),
                selectedRole.id,
                setSelectedRoleId,
              )
            }
          >
            {rows.map((role) => {
              const selected = role.id === selectedRole?.id;
              return (
                <button
                  key={role.id}
                  type="button"
                  role="tab"
                  id={`${roleEditorId}-tab-${role.id}`}
                  aria-selected={selected}
                  aria-controls={roleEditorId}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setSelectedRoleId(role.id)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-ctl border px-2.5 text-[13px] transition-colors duration-150 pointer-coarse:h-10 ${
                    selected
                      ? 'border-accent bg-accent-dim text-ink'
                      : 'border-line text-ink-2 hover:bg-raised hover:text-ink'
                  }`}
                >
                  <RoleColorDot color={role.color} />
                  <span>{role.name}</span>
                  <span className="tabular-nums text-2xs text-ink-3">
                    {role.assigned_users_count}
                  </span>
                  {role.is_system_role ? <span className="sr-only">(системная)</span> : null}
                </button>
              );
            })}
          </div>
          {selectedRole ? (
            <div
              id={roleEditorId}
              role="tabpanel"
              aria-labelledby={`${roleEditorId}-tab-${selectedRole.id}`}
            >
              <RoleCard
                key={selectedRole.id}
                role={selectedRole}
                canEdit={canEdit && !(selectedRole.is_system_role && selectedRole.name === 'Owner')}
                canDelete={
                  canDelete && !(selectedRole.is_system_role && selectedRole.name === 'Owner')
                }
                saving={!!savingByRole[selectedRole.id]}
                onLocal={(patch) => applyLocalUpdate(selectedRole.id, patch)}
                onSave={(patch) => saveRolePatch(selectedRole, patch)}
                onDelete={() => setPendingDelete(selectedRole)}
              />
            </div>
          ) : null}
        </div>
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
    const patch: Partial<RoleRow> = { [key]: value };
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
            <RoleColorDot color={role.color} />
            <RoleName name={role.name} color={role.color} />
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
            description={`Имя, цвет и права нельзя редактировать через интерфейс — Owner всегда имеет все ${ACCESS_FLAGS.length} флагов доступа и все ${SQUAD_PERMISSIONS.length} прав в игре.`}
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
          <FieldRow label="Код цвета">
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

        <RolePanelPermissions
          role={role}
          canEdit={canEdit}
          onChange={(patch) => {
            onLocal(patch);
            debounce(patch);
          }}
        />

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            {/* «Права в игре» — права Squad из Admins.cfg; сами ключи (kick, ban…) — имена из
                файла игры, поэтому остаются моноширинными. */}
            <h3 className="text-[13px] font-semibold text-ink">Права в игре</h3>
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
            Текст собирает тот же генератор, что пишет файл на серверы, — совпадает побайтно.
            {role.squad_permissions.length === 0 ? (
              <>
                {' '}
                У роли нет прав в игре, поэтому строка <Code>Group=</Code> не пишется.
              </>
            ) : null}
          </p>
        </details>
      </CardBody>
    </Card>
  );
}
