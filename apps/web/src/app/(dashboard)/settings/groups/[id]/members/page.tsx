'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useState } from 'react';
import { LoadMoreFooter } from '@/components/ListControls';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  Checkbox,
  DateTime,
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
import { nameOrIdentity } from '@/lib/data/players';
import {
  type AssignmentView,
  bulkDeleteRoleMembers,
  exportRoleMembers,
  getRole,
  importRoleMembers,
  listRoleMembers,
  type MemberRecord,
  type RoleDetailView,
} from '@/lib/data/roles';
import { listServerRefs } from '@/lib/data/servers';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { useCursorList } from '@/lib/use-cursor-list';
import { usePolledResource } from '@/lib/use-polled-resource';
import { ROLE_ERRORS } from '../../helpers';
import { describeBulk, PAGE_LIMIT } from './helpers';
import { ImportModal } from './ImportModal';

const memberKey = (member: AssignmentView) => member.id;

/** Downloads `data` as a JSON file; the export stays a plain browser download. */
function download(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Members of one role: `GET /roles/{id}/members` (cursor), export, import and bulk delete. Reading needs
 * `roles:read`; import and bulk delete need `roles:manage`.
 */
export default function RoleMembersPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const roleId = Number(id);
  const valid = Number.isSafeInteger(roleId) && roleId > 0;
  const held = useHolds('roles:manage');
  const [rejected, setRejected] = useState(false);
  const canManage = held && !rejected;

  const role = usePolledResource<RoleDetailView | null>(`settings:role:${id}`, (signal) =>
    valid ? getRole(roleId, { signal }) : Promise.resolve(null),
  );
  const servers = usePolledResource('settings:server-refs', () => listServerRefs());
  const serverNames = new Map((servers.data ?? []).map((server) => [server.id, server.name]));

  const [failure, setFailure] = useState<unknown>(null);
  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const page = await listRoleMembers(roleId, { cursor, limit: PAGE_LIMIT });
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [roleId],
  );
  const list = useCursorList<AssignmentView>({
    fetchPage,
    getId: memberKey,
    onFirstPageError: (error) => {
      setFailure(error);
      return true;
    },
    onRestart: () => setFailure(null),
  });
  const { items, loading, nextCursor, loadingMore } = list;

  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [importing, setImporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A reload drops selections of rows that are no longer on the list.
  useEffect(() => {
    setSelected((current) => {
      const present = new Set(items.map(memberKey));
      const kept = [...current].filter((value) => present.has(value));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [items]);

  /** Runs one mutation; resolves to the error text or `null`. */
  async function run<T>(
    action: () => Promise<T>,
    done: (result: T) => string,
  ): Promise<string | null> {
    try {
      const result = await action();
      setError(null);
      setNotice(done(result));
    } catch (thrown) {
      const described = describeMutationError(thrown, ROLE_ERRORS);
      if (described.rejected) setRejected(true);
      return described.message;
    }
    list.loadFirstPage();
    void role.refresh();
    return null;
  }

  async function doImport(members: MemberRecord[]) {
    const failureText = await run(
      () => importRoleMembers(roleId, members),
      (result) => describeBulk(result, 'Назначено'),
    );
    if (!failureText) setImporting(false);
    return failureText;
  }

  async function doDelete() {
    setBusy(true);
    const failureText = await run(
      () => bulkDeleteRoleMembers(roleId, [...selected]),
      (result) => describeBulk(result, 'Снято'),
    );
    if (failureText) setError(failureText);
    else setSelected(new Set());
    setBusy(false);
    setConfirmDelete(false);
  }

  async function doExport() {
    setError(null);
    try {
      const data = await exportRoleMembers(roleId);
      download(`role-${roleId}-members.json`, data);
    } catch (thrown) {
      setError(describeMutationError(thrown, ROLE_ERRORS).message);
    }
  }

  const name = role.data?.name ?? `Роль #${id}`;
  const loadFailure = !valid
    ? classifyLoadFailure(new Error('invalid role id'))
    : failure !== null
      ? classifyLoadFailure(failure)
      : role.error && !role.data
        ? classifyLoadFailure(role.error)
        : null;

  function toggle(memberId: number, on: boolean) {
    const next = new Set(selected);
    if (on) next.add(memberId);
    else next.delete(memberId);
    setSelected(next);
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title={name}
        subtitle={
          role.data
            ? `Участников: ${role.data.active_members}. Показаны все назначения, в том числе истёкшие.`
            : undefined
        }
        actions={
          <div className="flex gap-2">
            <Button onClick={() => void doExport()}>Экспорт</Button>
            {canManage ? (
              <Button variant="primary" onClick={() => setImporting(true)}>
                Добавить
              </Button>
            ) : null}
          </div>
        }
      />
      <p className="text-sm">
        <Link
          href="/settings/groups"
          className="text-accent-ink underline-offset-2 hover:underline"
        >
          ← Все группы
        </Link>
      </p>
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {error ? <InlineBanner tone="crit" title={error} /> : null}
      {canManage && selected.size > 0 ? (
        <InlineBanner
          tone="info"
          title={`Выбрано: ${selected.size}`}
          action={
            <Button size="sm" variant="destructive" onClick={() => setConfirmDelete(true)}>
              Снять роль
            </Button>
          }
        />
      ) : null}

      {loadFailure ? (
        <LoadFailureState failure={loadFailure} subject="участников роли" onRetry={list.retry} />
      ) : (
        <Card padding="none">
          {loading && items.length === 0 ? (
            <SkeletonTable rows={6} cols={5} label="Загрузка участников" />
          ) : items.length === 0 ? (
            <EmptyState
              title="У роли пока нет участников"
              description={canManage ? 'Добавьте игроков кнопкой «Добавить».' : undefined}
            />
          ) : (
            <Table ariaLabel="Участники роли">
              <TableHead>
                <tr>
                  {canManage ? <Th>{''}</Th> : null}
                  <Th>Игрок</Th>
                  <Th>Сервер</Th>
                  <Th>Истекает</Th>
                  <Th>Комментарий</Th>
                  <Th>Состояние</Th>
                </tr>
              </TableHead>
              <TableBody>
                {items.map((member) => (
                  <TableRow key={member.id}>
                    {canManage ? (
                      <Td>
                        <Checkbox
                          label={`Выбрать ${nameOrIdentity(member.player_name, member.steam_id, member.eos_id, `#${member.player_id}`)}`}
                          checked={selected.has(member.id)}
                          onChange={(event) => toggle(member.id, event.target.checked)}
                        />
                      </Td>
                    ) : null}
                    <Td>
                      <Link
                        href={`/players/${member.player_id}`}
                        className="underline-offset-2 hover:underline"
                      >
                        {nameOrIdentity(
                          member.player_name,
                          member.steam_id,
                          member.eos_id,
                          `#${member.player_id}`,
                        )}
                      </Link>
                    </Td>
                    <Td className="text-ink-2">
                      {member.server_id
                        ? (serverNames.get(member.server_id) ?? member.server_id)
                        : 'Глобально'}
                    </Td>
                    <Td className="whitespace-nowrap">
                      {member.expires_at ? <DateTime value={member.expires_at} /> : 'Бессрочно'}
                    </Td>
                    <Td className="max-w-xs text-ink-2">{member.comment ?? '—'}</Td>
                    <Td>
                      <Badge size="sm" tone={member.active ? 'good' : 'neutral'}>
                        {member.active ? 'Действует' : 'Истекла'}
                      </Badge>
                    </Td>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <LoadMoreFooter
            bordered
            hasMore={nextCursor !== null}
            loadingMore={loadingMore}
            onLoadMore={list.requestMore}
            endLabel={!loading && items.length > 0 ? 'Больше участников нет' : undefined}
          />
        </Card>
      )}

      {canManage && importing ? (
        <ImportModal roleName={name} onImport={doImport} onClose={() => setImporting(false)} />
      ) : null}
      <AlertDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Снять роль"
        body={`Роль «${name}» будет снята у выбранных игроков: ${selected.size}.`}
        confirmLabel="Снять роль"
        busy={busy}
        onConfirm={() => void doDelete()}
      />
    </PageContainer>
  );
}
