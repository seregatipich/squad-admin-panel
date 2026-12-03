'use client';

import { useId, useState } from 'react';
import {
  Button,
  Checkbox,
  FieldRow,
  InlineBanner,
  Modal,
  Select,
  Textarea,
  TextInput,
} from '@/components/ui';
import {
  type CreateRoleRequest,
  type PermissionView,
  permissionName,
  type RoleView,
} from '@/lib/data/roles';
import {
  AREA_TITLES,
  EMPTY_ROLE_FORM,
  formFromRole,
  groupByArea,
  MAX_CUSTOM_RANK,
  type RoleForm,
  requestFromForm,
} from './helpers';

interface Props {
  /** The role to edit; `null` creates one. */
  role: RoleView | null;
  catalog: readonly PermissionView[];
  /** Resolves to an error text, or `null` once the role was saved. */
  onSubmit: (request: CreateRoleRequest) => Promise<string | null>;
  onClose: () => void;
}

/** Create or edit a role: name, kind, rank, the real permission codes, `Admins.cfg` group and game rights. */
export function RoleEditor({ role, catalog, onSubmit, onClose }: Props) {
  const [form, setForm] = useState<RoleForm>(role ? formFromRole(role) : EMPTY_ROLE_FORM);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const formId = useId();
  const builtin = role?.builtin ?? false;
  const staff = form.kind === 'staff';

  function toggle(code: string, on: boolean) {
    const next = new Set(form.permissions);
    if (on) next.add(code);
    else next.delete(code);
    setForm({ ...form, permissions: next });
  }

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = requestFromForm(form);
    if (!request.ok) {
      setError(request.error);
      return;
    }
    setSaving(true);
    setError(null);
    const failure = await onSubmit(request.body);
    setSaving(false);
    if (failure) setError(failure);
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!saving) onClose();
      }}
      title={role ? `Роль «${role.name}»` : 'Новая роль'}
      size="lg"
      mobileFullscreen
      closeLabel="Закрыть окно"
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Отмена
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={saving}>
            {role ? 'Сохранить' : 'Создать'}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        {error ? <InlineBanner tone="crit" title={error} /> : null}
        <div className="grid gap-4 sm:grid-cols-3">
          <FieldRow label="Название">
            <TextInput
              value={form.name}
              disabled={builtin}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
            />
          </FieldRow>
          <FieldRow label="Вид" hint={role ? 'Вид роли не меняется.' : undefined}>
            <Select
              value={form.kind}
              disabled={role !== null}
              onChange={(event) =>
                setForm({ ...form, kind: event.target.value as RoleForm['kind'] })
              }
            >
              <option value="staff">Персонал (ранг и права панели)</option>
              <option value="special">Особая (только игровые права)</option>
            </Select>
          </FieldRow>
          {staff ? (
            <FieldRow label="Ранг" hint={`1–${MAX_CUSTOM_RANK}, ниже вашего.`}>
              <TextInput
                inputMode="numeric"
                value={form.rank}
                disabled={builtin}
                onChange={(event) => setForm({ ...form, rank: event.target.value })}
              />
            </FieldRow>
          ) : null}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldRow
            label="Группа Admins.cfg"
            hint="Латиница, цифры и «_». Пусто — не пишется в Admins.cfg."
          >
            <TextInput
              value={form.adminsCfgGroup}
              onChange={(event) => setForm({ ...form, adminsCfgGroup: event.target.value })}
            />
          </FieldRow>
          <FieldRow label="Игровые права" hint="Коды через пробел, например: reserve kick ban.">
            <Textarea
              rows={2}
              value={form.gamePermissions}
              onChange={(event) => setForm({ ...form, gamePermissions: event.target.value })}
            />
          </FieldRow>
        </div>
        {staff ? (
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">Права панели</legend>
            {groupByArea(catalog).map((group) => (
              <div key={group.area} className="space-y-1">
                <div className="text-2xs uppercase tracking-[0.06em] text-ink-3">
                  {AREA_TITLES[group.area]}
                </div>
                <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
                  {group.items.map((entry) => (
                    <Checkbox
                      key={entry.permission}
                      label={`${entry.permission} — ${permissionName(entry.permission)}${entry.dangerous ? ' ⚠' : ''}`}
                      checked={form.permissions.has(entry.permission)}
                      onChange={(event) => toggle(entry.permission, event.target.checked)}
                    />
                  ))}
                </div>
              </div>
            ))}
            <p className="text-xs text-ink-3">
              ⚠ — опасное право: доступно только после свежего входа через Steam и недоступно
              API-токенам.
            </p>
          </fieldset>
        ) : (
          <p className="text-sm text-ink-2">
            Особая роль не даёт прав панели — только игровые права и группу Admins.cfg.
          </p>
        )}
      </form>
    </Modal>
  );
}
