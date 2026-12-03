'use client';

import type { ServerListResponse, ServerOption } from '@squad/shared-types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  FieldRow,
  InlineBanner,
  Modal,
  PageContainer,
  PageHeader,
  PlusIcon,
  SearchField,
  Select,
  SkeletonTable,
  SortableTh,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Textarea,
  TextInput,
  Th,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { ApiError, apiFetch, apiResult } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { useMe } from '@/lib/me-context';
import { useMediaQuery } from '@/lib/use-media-query';
import { useApiResource } from '@/lib/use-polled-resource';
import { pluralize } from '../dashboard/shared';
import {
  type ClanListItem,
  type ClanListSort,
  clansPath,
  toClanPage,
  visibleClans,
} from './clan-list';
import type { SortOrder } from './helpers';
import { clanErrorReason, priorityBadge } from './helpers';
import { PRIORITY_TONE } from './priority-tone';

const NO_SERVERS: ServerOption[] = [];

/** Rows per `GET /clans` page (`ClansQuery.limit`, at most 200); more load by cursor. */
const PAGE_SIZE = 100;

/** Подписи направления сортировки — часть доступного имени заголовка колонки. */
const SORT_DIRECTION_TEXT = { asc: 'по возрастанию', desc: 'по убыванию' } as const;

/** Сортировка карточек на телефоне, где нет заголовков колонок: поле и естественный порядок. */
const PHONE_SORTS: Array<{ value: ClanListSort; label: string; order: SortOrder }> = [
  { value: 'name', label: 'По названию', order: 'asc' },
  { value: 'members', label: 'По участникам', order: 'desc' },
];

