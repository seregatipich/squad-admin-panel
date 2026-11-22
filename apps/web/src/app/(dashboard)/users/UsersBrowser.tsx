'use client';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { PlayerIdentityCell, PlayerIdLine } from '@/components/PlayerIdentityCell';
import { RoleBadge } from '@/components/RoleBadge';
import { ListCard, ResponsiveList, type RowAction, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  ButtonLink,
  Card,
  DateTime,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  SearchField,
  SegmentedControl,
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
import { HourglassIcon, UserPlusIcon } from '@/components/ui/icons';
import { ApiError, apiFetchWithMeta, apiResult } from '@/lib/api';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { formatRoleExpiryLabel } from '@/lib/role-expiry';
import { useMediaQuery } from '@/lib/use-media-query';
import {
  AssignRoleSheet,
  type AssignTarget,
  capSearchQuery,
  describeRoleError,
} from './AssignRoleSheet';
import {
  formatExpiryShort,
  matchesQuery,
  mergeRows,
  type PlayerRoleRow,
  parseSegment,
  type RoleInfo,
  rolesOfSegment,
  type Segment,
  segmentCount,
} from './player-roles';

/** Кого именно оператор попросил лишить роли — заголовок и текст диалога. */
interface PendingUnassign {
  id: string;
  name: string;
  roleName: string;
}

const SEGMENT_LABEL: Record<Segment, string> = {
  staff: 'Персонал',
  vip: 'VIP',
  all: 'Все',
};

/** Что загружено: строки и курсоры следующих страниц по каждому запросу («роль» или «все»). */
interface ListState {
  rows: PlayerRoleRow[];
  /** Ключ — id роли или '' для запроса без роли; значение — `x-next-cursor`. */
  cursors: Record<string, string>;
  /** «Истекают скоро»: общее число по `x-total-count`, иначе `null`. */
  total: number | null;
}

/** `x-total-count` ответа `/role-assignments`, либо длина страницы без заголовка. */
function totalFromHeaders(headers: Headers, fallback: number): number {
  const header = headers.get('x-total-count');
  if (header === null) return fallback;
  const total = Number(header);
  return Number.isInteger(total) && total >= 0 ? total : fallback;
}

/**
 * «Роли игроков» (спека редизайна §2.F, решения §4a, §4b): `/users` и бывший `/vips` на одной
 * странице с сегментами «Персонал · VIP · Все». Права и API прежние: список — `GET /api/v1/users`
 * (курсор, `q`, одна `role_id`), «Истекают скоро» — `GET /api/v1/role-assignments`. Сегмент из
 * нескольких ролей загружается параллельными запросами по одной роли и сливается на клиенте.
 */
export function UsersBrowser() {
  const params = useSearchParams();
  const [segment, setSegment] = useState<Segment>(() => parseSegment(params?.get('segment')));
  const [filterRoleId, setFilterRoleId] = useState(() => params?.get('role_id') ?? '');
  const [expiringOnly, setExpiringOnly] = useState(() => params?.get('expiring_soon') === 'true');
  const [q, setQ] = useState('');
  const [list, setList] = useState<ListState | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const { me } = useMe();
  const [roleOptions, setRoleOptions] = useState<RoleInfo[] | null>(null);
  const [rolesSettled, setRolesSettled] = useState(false);
  const [expiringCount, setExpiringCount] = useState<number | null>(null);
  const [assign, setAssign] = useState<{ player: AssignTarget | null } | null>(null);
  const [pendingUnassign, setPendingUnassign] = useState<PendingUnassign | null>(null);
  const [unassignBusy, setUnassignBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rolesNotice, setRolesNotice] = useState<string | null>(null);
  const roleFilterId = useId();
  const phone = useMediaQuery('(max-width: 767px)', false);

  const roles = useMemo(() => roleOptions ?? [], [roleOptions]);
  // Без списка ролей (нет role:view) сегменты не посчитать: остаётся «Все», как было на `/users`.
  const segmentsAvailable = roles.length > 0;
  const activeSegment: Segment = segmentsAvailable ? segment : 'all';
  const segmentRoles = useMemo(() => rolesOfSegment(roles, activeSegment), [roles, activeSegment]);
  // Роль из адреса (`/vips?role_id=…`) могла оказаться в другом сегменте — фильтр её не теряет.
  const roleFilter = filterRoleId;

  /** Запросы текущего вида: одна роль, «все» без роли или по запросу на каждую роль сегмента. */
  const targets = useMemo<string[]>(() => {
    if (roleFilter) return [roleFilter];
    if (activeSegment === 'all') return [''];
    return segmentRoles.map((role) => role.id);
  }, [roleFilter, activeSegment, segmentRoles]);

  // Адрес повторяет сегмент и фильтры: ссылку можно отправить, ⌘K «персонал» ведёт сюда же.
  useEffect(() => {
    const url = new URL(window.location.href);
    const set = (key: string, value: string | null) =>
      value ? url.searchParams.set(key, value) : url.searchParams.delete(key);
    set('segment', segment === 'all' ? null : segment);
    set('role_id', filterRoleId || null);
    set('expiring_soon', expiringOnly ? 'true' : null);
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
  }, [segment, filterRoleId, expiringOnly]);

  // Bumped by every list request: an older response must not overwrite a newer one.
  const listGeneration = useRef(0);

  const fetchUsersPage = useCallback(
    async (roleId: string, cursor?: string) => {
      const url = new URL('/api/v1/users', window.location.origin);
      const needle = capSearchQuery(q);
      if (needle) url.searchParams.set('q', needle);
      if (roleId) url.searchParams.set('role_id', roleId);
      if (cursor) url.searchParams.set('cursor', cursor);
      const path = url.toString().replace(window.location.origin, '');
      const r = await fetch(path, { credentials: 'include', cache: 'no-store' });
      if (!r.ok) throw new HttpStatusError(r.status);
      return {
        roleId,
        rows: (await r.json()) as PlayerRoleRow[],
        cursor: r.headers.get('x-next-cursor'),
      };
    },
    [q],
  );

  const fetchExpiring = useCallback(async (roleId: string, limit?: number) => {
    const query = new URLSearchParams({ expiring_soon: 'true' });
    if (roleId) query.set('role_id', roleId);
    if (limit) query.set('limit', String(limit));
    const { data: rows, headers } = await apiFetchWithMeta<PlayerRoleRow[]>(
      `/api/v1/role-assignments?${query}`,
    );
    return { rows, total: totalFromHeaders(headers, rows.length) };
  }, []);

  // `more` is set only by "Показать ещё": the next pages are then appended to the list.
  const load = useCallback(
    async (more?: ListState) => {
      listGeneration.current += 1;
      const generation = listGeneration.current;
      try {
        if (!more && targets.length === 0) {
          setList({ rows: [], cursors: {}, total: expiringOnly ? 0 : null });
          setLoadError(null);
          return;
        }
        if (expiringOnly) {
          const pages = await Promise.all(targets.map((roleId) => fetchExpiring(roleId)));
          if (generation !== listGeneration.current) return;
          setList({
            rows: mergeRows(pages.map((page) => page.rows)).filter((row) => matchesQuery(row, q)),
            cursors: {},
            total: pages.reduce((sum, page) => sum + page.total, 0),
          });
          setLoadError(null);
          return;
        }
        const wanted = more
          ? Object.entries(more.cursors)
          : targets.map((roleId) => [roleId, undefined] as const);
        const pages = await Promise.all(
          wanted.map(([roleId, cursor]) => fetchUsersPage(roleId, cursor)),
        );
        if (generation !== listGeneration.current) return;
        const cursors: Record<string, string> = {};
        for (const page of pages) if (page.cursor) cursors[page.roleId] = page.cursor;
        setList({
          rows: mergeRows([...(more ? [more.rows] : []), ...pages.map((page) => page.rows)]),
          cursors,
          total: null,
        });
        setLoadError(null);
      } catch (e) {
        if (generation !== listGeneration.current) return;
        if (!more) setList(null);
        setLoadError(
          `Не удалось загрузить список пользователей. ${
            e instanceof HttpStatusError || e instanceof ApiError
              ? describeHttpStatus(e.status)
              : describeLoadError(e)
          }`,
        );
      } finally {
        if (generation === listGeneration.current) setLoadingMore(false);
      }
    },
    [targets, expiringOnly, fetchExpiring, fetchUsersPage, q],
  );

  function loadMore() {
    if (!list || Object.keys(list.cursors).length === 0) return;
    setLoadingMore(true);
    void load(list);
  }

  // Пока роли не пришли, сегмент неизвестен: первый запрос ждёт их, чтобы не грузить «Все» зря.
  useEffect(() => {
    if (!rolesSettled) return;
    void load();
  }, [load, rolesSettled]);

  // Счётчик «Истекают скоро» — `x-total-count` тех же запросов с `limit=1`.
  const loadExpiringCount = useCallback(async () => {
    if (!rolesSettled) return;
    try {
      const pages = await Promise.all(targets.map((roleId) => fetchExpiring(roleId, 1)));
      setExpiringCount(pages.reduce((sum, page) => sum + page.total, 0));
    } catch {
      setExpiringCount(null);
    }
  }, [targets, fetchExpiring, rolesSettled]);

  useEffect(() => {
    void loadExpiringCount();
  }, [loadExpiringCount]);

  const loadRoles = useCallback(async () => {
    try {
      const rolesResult = await apiResult<RoleInfo[]>('/api/v1/roles');
      if (rolesResult.ok) {
        setRoleOptions(Array.isArray(rolesResult.data) ? rolesResult.data : []);
      } else {
        setRolesNotice(
          rolesResult.error.status === 403
            ? 'Нет права просмотра ролей: фильтр по роли недоступен.'
            : `Не удалось загрузить список ролей для фильтра. ${describeHttpStatus(rolesResult.error.status)}`,
        );
      }
    } catch (e) {
      setLoadError(`Не удалось загрузить данные страницы. ${describeLoadError(e)}`);
    } finally {
      setRolesSettled(true);
    }
  }, []);

  // The role list does not depend on the filters.
  useEffect(() => {
    void loadRoles();
  }, [loadRoles]);

  const canManage = hasPermission(me, 'user:manage_roles');
  const canViewRoles = hasPermission(me, 'role:view');

  /** После выдачи или снятия меняются строки, счётчики сегментов и «Истекают скоро». */
  function refreshAll() {
    void load();
    void loadExpiringCount();
    void loadRoles();
  }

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
      refreshAll();
    } catch (e) {
      setActionError(describeLoadError(e));
    } finally {
      // Диалог закрывается и после отказа: сообщение об ошибке живёт на
      // странице, а под открытым модальным окном его никто не увидит.
      setPendingUnassign(null);
      setUnassignBusy(false);
    }
  }

  const filtersApplied = q.trim() !== '' || filterRoleId !== '' || expiringOnly;
  const resetProps = filtersApplied
    ? {
        onReset: () => {
          setQ('');
          setFilterRoleId('');
          setExpiringOnly(false);
        },
        resetLabel: 'Сбросить фильтр',
      }
    : {};

  const rows = list?.rows ?? null;
  const knownRoles = useMemo(
    () =>
      new Map((rows ?? []).map((row) => [row.id, { name: row.role.name, color: row.role.color }])),
    [rows],
  );
  const scopeTotal = (() => {
    if (list?.total !== null && list?.total !== undefined) return list.total;
    if (!segmentsAvailable || q.trim() !== '') return null;
    if (roleFilter)
      return roles.find((role) => role.id === roleFilter)?.assigned_users_count ?? null;
    return segmentCount(roles, activeSegment);
  })();
  const truncated = list?.total != null && rows !== null && list.total > rows.length && !q.trim();
  const hasMore = list !== null && Object.keys(list.cursors).length > 0;
  const filterRoles = segmentsAvailable ? segmentRoles : [];

  function rowActions(u: PlayerRoleRow): RowAction[] {
    return [
      { label: 'Профиль игрока', href: `/all-players/${u.id}` },
      ...(canManage
        ? [
            {
              label: 'Назначить другую роль…',
              onSelect: () =>
                setAssign({
                  player: { id: u.id, canonical_name: u.canonical_name, steam_id64: u.steam_id64 },
                }),
            },
            // Owner тоже можно снять, пока есть другой Owner: последнего
            // не отпустит сервер (409 cannot_remove_last_owner).
            {
              label: 'Снять роль…',
              destructive: true,
              onSelect: () =>
                setPendingUnassign({ id: u.id, name: u.canonical_name, roleName: u.role.name }),
            },
          ]
        : []),
    ];
  }

  function expiryCell(u: PlayerRoleRow) {
    const expiry = formatExpiryShort(u.role_expires_at);
    return (
      <span
        className={`whitespace-nowrap ${expiry.soon ? 'text-warn-ink' : 'text-ink-2'}`}
        title={formatRoleExpiryLabel(u.role_expires_at)}
      >
        {expiry.text}
      </span>
    );
  }

  const discordBadge = (u: PlayerRoleRow) =>
    u.discord_linked ? (
      <Badge tone="neutral" size="sm" title="Discord-аккаунт привязан">
        Discord
      </Badge>
    ) : null;

  return (
    <PageContainer>
      <PageHeader
        title="Роли игроков"
        subtitle="Кому выдана роль панели или сервера: персонал и VIP. Срок, комментарий к выдаче, последний визит."
        actions={
          <>
            {canViewRoles ? (
              <ButtonLink href="/settings/groups" variant="secondary">
                Группы и роли
              </ButtonLink>
            ) : null}
            {canManage && !phone ? (
              <Button variant="primary" onClick={() => setAssign({ player: null })}>
                <UserPlusIcon aria-hidden className="size-4" />
                Назначить роль
              </Button>
            ) : null}
          </>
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

      {truncated && list?.total != null && rows ? (
        <InlineBanner
          tone="warn"
          title={`Показаны первые ${rows.length} из ${list.total} игроков.`}
          description="Реестр длиннее одной страницы: сузьте список фильтром по роли."
        />
      ) : null}

      {/* Сегменты — первыми, над поиском; на телефоне во всю ширину (§2.F, макет player-roles). */}
      {segmentsAvailable ? (
        <SegmentedControl
          ariaLabel="Сегмент"
          fill={phone}
          items={(['staff', 'vip', 'all'] as const).map((value) => ({
            value,
            label: SEGMENT_LABEL[value],
            badge: (
              <span className="font-mono text-ink-4 tabular-nums">
                {segmentCount(roles, value)}
              </span>
            ),
          }))}
          value={activeSegment}
          onChange={(value) => {
            setSegment(value as Segment);
            setFilterRoleId('');
          }}
        />
      ) : null}
      <Toolbar
        {...resetProps}
        search={
          <SearchField
            value={q}
            onCommit={setQ}
            label="Поиск по пользователям"
            placeholder="Ник или SteamID64"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            <label htmlFor={roleFilterId} className="sr-only">
              Роль
            </label>
            <Select
              id={roleFilterId}
              value={filterRoleId}
              onChange={(e) => setFilterRoleId(e.target.value)}
              className="w-48"
            >
              <option value="">
                {activeSegment === 'all'
                  ? 'Роль: все'
                  : `Роль: все в «${SEGMENT_LABEL[activeSegment]}»`}
              </option>
              {filterRoles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
              {/* Роль из ссылки `/vips?role_id=…` вне текущего сегмента остаётся выбранной. */}
              {filterRoleId && !filterRoles.some((r) => r.id === filterRoleId)
                ? roles
                    .filter((r) => r.id === filterRoleId)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))
                : null}
            </Select>
            <Button
              aria-pressed={expiringOnly}
              onClick={() => setExpiringOnly((value) => !value)}
              className={expiringOnly ? 'border-accent text-ink' : undefined}
            >
              <HourglassIcon aria-hidden className="size-3.5" />
              Истекают скоро
              {expiringCount !== null ? (
                <span className="font-mono text-ink-3 tabular-nums">{expiringCount}</span>
              ) : null}
            </Button>
          </>
        }
        summary={
          rows !== null
            ? scopeTotal !== null
              ? `${rows.length} из ${scopeTotal}`
              : `Показано: ${rows.length}`
            : undefined
        }
      />

      <Card padding="none">
        {rows === null || me === null ? (
          loadError ? null : (
            <div className="p-3">
              <SkeletonTable rows={6} cols={5} label="Загрузка списка пользователей" />
            </div>
          )
        ) : rows.length === 0 ? (
          <EmptyState
            variant={filtersApplied ? 'filtered' : 'initial'}
            title={filtersApplied ? 'Нет пользователей по фильтру' : 'Роль ещё никому не выдана'}
            description={
              filtersApplied
                ? 'Ни один пользователь не подходит под запрос и выбранные фильтры.'
                : 'Назначьте роль игроку: персоналу — доступ к панели, VIP — слот и тег.'
            }
          />
        ) : (
          <ResponsiveList
            label="Роли игроков"
            framed={false}
            items={rows}
            getKey={(u) => u.id}
            table={
              <Table ariaLabel="Роли игроков">
                <TableHead>
                  <tr>
                    <Th>Игрок</Th>
                    <Th>Роль</Th>
                    <Th>Срок</Th>
                    <Th>Комментарий</Th>
                    <Th>Был(а)</Th>
                    <Th align="right" width="3.5rem">
                      <span className="sr-only">Действия</span>
                    </Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {rows.map((u) => (
                    <TableRow key={u.id} interactive>
                      <Td>
                        <PlayerIdentityCell
                          name={u.canonical_name}
                          href={`/all-players/${u.id}`}
                          playerId={u.steam_id64 ?? u.eos_id}
                          eosId={u.eos_id}
                          extra={discordBadge(u)}
                        />
                      </Td>
                      <Td>
                        <RoleBadge name={u.role.name} color={u.role.color} />
                      </Td>
                      <Td className="text-xs">{expiryCell(u)}</Td>
                      <Td className="text-xs text-ink-3">
                        {u.role_comment ? (
                          <span className="block max-w-56 truncate" title={u.role_comment}>
                            {u.role_comment}
                          </span>
                        ) : (
                          '—'
                        )}
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-ink-3">
                        <DateTime value={u.last_seen_at} />
                      </Td>
                      <Td align="right">
                        <RowActions
                          actions={rowActions(u)}
                          label={`Действия: ${u.canonical_name}`}
                          title={u.canonical_name}
                          cancelLabel="Отмена"
                        />
                      </Td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            }
            renderCard={(u) => (
              <ListCard
                title={u.canonical_name}
                href={`/all-players/${u.id}`}
                status={<RoleBadge name={u.role.name} color={u.role.color} />}
                subtitle={
                  u.steam_id64 || u.eos_id ? (
                    <PlayerIdLine
                      value={(u.steam_id64 ?? u.eos_id) as string}
                      title={u.steam_id64 && u.eos_id ? `EOS ID: ${u.eos_id}` : undefined}
                    />
                  ) : undefined
                }
                meta={
                  <>
                    {expiryCell(u)}
                    <span>
                      был(а) <DateTime value={u.last_seen_at} />
                    </span>
                    {u.role_comment ? (
                      <span className="w-full truncate font-sans">{u.role_comment}</span>
                    ) : null}
                  </>
                }
                actions={
                  <RowActions
                    actions={rowActions(u)}
                    label={`Действия: ${u.canonical_name}`}
                    title={u.canonical_name}
                    cancelLabel="Отмена"
                  />
                }
              />
            )}
          />
        )}
        {hasMore || (rows !== null && rows.length > 0) ? (
          <div className="flex items-center justify-between gap-3 border-t border-line px-3 py-2.5">
            {hasMore ? (
              <Button size="sm" onClick={loadMore} disabled={loadingMore}>
                {loadingMore ? 'Загрузка…' : 'Показать ещё'}
              </Button>
            ) : (
              <span />
            )}
            {segmentsAvailable ? (
              <span className="hidden text-2xs text-ink-4 md:inline">
                Персонал — роль с доступом к панели или к админ-чату в игре · VIP — остальные
              </span>
            ) : null}
          </div>
        ) : null}
      </Card>

      {canManage && phone ? (
        <Button
          variant="primary"
          data-slot="fab"
          onClick={() => setAssign({ player: null })}
          className="fixed right-4 bottom-[calc(var(--bottom-nav-h,0px)+env(safe-area-inset-bottom)+1rem)] z-30 h-11 rounded-full px-5 shadow-lg"
        >
          <UserPlusIcon aria-hidden className="size-4" />
          Назначить
        </Button>
      ) : null}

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
            ? `Игрок «${pendingUnassign.name}» потеряет роль «${pendingUnassign.roleName}» и всё, что она даёт. Роль можно выдать заново в любой момент.`
            : ''
        }
        confirmLabel="Снять роль"
        tone="default"
        busy={unassignBusy}
        onConfirm={() => {
          if (pendingUnassign) void unassign(pendingUnassign);
        }}
      />

      {assign ? (
        <AssignRoleSheet
          initialPlayer={assign.player}
          knownRoles={knownRoles}
          onClose={() => setAssign(null)}
          onAssigned={() => {
            setAssign(null);
            refreshAll();
          }}
        />
      ) : null}
    </PageContainer>
  );
}

/** Неуспешный HTTP-ответ списка: текст ошибки строится из кода, как раньше. */
class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}
