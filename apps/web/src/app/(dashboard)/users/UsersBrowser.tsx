'use client';
import type { RoleColor } from '@squad/shared-config/role-colors';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { RoleColorDot } from '@/components/RoleColorDot';
import { RoleExpiryDateField } from '@/components/RoleExpiryDateField';
import { RoleName } from '@/components/RoleIcon';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  DateTime,
  EmptyState,
  FieldRow,
  InlineBanner,
  Modal,
  PageContainer,
  PageHeader,
  SearchField,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Textarea,
  TextInput,
  Th,
  Toolbar,
} from '@/components/ui';
import { useIntlLocale } from '@/i18n/LocaleProvider';
import { ApiError, apiFetch, apiResult } from '@/lib/api';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { buildRoleAssignPayload, formatRoleExpiryLabel } from '@/lib/role-expiry';

interface UserRow {
  id: string;
  steam_id64: string | null;
  canonical_name: string;
  last_seen_at: string;
  role: { id: string; name: string; color: RoleColor; is_system_role: boolean };
  role_expires_at: string | null;
  role_comment: string | null;
  /** DISCORD-4 (#151): boolean only — the raw Discord id never reaches this list. */
  discord_linked?: boolean;
}
interface RoleOption {
  id: string;
  name: string;
  color: RoleColor;
  is_system_role: boolean;
}
interface Me {
  permissions: string[];
}
interface PlayerHit {
  id: string;
  steam_id64: string | null;
  canonical_name: string;
}

/** Кого именно оператор попросил лишить роли — заголовок и текст диалога. */
interface PendingUnassign {
  id: string;
  name: string;
}

const ROLE_ERROR_MESSAGES: Record<string, string> = {
  forbidden: 'Недостаточно прав для изменения ролей.',
  role_not_found: 'Такой роли больше нет.',
  player_not_found: 'Игрок не найден.',
  owner_assignment_forbidden: 'Роль Owner нельзя выдать через панель.',
  cannot_change_own_role: 'Нельзя менять собственную роль.',
  role_exceeds_actor_permissions: 'Эта роль шире ваших прав — выдать её нельзя.',
  target_outranks_actor: 'У игрока права выше ваших — менять его роль нельзя.',
  role_expiry_must_be_future: 'Срок действия роли должен быть в будущем.',
};

/** Longest `q` the users and players endpoints accept. */
const SEARCH_QUERY_MAX = 64;

/**
 * Trims a search text and cuts it to what the API accepts, so a long paste
 * does not turn every request into a 400. A cut never leaves half of a
 * surrogate pair behind.
 */
function capSearchQuery(text: string): string {
  return text
    .trim()
    .slice(0, SEARCH_QUERY_MAX)
    .replace(/[\uD800-\uDBFF]$/, '');
}

function describeRoleError(code: string | undefined, status: number): string {
  return (code && ROLE_ERROR_MESSAGES[code]) || describeHttpStatus(status);
}

