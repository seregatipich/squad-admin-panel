'use client';

import {
  BANNED_NAME_MATCH_TYPES,
  type BannedNameMatchType,
} from '@squad/shared-config/banned-names';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  type BannedNameRule,
  type BannedNameRuleFormState,
  BannedNameRuleModal,
} from '@/components/BannedNameRuleModal';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import { ListCard, ResponsiveList, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Button,
  Card,
  EmptyState,
  InlineBanner,
  PageContainer,
  PageHeader,
  Pagination,
  PlusIcon,
  SearchField,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  Toolbar,
  type ToolbarProps,
} from '@/components/ui';
import { apiFetch, apiSend } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import {
  BANNED_NAME_ACTION_LABELS,
  BannedNameRuleRow,
  BannedNameRuleStatus,
  BannedNameRulesHead,
  bannedNameRuleActions,
  MATCH_TYPE_LABELS,
} from './BannedNameRuleRow';

interface ListResponse {
  items: BannedNameRule[];
}

const PAGE_SIZE = 50;

export default function BannedNamesPage() {
  const { me } = useMe();
  const canManage = hasPermission(me, 'bans:rules_manage');
  const canMutate = canManage;
  const canDelete = canManage;
  const showActions = canManage;
  const [allRows, setAllRows] = useState<BannedNameRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [search, setSearch] = useState('');
  const [matchTypeFilter, setMatchTypeFilter] = useState<'' | BannedNameMatchType>('');
  const [activeFilter, setActiveFilter] = useState<'' | 'true' | 'false'>('');
  const [page, setPage] = useState(1);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [modalInitial, setModalInitial] = useState<Partial<BannedNameRuleFormState>>({});
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BannedNameRule | null>(null);

  const typeFilterId = useId();
  const activeFilterId = useId();

  const searchParams = useSearchParams();
  const highlightedRuleId = searchParams.get('rule');

  const latestLoadRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++latestLoadRef.current;
    try {
      // GET /banned-names returns `{items}` and takes no query (routes.rs:233, 1060).
      const body = await apiFetch<ListResponse>('/api/v1/banned-names');
      if (requestId !== latestLoadRef.current) return;
      setAllRows(Array.isArray(body.items) ? body.items : []);
      setMsg((current) => (current?.kind === 'err' ? null : current));
    } catch (e) {
      if (requestId !== latestLoadRef.current) return;
      setAllRows([]);
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      if (requestId === latestLoadRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = allRows.filter((rule) => {
    if (search.trim() && !rule.pattern.toLowerCase().includes(search.trim().toLowerCase())) {
      return false;
    }
    if (matchTypeFilter && rule.mode !== matchTypeFilter) return false;
    if (activeFilter === 'true' && !rule.enabled) return false;
    if (activeFilter === 'false' && rule.enabled) return false;
    return true;
  });
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const rows = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);
  const filtersApplied = search.trim() !== '' || matchTypeFilter !== '' || activeFilter !== '';

  function resetFilters() {
    setPage(1);
    setSearch('');
    setMatchTypeFilter('');
    setActiveFilter('');
  }

  // Слот сброса у `Toolbar` — пара «обработчик + подпись» или ничего; объект собирается заранее.
  const resetProps: ToolbarProps = filtersApplied
    ? { onReset: resetFilters, resetLabel: 'Сбросить фильтр' }
    : {};

  const createButton = canMutate ? (
    <Button variant="primary" onClick={openCreate}>
      <PlusIcon />
      Создать правило
    </Button>
  ) : null;

  function openCreate() {
    setEditingId(null);
    setModalInitial({});
    setMsg(null);
    setModalOpen(true);
  }

  function openEdit(rule: BannedNameRule) {
    setEditingId(rule.id);
    setModalInitial({
      pattern: rule.pattern,
      match_type: rule.mode,
      action: rule.action,
      reason: rule.kick_message ?? '',
      is_active: rule.enabled,
    });
    setMsg(null);
    setModalOpen(true);
  }

  async function handleSaved() {
    setModalOpen(false);
    setMsg({ kind: 'ok', text: editingId ? 'Правило обновлено.' : 'Правило добавлено.' });
    await load();
  }

  async function remove(rule: BannedNameRule) {
    setDeletingId(rule.id);
    setMsg(null);
    try {
      await apiSend(`/api/v1/banned-names/${rule.id}`, { method: 'DELETE' });
      setPendingDelete(null);
      setMsg({ kind: 'ok', text: 'Правило удалено.' });
      await load();
    } catch (e) {
      setPendingDelete(null);
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <PageContainer>
      <PageHeader
        title="Баны ников"
        subtitle={
          <span title="Тип матчинга — точное совпадение, вхождение подстроки или регулярное выражение; регистр игнорируется для точного совпадения и вхождения.">
            Ники, которые проверяются при подключении игрока.
          </span>
        }
      />

      {msg?.kind === 'ok' ? (
        <InlineBanner
          tone="good"
          title={msg.text}
          onDismiss={() => setMsg(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}
      {msg?.kind === 'err' ? (
        <RequestErrorBanner message={msg.text} onRetry={() => void load()} />
      ) : null}

      <Toolbar
        search={
          <SearchField
            value={search}
            onCommit={(next) => {
              setPage(1);
              setSearch(next);
            }}
            label="Поиск по паттерну"
            placeholder="напр. isis"
            clearLabel="Очистить поиск"
          />
        }
        filters={
          <>
            <label htmlFor={typeFilterId} className="text-xs text-ink-3">
              Тип
            </label>
            <Select
              id={typeFilterId}
              value={matchTypeFilter}
              onChange={(e) => {
                setPage(1);
                setMatchTypeFilter(e.target.value as '' | BannedNameMatchType);
              }}
            >
              <option value="">Все</option>
              {BANNED_NAME_MATCH_TYPES.map((t) => (
                <option key={t} value={t}>
                  {MATCH_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
            <label htmlFor={activeFilterId} className="text-xs text-ink-3">
              Статус
            </label>
            <Select
              id={activeFilterId}
              value={activeFilter}
              onChange={(e) => {
                setPage(1);
                setActiveFilter(e.target.value as '' | 'true' | 'false');
              }}
            >
              <option value="">Все</option>
              <option value="true">Активные</option>
              <option value="false">Отключённые</option>
            </Select>
          </>
        }
        {...resetProps}
        summary={`Всего: ${total}`}
        actions={createButton}
      />

      <Card padding="none">
        {loading ? (
          <div className="p-3">
            <SkeletonTable rows={6} cols={showActions ? 6 : 5} label="Загрузка правил" />
          </div>
        ) : rows.length === 0 ? (
          msg?.kind === 'err' ? null : (
            <EmptyState
              variant={filtersApplied ? 'filtered' : 'initial'}
              title={filtersApplied ? 'Ничего не нашлось' : 'Правил пока нет'}
              description={
                filtersApplied
                  ? 'Ни одно правило не подходит под запрос и выбранные фильтры.'
                  : 'Чёрный список ников пуст: ни одно правило ещё не заведено.'
              }
              action={
                filtersApplied ? (
                  <Button onClick={resetFilters}>Сбросить фильтр</Button>
                ) : (
                  createButton
                )
              }
            />
          )
        ) : (
          <ResponsiveList
            label="Правила чёрного списка ников"
            items={rows}
            getKey={(rule) => String(rule.id)}
            framed={false}
            renderCard={(rule) => (
              // §2.C mobile: «`advert` · Вхождение → Кик · 4 срабатывания».
              <ListCard
                title={<span className="break-all font-mono text-xs">{rule.pattern}</span>}
                status={<BannedNameRuleStatus rule={rule} />}
                subtitle={`${MATCH_TYPE_LABELS[rule.mode]} → ${BANNED_NAME_ACTION_LABELS[rule.action]}`}
                meta={rule.kick_message ?? undefined}
                actions={
                  <RowActions
                    actions={bannedNameRuleActions({
                      rule,
                      canMutate,
                      canDelete,
                      deleting: deletingId === rule.id,
                      onEdit: openEdit,
                      onDelete: setPendingDelete,
                    })}
                    label={`Действия: ${rule.pattern}`}
                    title={rule.pattern}
                    cancelLabel="Отмена"
                  />
                }
              />
            )}
            table={
              <Table ariaLabel="Правила чёрного списка ников">
                <BannedNameRulesHead showActions={showActions} />
                <TableBody>
                  {rows.map((rule) => (
                    <BannedNameRuleRow
                      key={rule.id}
                      rule={rule}
                      highlighted={highlightedRuleId === String(rule.id)}
                      showActions={showActions}
                      canMutate={canMutate}
                      canDelete={canDelete}
                      deleting={deletingId === rule.id}
                      onEdit={openEdit}
                      onDelete={setPendingDelete}
                    />
                  ))}
                </TableBody>
              </Table>
            }
          />
        )}
      </Card>

      {/* Пустая страница за пределами выдачи — не повод отнимать навигацию:
          иначе с page=2, опустевшей после удаления, некуда вернуться. */}
      {!loading && total > 0 && (totalPages > 1 || page > 1) ? (
        <div className="flex justify-end">
          <Pagination
            page={page}
            pageCount={totalPages}
            onChange={setPage}
            allowJump
            labels={{
              previous: 'Назад',
              next: 'Вперёд',
              page: (current, of) => `Стр. ${current} из ${of}`,
            }}
          />
        </div>
      ) : null}

      <BannedNameRuleModal
        open={modalOpen}
        editingId={editingId}
        initial={modalInitial}
        canLift={canManage}
        onClose={() => setModalOpen(false)}
        onSaved={() => void handleSaved()}
      />

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить правило"
        body={
          <>
            Правило «{pendingDelete?.pattern}» перестанет проверяться при подключении игроков.
            Отменить удаление нельзя.
          </>
        }
        confirmLabel="Удалить правило"
        busy={pendingDelete !== null && deletingId === pendingDelete.id}
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete);
        }}
      />
    </PageContainer>
  );
}