export default function ClansPage() {
  const router = useRouter();
  const [data, setData] = useState<{ items: ClanListItem[]; nextCursor: string | null } | null>(
    null,
  );
  const [loadingMore, setLoadingMore] = useState(false);
  // Server names are a display nicety only, and a failed /me read leaves the create button hidden.
  const serversResource = useApiResource<ServerListResponse>('/api/v1/servers');
  const servers = serversResource.data?.items ?? NO_SERVERS;
  const canManageClans = useMe().me?.can_manage_clans ?? false;
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<ClanListSort>('name');
  const [order, setOrder] = useState<SortOrder>('asc');
  const [createOpen, setCreateOpen] = useState(false);
  // §2.F (P3): на телефоне вместо таблицы — карточки «ВДВ Север · VDV · 8 участников».
  const phone = useMediaQuery('(max-width: 767px)', false);

  // garnison-backend `GET /clans` знает только `source`, `cursor` и `limit` (ClansQuery):
  // поиск и сортировка идут по уже загруженным строкам, «Показать ещё» берёт следующую страницу.
  const latestLoadRef = useRef(0);
  const load = useCallback(async (cursor: string | null = null) => {
    const requestId = ++latestLoadRef.current;
    if (cursor) setLoadingMore(true);
    try {
      const page = toClanPage(await apiFetch<unknown>(clansPath(PAGE_SIZE, cursor)));
      if (latestLoadRef.current !== requestId) return;
      setData((prev) =>
        cursor && prev
          ? { items: [...prev.items, ...page.items], nextCursor: page.nextCursor }
          : page,
      );
      setErr(null);
    } catch (e) {
      if (latestLoadRef.current !== requestId) return;
      setErr(
        e instanceof ApiError ? `Не удалось загрузить кланы (${e.status})` : describeLoadError(e),
      );
    } finally {
      if (latestLoadRef.current === requestId) setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(
    () => (data ? visibleClans(data.items, q, sort, order) : []),
    [data, q, sort, order],
  );

  // Повторное нажатие по активной колонке разворачивает порядок, другая колонка начинает с возрастания.
  const changeSort = useCallback(
    (key: string) => {
      const field = key as ClanListSort;
      if (field === sort) {
        setOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
        return;
      }
      setSort(field);
      setOrder('asc');
    },
    [sort],
  );

  const loading = data === null && err === null;
  const searching = q.trim().length > 0;
  const resetProps: ToolbarProps = searching
    ? { onReset: () => setQ(''), resetLabel: 'Сбросить фильтр' }
    : {};

  return (
    <PageContainer>
      <PageHeader
        title="Кланы"
        subtitle="Директория кланов: состав, слоты приоритета и привязка к серверу."
        actions={
          canManageClans ? (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <PlusIcon />
              Создать клан
            </Button>
          ) : null
        }
      />

      {err ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить кланы"
          description={err}
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={q}
            onCommit={setQ}
            label="Поиск по кланам"
            placeholder="Название или тег"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          phone ? (
            <Select
              aria-label="Сортировка"
              size="sm"
              value={sort}
              onChange={(event) => {
                const next = PHONE_SORTS.find((entry) => entry.value === event.target.value);
                if (!next) return;
                setSort(next.value);
                setOrder(next.order);
              }}
            >
              {PHONE_SORTS.map((entry) => (
                <option key={entry.value} value={entry.value}>
                  {entry.label}
                </option>
              ))}
            </Select>
          ) : undefined
        }
        {...resetProps}
        summary={data ? `Найдено ${rows.length}${data.nextCursor ? '+' : ''}` : undefined}
      />

      {loading ? (
        <Card padding="none">
          <SkeletonTable rows={8} cols={5} label="Загружаем кланы" />
        </Card>
      ) : !data ? null : rows.length === 0 ? (
        <Card padding="none">
          <EmptyState
            variant={searching ? 'filtered' : 'initial'}
            title={searching ? 'Ничего не нашлось' : 'Кланы ещё не созданы'}
            description={
              searching
                ? 'Ни один клан не подходит под запрос.'
                : 'Создайте первый клан, чтобы вести ростер и раздавать слоты приоритета.'
            }
            action={
              searching ? <Button onClick={() => setQ('')}>Сбросить фильтр</Button> : undefined
            }
          />
        </Card>
      ) : phone ? (
        <Card padding="none">
          <ul aria-label="Кланы" className="divide-y divide-line">
            {rows.map((clan) => {
              const badge = priorityBadge(clan.priority_expires_at);
              return (
                <li key={clan.id}>
                  <Link
                    href={`/clans/${clan.id}`}
                    className="flex flex-col gap-1 px-4 py-3 text-ink no-underline hover:bg-raised"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[13px] font-medium">{clan.name}</span>
                      {clan.tag ? <Badge size="sm">{clan.tag}</Badge> : null}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                      <span className="tabular-nums">
                        {clan.member_count}{' '}
                        {pluralize(clan.member_count, 'участник', 'участника', 'участников')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <Badge size="sm" tone={PRIORITY_TONE[badge.tone]}>
                        {badge.label}
                      </Badge>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : (
        <Card padding="none">
          <Table ariaLabel="Кланы">
            <TableHead>
              <TableRow>
                <SortableTh
                  sortKey="name"
                  activeKey={sort}
                  direction={order}
                  onSort={changeSort}
                  label="Название"
                  directionText={SORT_DIRECTION_TEXT}
                />
                <Th>Тег</Th>
                <SortableTh
                  sortKey="members"
                  activeKey={sort}
                  direction={order}
                  onSort={changeSort}
                  label="Участников"
                  directionText={SORT_DIRECTION_TEXT}
                  align="right"
                />
                <Th>Срок приоритета</Th>
                <Th>Источник</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((clan) => {
                const badge = priorityBadge(clan.priority_expires_at);
                return (
                  <TableRow key={clan.id} interactive>
                    <Td>
                      <Link
                        href={`/clans/${clan.id}`}
                        className="font-medium text-accent no-underline hover:brightness-110"
                      >
                        {clan.name}
                      </Link>
                    </Td>
                    <Td>{clan.tag ? <Badge size="sm">{clan.tag}</Badge> : '—'}</Td>
                    <Td numeric>{clan.member_count}</Td>
                    <Td>
                      <Badge tone={PRIORITY_TONE[badge.tone]}>{badge.label}</Badge>
                    </Td>
                    <Td className="text-ink-2">
                      {clan.source === 'rnsquadjs' ? 'RNSquadJS' : 'Панель'}
                    </Td>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      {data?.nextCursor ? (
        <div className="flex justify-center">
          <Button onClick={() => void load(data.nextCursor)} loading={loadingMore}>
            Показать ещё
          </Button>
        </div>
      ) : null}

      <CreateClanModal
        open={createOpen}
        servers={servers}
        onClose={() => setCreateOpen(false)}
        onCreated={(id) => router.push(`/clans/${id}`)}
      />
    </PageContainer>
  );
}

interface CreateClanForm {
  name: string;
  description: string;
  tags: string;
  max_priority_slots: string;
  primary_server_id: string;
  is_public: boolean;
}

const EMPTY_CREATE_FORM: CreateClanForm = {
  name: '',
  description: '',
  tags: '',
  max_priority_slots: '10',
  primary_server_id: '',
  is_public: false,
};

function CreateClanModal({
  open,
  servers,
  onClose,
  onCreated,
}: {
  open: boolean;
  servers: ServerOption[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [form, setForm] = useState<CreateClanForm>(EMPTY_CREATE_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The modal stays mounted between opens, so reset the form fields and stale error banner here.
  useEffect(() => {
    if (open) {
      setForm(EMPTY_CREATE_FORM);
      setError(null);
    }
  }, [open]);

  const submit = useCallback(async () => {
    // Enter submits without the footer button's `loading` guard, so a second press would create the clan twice.
    if (submitting) return;
    const name = form.name.trim();
    if (!name) {
      setError('Название не может быть пустым.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const tags = form.tags
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    const slots = Number.parseInt(form.max_priority_slots, 10);
    try {
      const result = await apiResult<{ id: string }>('/api/v1/clans', {
        method: 'POST',
        json: {
          name,
          description: form.description.trim() ? form.description.trim() : null,
          tags,
          max_priority_slots: Number.isFinite(slots) ? slots : undefined,
          primary_server_id: form.primary_server_id || null,
          is_public: form.is_public,
        },
      });
      if (!result.ok) {
        setError(`Не удалось создать клан: ${clanErrorReason(result.error.codeOrStatus())}`);
        return;
      }
      onCreated(result.data.id);
    } catch (e) {
      setError(describeLoadError(e));
    } finally {
      setSubmitting(false);
    }
  }, [form, onCreated, submitting]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Новый клан"
      closeLabel="Закрыть"
      dismissible={!submitting}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Отмена
          </Button>
          {/* Подтверждающая кнопка — справа, как требует HIG. Подвал диалога
              лежит вне `<form>`, поэтому отправку он запускает тем же
              обработчиком, что и Enter в поле. */}
          <Button
            variant="primary"
            onClick={() => void submit()}
            loading={submitting}
            disabled={!form.name.trim()}
          >
            Создать
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-4"
      >
        {error ? <InlineBanner tone="crit" title="Клан не создан" description={error} /> : null}

        <FieldRow label="Название">
          <TextInput
            value={form.name}
            maxLength={32}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          />
        </FieldRow>

        <FieldRow label="Описание" hint="Необязательно.">
          <Textarea
            value={form.description}
            maxLength={2000}
            rows={3}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
          />
        </FieldRow>

        <FieldRow label="Теги через запятую">
          <TextInput
            value={form.tags}
            placeholder="напр. TAG, ALT"
            onChange={(e) => setForm((f) => ({ ...f, tags: e.target.value }))}
          />
        </FieldRow>

        <div className="grid grid-cols-2 gap-3">
          <FieldRow label="Слотов приоритета">
            <TextInput
              type="number"
              min={0}
              max={999}
              value={form.max_priority_slots}
              onChange={(e) => setForm((f) => ({ ...f, max_priority_slots: e.target.value }))}
            />
          </FieldRow>
          <FieldRow label="Основной сервер">
            <Select
              value={form.primary_server_id}
              onChange={(e) => setForm((f) => ({ ...f, primary_server_id: e.target.value }))}
            >
              <option value="">Без привязки</option>
              {servers.map((server) => (
                <option key={server.id} value={server.id}>
                  {server.display_name}
                </option>
              ))}
            </Select>
          </FieldRow>
        </div>

        <div className="flex flex-wrap gap-4">
          <Checkbox
            label="Публичный клан"
            checked={form.is_public}
            onChange={(e) => setForm((f) => ({ ...f, is_public: e.target.checked }))}
          />
        </div>
      </form>
    </Modal>
  );
}
