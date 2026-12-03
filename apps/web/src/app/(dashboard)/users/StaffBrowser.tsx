'use client';

import Link from 'next/link';
import { useCallback, useId, useMemo, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Th,
  Toolbar,
} from '@/components/ui';
import { classifyLoadFailure, type LoadFailure } from '@/lib/data/access';
import {
  type AssignmentView,
  listRoleMembers,
  listRoles,
  listStaff,
  unassignRole,
} from '@/lib/data/roles';
import { listServerRefs } from '@/lib/data/servers';
import { formatDateOrDash } from '@/lib/format';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { useCursorList } from '@/lib/use-cursor-list';
import { usePolledResource } from '@/lib/use-polled-resource';
import { AssignRoleModal } from './AssignRoleModal';
import { assigneeLabel, ROLE_ERROR_MESSAGES, roleLabel, sortRoles } from './staff-model';

/** Rows per page of `GET /staff` and `GET /roles/{id}/members`. */
export const STAFF_PAGE_LIMIT = 50;
/** The «whole staff» value of the role filter. */
const ALL_STAFF = '';

/**
 * `/users` — «Роли игроков»: who holds which panel role. «Весь персонал» reads `GET /staff`
 * (active staff, optional `server_id`); a chosen role reads `GET /roles/{id}/members`, which
 * also covers special roles. Granting is `POST /players/{id}/roles`, revoking
 * `DELETE /players/{id}/roles/{assignmentId}` (`roles:assign`). garnison-backend has no search,
 * expiry filter, role colours or total count, so the page has none either.
 */
