'use client';

import Link from 'next/link';
import { useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import { type RowAction, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  type CreateRoleRequest,
  createRole,
  deleteRole,
  listPermissionCatalog,
  listRoles,
  type RoleView,
  updateRole,
} from '@/lib/data/roles';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { usePolledResource } from '@/lib/use-polled-resource';
import { ROLE_ERRORS } from './helpers';
import { RoleEditor } from './RoleEditor';

const NO_ROLES: readonly RoleView[] = [];

/**
 * Role definitions on `/roles` (`roles:read`); create, edit and delete need `roles:manage`, a dangerous
 * permission, so a stale Steam session answers `reauth_required`. Members live under `/settings/groups/{id}/members`.
 */
export default function GroupsPage() {
  const resource = usePolledResource('settings:roles', (signal) => listRoles({ signal }));
  const catalog = usePolledResource('settings:permission-catalog', (signal) =>
    listPermissionCatalog({ signal }),
  );
  const { refresh } = resource;
  const roles = resource.data ?? NO_ROLES;
  const held = useHolds('roles:manage');
  const [rejected, setRejected] = useState(false);
  const canManage = held && !rejected;
  const [editing, setEditing] = useState<RoleView | 'new' | null>(null);
  const [pendingDelete, setPendingDelete] = useState<RoleView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const loadFailure = resource.error && !resource.data ? classifyLoadFailure(resource.error) : null;

  /** Runs one mutation and reloads; resolves to the error text or `null`. */
  async function run(action: () => Promise<unknown>, done: string): Promise<string | null> {
    try {
      await action();
    } catch (failure) {
      const described = describeMutationError(failure, ROLE_ERRORS);
      if (described.rejected) setRejected(true);
      return described.message;
    }
    setError(null);
    setNotice(done);
    await refresh();
    return null;
  }

  async function save(request: CreateRoleRequest): Promise<string | null> {
    const role = editing !== 'new' ? editing : null;
    const { kind: _kind, ...update } = request;
    const failure = role
      ? await run(() => updateRole(role.id, update), 'Роль сохранена.')
      : await run(() => createRole(request), 'Роль создана.');
    if (!failure) setEditing(null);
    return failure;
  }

  async function remove(role: RoleView) {
    setDeleting(true);
    const failure = await run(() => deleteRole(role.id), 'Роль удалена.');
    if (failure) setError(failure);
    setDeleting(false);
    setPendingDelete(null);
  }

  const actionsOf = (role: RoleView): RowAction[] => [
    { label: 'Изменить', onSelect: () => setEditing(role) },
    ...(role.builtin
      ? []
      : [{ label: 'Удалить…', destructive: true, onSelect: () => setPendingDelete(role) }]),
  ];

  const body = loadFailure ? (
    <LoadFailureState failure={loadFailure} subject="роли" onRetry={() => void refresh()} />
  ) : !resource.data ? (
    <Card padding="none">
      <SkeletonTable rows={5} cols={5} label="Загрузка ролей" />
    </Card>
  ) : roles.length === 0 ? (
    <Card padding="none">
      <EmptyState title="Ролей пока нет" description="Создайте роль кнопкой «Новая роль»." />
    </Card>
  ) : (
    <Card padding="none">
      <Table ariaLabel="Роли">
        <TableHead>
          <tr>
            <Th>Роль</Th>
            <Th>Вид</Th>
            <Th align="right">Ранг</Th>
            <Th>Права</Th>
            <Th>Admins.cfg</Th>
            {canManage ? <Th align="right">Действия</Th> : null}
          </tr>
        </TableHead>
        <TableBody>
          {[...roles]
            .sort((a, b) => (b.rank ?? -1) - (a.rank ?? -1) || a.name.localeCompare(b.name, 'ru'))
            .map((role) => (
              <TableRow key={role.id}>
                <Td>
                  <Link
                    href={`/settings/groups/${role.id}/members`}
                    className="font-medium underline-offset-2 hover:underline"
                  >
                    {role.name}
                  </Link>
                  {role.builtin ? (
                    <span className="ml-2">
                      <Badge size="sm">встроенная</Badge>
                    </span>
                  ) : null}
                </Td>
                <Td className="text-ink-2">{role.kind === 'staff' ? 'Персонал' : 'Особая'}</Td>
                <Td align="right">{role.rank ?? '—'}</Td>
                <Td className="text-ink-2">
                  <span title={role.permissions.join(', ')}>
                    {role.kind === 'staff'
                      ? `${role.permissions.length} прав панели`
                      : `${role.game_permissions.length} игровых прав`}
                  </span>
                </Td>
                <Td className="font-mono text-xs text-ink-2">{role.admins_cfg_group ?? '—'}</Td>
                {canManage ? (
                  <Td align="right">
                    <RowActions
                      label={`Действия: ${role.name}`}
                      title={role.name}
                      cancelLabel="Отмена"
                      actions={actionsOf(role)}
                    />
                  </Td>
                ) : null}
              </TableRow>
            ))}
        </TableBody>
      </Table>
    </Card>
  );

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Группы"
        subtitle="Роли персонала и особые роли. Состав роли — по клику на её название."
        actions={
          resource.data && canManage ? (
            <Button variant="primary" onClick={() => setEditing('new')}>
              Новая роль
            </Button>
          ) : undefined
        }
      />
      {resource.data && !canManage ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="Для изменения ролей нужно право roles:manage."
        />
      ) : null}
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {error ? <InlineBanner tone="crit" title={error} /> : null}
      {body}

      {canManage && editing ? (
        <RoleEditor
          role={editing === 'new' ? null : editing}
          catalog={catalog.data ?? []}
          onSubmit={save}
          onClose={() => setEditing(null)}
        />
      ) : null}

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить роль"
        body={`Роль «${pendingDelete?.name}» и все её назначения будут удалены безвозвратно.`}
        confirmLabel="Удалить роль"
        busy={deleting}
        challenge={
          pendingDelete
            ? {
                expected: pendingDelete.name,
                label: 'Повторите название роли',
                hint: pendingDelete.name,
              }
            : undefined
        }
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete);
        }}
      />
    </PageContainer>
  );
}