export function UsersBrowser() {
  const locale = useIntlLocale();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [roleOptions, setRoleOptions] = useState<RoleOption[] | null>(null);
  const [showAssign, setShowAssign] = useState(false);
  const [q, setQ] = useState('');
  const [filterRoleId, setFilterRoleId] = useState('');
  const [pendingUnassign, setPendingUnassign] = useState<PendingUnassign | null>(null);
  const [unassignBusy, setUnassignBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rolesNotice, setRolesNotice] = useState<string | null>(null);
  const roleFilterId = useId();

  // Bumped by every list request: an older response must not overwrite a newer one.
  const listGeneration = useRef(0);

  // `cursor` is set only by "Показать ещё": the page is then appended to the list.
  const load = useCallback(
    async (cursor?: string) => {
      listGeneration.current += 1;
      const generation = listGeneration.current;
      // The cursor of the previous query must not be usable while the new one loads.
      if (!cursor) setNextCursor(null);
      try {
        const url = new URL('/api/v1/users', window.location.origin);
        const needle = capSearchQuery(q);
        if (needle) url.searchParams.set('q', needle);
        if (filterRoleId) url.searchParams.set('role_id', filterRoleId);
        if (cursor) url.searchParams.set('cursor', cursor);
        const path = url.toString().replace(window.location.origin, '');
        const r = await fetch(path, { credentials: 'include', cache: 'no-store' });
        if (generation !== listGeneration.current) return;
        if (r.ok) {
          const page = (await r.json()) as UserRow[];
          if (generation !== listGeneration.current) return;
          setUsers((previous) => (cursor && previous ? [...previous, ...page] : page));
          setNextCursor(r.headers.get('x-next-cursor'));
          setLoadError(null);
        } else {
          if (!cursor) setUsers(null);
          setLoadError(
            `Не удалось загрузить список пользователей. ${describeHttpStatus(r.status)}`,
          );
        }
      } catch (e) {
        if (generation === listGeneration.current) {
          if (!cursor) setUsers(null);
          setLoadError(`Не удалось загрузить список пользователей. ${describeLoadError(e)}`);
        }
      } finally {
        if (generation === listGeneration.current) setLoadingMore(false);
      }
    },
    [q, filterRoleId],
  );

  function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    void load(nextCursor);
  }

  useEffect(() => {
    void load();
  }, [load]);

  // The caller's permissions and the role list do not depend on the filters.
  useEffect(() => {
    void Promise.all([apiResult<Me>('/api/v1/me'), apiResult<RoleOption[]>('/api/v1/roles')])
      .then(([meResult, rolesResult]) => {
        if (meResult.ok) {
          setMe(meResult.data);
        } else {
          setLoadError(
            `Не удалось загрузить права пользователя. ${describeHttpStatus(meResult.error.status)}`,
          );
        }
        if (rolesResult.ok) {
          setRoleOptions(rolesResult.data);
        } else {
          setRolesNotice(
            rolesResult.error.status === 403
              ? 'Нет права просмотра ролей: фильтр по роли недоступен.'
              : `Не удалось загрузить список ролей для фильтра. ${describeHttpStatus(rolesResult.error.status)}`,
          );
        }
      })
      .catch((e: unknown) =>
        setLoadError(`Не удалось загрузить данные страницы. ${describeLoadError(e)}`),
      );
  }, []);

  const canManage = me?.permissions.includes('user:manage_roles') ?? false;

  async function unassign({ id }: PendingUnassign) {
    if (!canManage) return;
    setUnassignBusy(true);
    setActionError(null);
    try {
      const r = await apiResult<void>(`/api/v1/players/${id}/role`, {
        method: 'DELETE',
        discardBody: true,
      });
      if (!r.ok) {
        const e = r.error.jsonBody<{ error?: string }>() ?? {};
        // Единственный Owner — не сбой запроса, а правило панели: оператору
        // нужен следующий шаг, а не код ошибки.
        setActionError(
          r.error.status === 409 && e.error === 'cannot_remove_last_owner'
            ? 'Вы единственный Owner. Сначала выдайте роль Owner другому пользователю.'
            : describeRoleError(e.error, r.error.status),
        );
        return;
      }
      await load();
    } finally {
      // Диалог закрывается и после отказа: сообщение об ошибке живёт на
      // странице, а под открытым модальным окном его никто не увидит.
      setPendingUnassign(null);
      setUnassignBusy(false);
    }
  }

  const filtersApplied = q.trim() !== '' || filterRoleId !== '';
  const resetProps = filtersApplied
    ? {
        onReset: () => {
          setQ('');
          setFilterRoleId('');
        },
        resetLabel: 'Сбросить фильтр',
      }
    : {};

  return (
    <PageContainer>
      <PageHeader
        title="Пользователи панели"
        actions={
          canManage ? (
            <Button variant="primary" onClick={() => setShowAssign(true)}>
              Назначить роль игроку
            </Button>
          ) : null
        }
      />

      {loadError ? (
        <InlineBanner
          tone="crit"
          title="Не удалось выполнить запрос"
          description={loadError}
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {rolesNotice ? <InlineBanner tone="warn" title={rolesNotice} /> : null}

      {actionError ? (
        <InlineBanner
          tone="crit"
          title="Не удалось снять роль"
          description={actionError}
          onDismiss={() => setActionError(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}

      <Toolbar
        {...resetProps}
        search={
          <SearchField
            value={q}
            onCommit={setQ}
            label="Поиск по пользователям"
            placeholder="Поиск по нику или SteamID64…"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            <label htmlFor={roleFilterId} className="text-xs text-ink-3">
              Роль
            </label>
            <Select
              id={roleFilterId}
              value={filterRoleId}
              onChange={(e) => setFilterRoleId(e.target.value)}
              className="w-48"
            >
              <option value="">Все роли</option>
              {(roleOptions ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
          </>
        }
      />

      <Card padding="none">
        {users === null || me === null ? (
          loadError ? null : (
            <div className="p-3">
              <SkeletonTable rows={6} cols={5} label="Загрузка списка пользователей" />
            </div>
          )
        ) : users.length === 0 ? (
          <EmptyState
            variant={filtersApplied ? 'filtered' : 'initial'}
            title={filtersApplied ? 'Нет пользователей по фильтру' : 'Роль ещё никому не выдана'}
            description={
              filtersApplied
                ? 'Ни один пользователь не подходит под запрос и выбранную роль.'
                : 'Назначьте роль игроку, чтобы он получил доступ к панели.'
            }
          />
        ) : (
          <Table ariaLabel="Пользователи панели">
            <TableHead>
              <tr>
                <Th>Игрок</Th>
                <Th>SteamID64</Th>
                <Th>Роль</Th>
                <Th>Срок</Th>
                <Th>Был(а)</Th>
                {canManage ? (
                  <Th align="right" width="8rem">
                    Действие
                  </Th>
                ) : null}
              </tr>
            </TableHead>
            <TableBody>
              {users.map((u) => (
                <TableRow key={u.id} interactive>
                  <Td>
                    <span className="inline-flex items-center gap-2">
                      <Link
                        href={`/all-players/${u.id}`}
                        className="text-accent no-underline hover:brightness-110"
                      >
                        {u.canonical_name}
                      </Link>
                      {u.discord_linked ? (
                        <Badge tone="accent" size="sm" title="Discord-аккаунт привязан">
                          Discord
                        </Badge>
                      ) : null}
                    </span>
                  </Td>
                  <Td className="font-mono text-xs">{u.steam_id64 ?? '—'}</Td>
                  <Td>
                    <span className="inline-flex items-center gap-2">
                      <RoleColorDot color={u.role.color} />
                      <RoleName name={u.role.name} color={u.role.color} />
                    </span>
                  </Td>
                  <Td>
                    <div>{formatRoleExpiryLabel(u.role_expires_at)}</div>
                    {u.role_comment ? (
                      <div
                        className="mt-1 max-w-56 truncate text-xs text-ink-3"
                        title={u.role_comment}
                      >
                        {u.role_comment}
                      </div>
                    ) : null}
                  </Td>
                  <Td className="text-xs text-ink-3">
                    <DateTime value={u.last_seen_at} locale={locale} />
                  </Td>
                  {canManage ? (
                    <Td align="right">
                      {/* Owner тоже можно снять, пока есть другой Owner: последнего
                          не отпустит сервер (409 cannot_remove_last_owner). */}
                      <Button
                        size="sm"
                        onClick={() => setPendingUnassign({ id: u.id, name: u.canonical_name })}
                      >
                        Снять
                      </Button>
                    </Td>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {nextCursor ? (
          <div className="flex justify-center border-t border-line p-3">
            <Button onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? 'Загрузка…' : 'Показать ещё'}
            </Button>
          </div>
        ) : null}
      </Card>

      {/* Снятие роли обратимо — её выдают заново тем же диалогом, — поэтому
          подтверждение обычное, а не критическое (дизайн-система, §5). */}
      <AlertDialog
        open={pendingUnassign !== null}
        onClose={() => {
          if (unassignBusy) return;
          setPendingUnassign(null);
        }}
        title="Снять роль"
        body={
          pendingUnassign
            ? `Пользователь «${pendingUnassign.name}» потеряет доступ к панели. Роль можно выдать заново в любой момент.`
            : ''
        }
        confirmLabel="Снять роль"
        cancelLabel="Отмена"
        tone="default"
        busy={unassignBusy}
        onConfirm={() => {
          if (pendingUnassign) void unassign(pendingUnassign);
        }}
      />

      {showAssign ? (
        <AssignModal
          onClose={() => setShowAssign(false)}
          onAssigned={() => {
            setShowAssign(false);
            void load();
          }}
        />
      ) : null}
    </PageContainer>
  );
}

function AssignModal({ onClose, onAssigned }: { onClose: () => void; onAssigned: () => void }) {
  const uid = useId();
  const playerInputId = `${uid}-player`;
  const roleSelectId = `${uid}-role`;
  const expiresInputId = `${uid}-expires`;
  const commentInputId = `${uid}-comment`;
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PlayerHit[]>([]);
  const [picked, setPicked] = useState<PlayerHit | null>(null);
  const [roles, setRoles] = useState<RoleOption[] | null>(null);
  const [roleId, setRoleId] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiFetch<unknown>('/api/v1/roles')
      .then((body) => {
        if (cancelled) return;
        if (!Array.isArray(body)) throw new Error('unexpected response');
        setRoles(body as RoleOption[]);
      })
      .catch((e) => {
        if (cancelled) return;
        setErr(
          e instanceof ApiError && e.status === 403
            ? 'Не удалось загрузить список ролей: нет права просмотра ролей.'
            : `Не удалось загрузить список ролей: ${describeLoadError(e)}`,
        );
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const needle = capSearchQuery(q);
    setSearchError(null);
    if (!needle) {
      setHits([]);
      return;
    }
    const controller = new AbortController();
    const t = setTimeout(async () => {
      try {
        const body = await apiFetch<{ items: PlayerHit[] }>(
          `/api/v1/players?q=${encodeURIComponent(needle)}`,
          { signal: controller.signal },
        );
        setHits(body.items.slice(0, 20));
      } catch (e) {
        // Aborted by a newer query: the newer request reports its own outcome.
        if (controller.signal.aborted) return;
        setHits([]);
        setSearchError(
          e instanceof ApiError && e.status === 403
            ? 'Нет права просмотра игроков: поиск недоступен.'
            : `Не удалось найти игроков. ${describeLoadError(e)}`,
        );
      }
    }, 250);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [q]);

  // 2.6.4 — Owner is excluded from the assignable roles set; only the
  // first-login trick or a direct DB modification can grant it.
  const assignableRoles = useMemo(
    () => (roles ?? []).filter((r) => !(r.is_system_role && r.name === 'Owner')),
    [roles],
  );

  async function assign() {
    if (!picked || !roleId) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await apiResult<void>(`/api/v1/players/${picked.id}/role`, {
        method: 'PUT',
        json: buildRoleAssignPayload(roleId, expiresAt, comment),
        discardBody: true,
      });
      if (!r.ok) {
        const e = r.error.jsonBody<{ error?: string }>() ?? {};
        setErr(describeRoleError(e.error, r.error.status));
        return;
      }
      onAssigned();
    } catch {
      setErr(describeLoadError(null));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Назначить роль"
      closeLabel="Закрыть окно"
      // Внутри окна набранный поиск, выбранная роль и комментарий: случайный
      // Escape над заполненной формой стёр бы работу без единого вопроса.
      dismissible={false}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Отмена
          </Button>
          <Button variant="primary" onClick={assign} loading={busy} disabled={!picked || !roleId}>
            Назначить
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err ? (
          <InlineBanner tone="crit" title="Не удалось назначить роль" description={err} />
        ) : null}

        <div className="space-y-1">
          <FieldRow label="Игрок" htmlFor={playerInputId}>
            <TextInput
              id={playerInputId}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPicked(null);
              }}
              placeholder="ник или SteamID64"
            />
          </FieldRow>
          {searchError ? <p className="text-xs text-crit">{searchError}</p> : null}
          {hits.length > 0 && !picked ? (
            <ul className="max-h-40 divide-y divide-line overflow-auto rounded-ctl border border-line">
              {hits.map((h) => (
                <li key={h.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setPicked(h);
                      setHits([]);
                      setQ(h.canonical_name);
                    }}
                    className="flex min-h-8 w-full items-center gap-2 px-2.5 text-left text-xs transition-colors duration-150 hover:bg-raised"
                  >
                    <span>{h.canonical_name}</span>
                    <span className="font-mono text-2xs text-ink-3">{h.steam_id64 ?? ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <FieldRow label="Роль" htmlFor={roleSelectId}>
          <Select id={roleSelectId} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
            <option value="">— выберите —</option>
            {assignableRoles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </FieldRow>

        <FieldRow label="Срок действия" htmlFor={expiresInputId}>
          <RoleExpiryDateField id={expiresInputId} value={expiresAt} onChange={setExpiresAt} />
        </FieldRow>

        <FieldRow
          label="Комментарий"
          htmlFor={commentInputId}
          hint={
            <span id={`${commentInputId}-hint`}>
              Необязательно. Причина выдачи видна другим администраторам в карточке игрока и
              списках.
            </span>
          }
        >
          <Textarea
            id={commentInputId}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            maxLength={512}
            rows={3}
            placeholder="Например: VIP по заявке"
            aria-describedby={`${commentInputId}-hint`}
          />
        </FieldRow>
      </div>
    </Modal>
  );
}
