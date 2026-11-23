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
  Pagination,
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
import type { ClanSortField, SortOrder } from './helpers';
import { clanErrorReason, priorityBadge } from './helpers';
import { PRIORITY_TONE } from './priority-tone';

const NO_SERVERS: ServerOption[] = [];

interface Clan {
  id: string;
  name: string;
  tags: string[];
  description: string | null;
  member_count: number;
  priority_count: number;
  max_priority_slots: number;
  priority_expires_at: string | null;
  is_public: boolean;
  primary_server_id: string | null;
}

interface ClansResponse {
  items: Clan[];
  total: number;
}

const PAGE_SIZE = 25;

/** Подписи направления сортировки — часть доступного имени заголовка колонки. */
const SORT_DIRECTION_TEXT = { asc: 'по возрастанию', desc: 'по убыванию' } as const;

/** Сортировка карточек на телефоне, где нет заголовков колонок: поле и естественный порядок. */
const PHONE_SORTS: Array<{ value: ClanSortField; label: string; order: SortOrder }> = [
  { value: 'name', label: 'По названию', order: 'asc' },
  { value: 'members', label: 'По участникам', order: 'desc' },
  { value: 'priority', label: 'По приоритету', order: 'desc' },
];

export default function ClansPage() {
  const router = useRouter();
  const [data, setData] = useState<ClansResponse | null>(null);
  // Server names are a display nicety only, and a failed /me read leaves the create button hidden.
  const serversResource = useApiResource<ServerListResponse>('/api/v1/servers');
  const servers = serversResource.data?.items ?? NO_SERVERS;
  const canManageClans = useMe().me?.can_manage_clans ?? false;
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<ClanSortField>('name');
  const [order, setOrder] = useState<SortOrder>('asc');
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);
  // §2.F (P3): на телефоне вместо таблицы — карточки «ВДВ Север · VDV · 8 участников · приоритет 3/12».
  const phone = useMediaQuery('(max-width: 767px)', false);

  // Only the newest request may update the table, so a slow earlier response cannot overwrite a fresher one.
  const latestLoadRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++latestLoadRef.current;
    const query = new URLSearchParams({
      sort,
      order,
      page: String(page),
      limit: String(PAGE_SIZE),
    });
    if (q.trim().length > 0) query.set('q', q.trim());
    try {
      const body = await apiFetch<ClansResponse>(`/api/v1/clans?${query.toString()}`);
      if (latestLoadRef.current !== requestId) return;
      setData(body);
      setErr(null);
    } catch (e) {
      if (latestLoadRef.current !== requestId) return;
      setErr(
        e instanceof ApiError ? `Не удалось загрузить кланы (${e.status})` : describeLoadError(e),
      );
    }
  }, [q, sort, order, page]);

  useEffect(() => {
    void load();
  }, [load]);

  const serverNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const server of servers) map.set(server.id, server.display_name);
    return map;
  }, [servers]);

  // Смена запроса или сортировки возвращает на первую страницу.
  // biome-ignore lint/correctness/useExhaustiveDependencies: q, sort and order are the triggers, not values read in the effect
  useEffect(() => {
    setPage(1);
  }, [q, sort, order]);

  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));

  // Повторное нажатие по активной колонке разворачивает порядок, другая колонка начинает с возрастания.
  const changeSort = useCallback(
    (key: string) => {
      const field = key as ClanSortField;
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
        summary={data ? `Найдено ${data.total}` : undefined}
      />

      {loading ? (
        <Card padding="none">
          <SkeletonTable rows={8} cols={6} label="Загружаем кланы" />
        </Card>
      ) : !data ? null : data.items.length === 0 ? (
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
            {data.items.map((clan) => {
              const badge = priorityBadge(clan.priority_expires_at);
              return (
                <li key={clan.id}>
                  <Link
                    href={`/clans/${clan.id}`}
                    className="flex flex-col gap-1 px-4 py-3 text-ink no-underline hover:bg-raised"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[13px] font-medium">{clan.name}</span>
                      {clan.tags.map((tag) => (
                        <Badge key={tag} size="sm">
                          {tag}
                        </Badge>
                      ))}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
                      <span className="tabular-nums">
                        {clan.member_count}{' '}
                        {pluralize(clan.member_count, 'участник', 'участника', 'участников')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        приоритет {clan.priority_count}/{clan.max_priority_slots}
                      </span>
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
                <Th>Теги</Th>
                <SortableTh
                  sortKey="members"
                  activeKey={sort}
                  direction={order}
                  onSort={changeSort}
                  label="Участников"
                  directionText={SORT_DIRECTION_TEXT}
                  align="right"
                />
                <SortableTh
                  sortKey="priority"
                  activeKey={sort}
                  direction={order}
                  onSort={changeSort}
                  label="Приоритет"
                  directionText={SORT_DIRECTION_TEXT}
                  align="right"
                />
                <Th>Срок приоритета</Th>
                <Th>Основной сервер</Th>
              </TableRow>
            </TableHead>
            <TableBody>
              {data.items.map((clan) => {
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
                    <Td>
                      <div className="flex flex-wrap items-center gap-1">
                        {clan.tags.map((tag) => (
                          <Badge key={tag} size="sm">
                            {tag}
                          </Badge>
                        ))}
                      </div>
                    </Td>
                    <Td numeric>{clan.member_count}</Td>
                    <Td numeric className="text-ink-2">
                      {clan.priority_count} / {clan.max_priority_slots}
                    </Td>
                    <Td>
                      <Badge tone={PRIORITY_TONE[badge.tone]}>{badge.label}</Badge>
                    </Td>
                    <Td className="text-ink-2">
                      {clan.primary_server_id
                        ? (serverNameById.get(clan.primary_server_id) ?? '—')
                        : '—'}
                    </Td>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}

      {pageCount > 1 ? (
        <div className="flex justify-end">
          <Pagination
            page={Math.min(page, pageCount)}
            pageCount={pageCount}
            onChange={setPage}
            labels={{
              previous: 'Назад',
              next: 'Вперёд',
              page: (current, of) => `Стр. ${current} из ${of}`,
            }}
          />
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