export function StaffBrowser() {
  const canAssignHeld = useHolds('roles:assign');
  const [rejected, setRejected] = useState(false);
  const canAssign = canAssignHeld && !rejected;
  const [roleFilter, setRoleFilter] = useState(ALL_STAFF);
  const [serverFilter, setServerFilter] = useState('');
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<AssignmentView | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const roleSelectId = useId();
  const serverSelectId = useId();

  const roles = usePolledResource('users:roles', (signal) => listRoles({ signal }));
  const servers = usePolledResource('users:servers', () => listServerRefs());
  const sortedRoles = useMemo(() => sortRoles(roles.data ?? []), [roles.data]);
  const serverNames = useMemo(
    () => new Map((servers.data ?? []).map((server) => [server.id, server.name])),
    [servers.data],
  );

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const page =
        roleFilter === ALL_STAFF
          ? await listStaff({
              serverId: serverFilter || undefined,
              cursor,
              limit: STAFF_PAGE_LIMIT,
            })
          : await listRoleMembers(Number(roleFilter), { cursor, limit: STAFF_PAGE_LIMIT });
      return { items: [...page.items], nextCursor: page.next_cursor };
    },
    [roleFilter, serverFilter],
  );
  const list = useCursorList<AssignmentView>({
    fetchPage,
    getId: (row) => row.id,
    onRestart: () => setFailure(null),
    onFirstPageError: (error) => {
      setFailure(classifyLoadFailure(error));
      return true;
    },
  });

  async function revoke(row: AssignmentView) {
    setRevoking(true);
    setActionError(null);
    setNotice(null);
    try {
      await unassignRole(row.player_id, row.id);
      setPendingRevoke(null);
      setNotice(`Роль «${row.role_name}» снята с ${assigneeLabel(row)}.`);
      list.setItems((items) => items.filter((item) => item.id !== row.id));
    } catch (error) {
      const described = describeMutationError(error, ROLE_ERROR_MESSAGES);
      setPendingRevoke(null);
      if (described.rejected) setRejected(true);
      setActionError(described.message);
    } finally {
      setRevoking(false);
    }
  }

  function onAssigned(row: AssignmentView) {
    setAssignOpen(false);
    setActionError(null);
    setNotice(`Роль «${row.role_name}» выдана ${assigneeLabel(row)}.`);
    list.loadFirstPage();
  }

  const scope = (row: AssignmentView) =>
    row.server_id === null ? 'Все серверы' : (serverNames.get(row.server_id) ?? row.server_id);
  const filtered = roleFilter !== ALL_STAFF || serverFilter !== '';

  const body = failure ? (
    <LoadFailureState failure={failure} subject="состав персонала" onRetry={list.loadFirstPage} />
  ) : list.loading ? (
    <Card padding="none">
      <SkeletonTable rows={5} cols={5} label="Загрузка ролей игроков" />
    </Card>
  ) : list.items.length === 0 ? (
    <Card padding="none">
      <EmptyState
        title={filtered ? 'Никого не нашлось' : 'Персонала пока нет'}
        description={
          filtered
            ? 'С этой ролью или на этом сервере сейчас никого нет. Выберите другой фильтр.'
            : canAssign
              ? 'Выдайте первую роль кнопкой «Выдать роль» — игрок появится в этом списке.'
              : 'Роли выдаёт администратор с правом roles:assign.'
        }
        action={
          filtered ? (
            <Button
              size="sm"
              onClick={() => {
                setRoleFilter(ALL_STAFF);
                setServerFilter('');
              }}
            >
              Сбросить фильтры
            </Button>
          ) : undefined
        }
      />
    </Card>
  ) : (
    <Card padding="none">
      <Table ariaLabel="Роли игроков">
        <TableHead>
          <tr>
            <Th>Игрок</Th>
            <Th>Роль</Th>
            <Th>Где действует</Th>
            <Th>Истекает</Th>
            <Th>Выдана</Th>
            {canAssign ? <Th align="right">Действия</Th> : null}
          </tr>
        </TableHead>
        <TableBody>
          {list.items.map((row) => (
            <TableRow key={row.id}>
              <Td>
                <Link
                  href={`/all-players/${row.player_id}`}
                  className="font-medium underline-offset-2 hover:underline"
                >
                  {assigneeLabel(row)}
                </Link>
                {row.comment ? <div className="text-xs text-ink-3">{row.comment}</div> : null}
              </Td>
              <Td>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>{row.role_name}</span>
                  {row.role_kind === 'special' ? (
                    <Badge tone="neutral" size="sm">
                      особая
                    </Badge>
                  ) : row.rank !== null ? (
                    <span className="text-xs text-ink-3 tabular-nums">ранг {row.rank}</span>
                  ) : null}
                </div>
              </Td>
              <Td className="text-ink-2">{scope(row)}</Td>
              <Td className="whitespace-nowrap text-ink-2">
                {row.expires_at ? formatDateOrDash(row.expires_at) : 'бессрочно'}
              </Td>
              <Td className="whitespace-nowrap text-ink-2">{formatDateOrDash(row.created_at)}</Td>
              {canAssign ? (
                <Td align="right">
                  <Button size="sm" variant="ghost" onClick={() => setPendingRevoke(row)}>
                    Снять
                  </Button>
                </Td>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {list.error ? (
        <div className="p-3">
          <InlineBanner tone="crit" title={list.error} />
        </div>
      ) : null}
      {list.nextCursor ? (
        <div className="flex justify-center p-3">
          <Button size="sm" loading={list.loadingMore} onClick={list.requestMore}>
            Показать ещё
          </Button>
        </div>
      ) : null}
    </Card>
  );

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Роли игроков"
        subtitle="Кто из игроков носит роль персонала или особую роль, и где она действует."
        actions={
          canAssign ? (
            <Button variant="primary" onClick={() => setAssignOpen(true)}>
              Выдать роль
            </Button>
          ) : undefined
        }
      />
      <Toolbar
        filters={
          <>
            <label htmlFor={roleSelectId} className="sr-only">
              Роль
            </label>
            <Select
              id={roleSelectId}
              value={roleFilter}
              onChange={(event) => setRoleFilter(event.target.value)}
            >
              <option value={ALL_STAFF}>Весь персонал</option>
              {sortedRoles.map((role) => (
                <option key={role.id} value={String(role.id)}>
                  {roleLabel(role)}
                </option>
              ))}
            </Select>
            <label htmlFor={serverSelectId} className="sr-only">
              Сервер
            </label>
            <Select
              id={serverSelectId}
              value={serverFilter}
              disabled={roleFilter !== ALL_STAFF}
              title={
                roleFilter !== ALL_STAFF
                  ? 'Состав роли показывается по всем серверам сразу'
                  : undefined
              }
              onChange={(event) => setServerFilter(event.target.value)}
            >
              <option value="">Все серверы</option>
              {(servers.data ?? []).map((server) => (
                <option key={server.id} value={server.id}>
                  {server.name}
                </option>
              ))}
            </Select>
          </>
        }
      />
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {actionError ? <InlineBanner tone="crit" title={actionError} /> : null}
      {body}

      <AlertDialog
        open={pendingRevoke !== null}
        onClose={() => {
          if (!revoking) setPendingRevoke(null);
        }}
        title="Снять роль"
        body={
          pendingRevoke ? (
            <>
              {assigneeLabel(pendingRevoke)} потеряет роль «{pendingRevoke.role_name}»{' '}
              {pendingRevoke.server_id === null
                ? 'на всех серверах'
                : `на сервере «${scope(pendingRevoke)}»`}
              . Вернуть её можно, выдав роль заново.
            </>
          ) : null
        }
        confirmLabel="Снять роль"
        busy={revoking}
        onConfirm={() => {
          if (pendingRevoke) void revoke(pendingRevoke);
        }}
      />

      {canAssign && assignOpen ? (
        <AssignRoleModal
          roles={sortedRoles}
          servers={servers.data ?? []}
          onClose={() => setAssignOpen(false)}
          onAssigned={onAssigned}
          onRejected={() => {
            setAssignOpen(false);
            setRejected(true);
            setActionError('Недостаточно прав для этого действия.');
          }}
        />
      ) : null}
    </PageContainer>
  );
}
