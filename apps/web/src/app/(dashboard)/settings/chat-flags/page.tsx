'use client';
import { useCallback, useEffect, useId, useState } from 'react';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import { EntitySheet, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  EmptyState,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  PlusIcon,
  SearchField,
  SegmentedControl,
  Select,
  SkeletonTable,
  Switch,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
  Toolbar,
} from '@/components/ui';
import { ApiError, apiFetch, apiSend } from '@/lib/api';
import {
  CHAT_FLAG_LOCALES,
  CHAT_FLAG_PATTERN_TYPES,
  type ChatFlagLocale,
  type ChatFlagPatternType,
  type ChatFlagRule,
  countEnabled,
  LOCALE_LABELS,
  PATTERN_TYPE_LABELS,
  type ReindexSummary,
  summarizeReindex,
} from '@/lib/chatFlags';
import { describeLoadError } from '@/lib/load-error';
import { useLatestRequest } from '@/lib/use-latest-request';

interface DraftForm {
  pattern: string;
  patternType: ChatFlagPatternType;
  locale: ChatFlagLocale;
  enabled: boolean;
}

const EMPTY_DRAFT: DraftForm = {
  pattern: '',
  patternType: 'word',
  locale: 'all',
  enabled: true,
};

/** Russian text for the machine codes the chat-flag rules API answers with. */
const CHAT_FLAG_ERROR_TEXT: Record<string, string> = {
  rule_already_exists: 'Такое правило уже существует.',
  rule_not_found: 'Правило не найдено — возможно, его уже удалили.',
  reindex_in_progress: 'Переиндексация уже выполняется — дождитесь её завершения.',
  forbidden: 'Недостаточно прав.',
  unauthenticated: 'Сессия истекла, войдите заново.',
};

/** Приводит сырой ввод поля «Дней назад» к целому числу в диапазоне 1..365. */
function clampReindexDays(raw: string): number {
  return Math.min(365, Math.max(1, Math.trunc(Number(raw) || 1)));
}

export default function ChatFlagsPage() {
  const [rules, setRules] = useState<ChatFlagRule[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [reindexDaysInput, setReindexDaysInput] = useState('7');
  const [pendingDelete, setPendingDelete] = useState<ChatFlagRule | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | 'on' | 'off'>('all');

  const patternId = useId();

  const startRequest = useLatestRequest();
  /** Resolves to `false` when a newer read replaced this one, so the caller drops its result too. */
  const loadRules = useCallback(async (): Promise<boolean> => {
    const request = startRequest();
    try {
      const body = await apiFetch<{ items: ChatFlagRule[]; can_mutate?: unknown }>(
        '/api/v1/settings/chat-flag-rules',
        request,
      );
      if (request.signal.aborted) return false;
      setRules(body.items);
      setCanEdit(Boolean(body.can_mutate));
      return true;
    } catch (e) {
      if (request.signal.aborted) return false;
      throw e;
    }
  }, [startRequest]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      if (!(await loadRules())) return;
      setMsg(null);
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
    }
    setLoading(false);
  }, [loadRules]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  function resetDraft() {
    setDraft(EMPTY_DRAFT);
    setEditingId(null);
  }

  function startCreate() {
    resetDraft();
    setMsg(null);
    setSheetOpen(true);
  }

  function startEdit(rule: ChatFlagRule) {
    setSheetOpen(true);
    setEditingId(rule.id);
    setDraft({
      pattern: rule.pattern,
      patternType: rule.pattern_type,
      locale: rule.locale,
      enabled: rule.enabled,
    });
    setMsg(null);
  }

  async function submitDraft() {
    if (!draft.pattern.trim()) {
      setMsg({ kind: 'err', text: 'Укажите паттерн правила.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    const payload = {
      pattern: draft.pattern.trim(),
      pattern_type: draft.patternType,
      locale: draft.locale,
      enabled: draft.enabled,
    };
    try {
      await apiSend(
        editingId
          ? `/api/v1/settings/chat-flag-rules/${editingId}`
          : '/api/v1/settings/chat-flag-rules',
        { method: editingId ? 'PATCH' : 'POST', json: payload },
      );
      await loadRules();
      resetDraft();
      setSheetOpen(false);
      setMsg({ kind: 'ok', text: editingId ? 'Правило обновлено.' : 'Правило создано.' });
    } catch (e) {
      if (e instanceof ApiError) {
        const body = e.jsonBody<Record<string, unknown>>() ?? {};
        let text = CHAT_FLAG_ERROR_TEXT[String(body.error)] ?? describeLoadError(e);
        if (e.status === 422) text = `Недопустимый паттерн: ${body.detail ?? 'ошибка валидации'}`;
        else if (e.status === 409) text = 'Такое правило уже существует.';
        setMsg({ kind: 'err', text });
        return;
      }
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function setRuleEnabled(rule: ChatFlagRule, enabled: boolean) {
    setBusy(true);
    setMsg(null);
    try {
      await apiSend(`/api/v1/settings/chat-flag-rules/${rule.id}`, {
        method: 'PATCH',
        json: { enabled },
      });
      await loadRules();
    } catch (e) {
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function deleteRule(rule: ChatFlagRule) {
    setBusy(true);
    setMsg(null);
    try {
      await apiSend(`/api/v1/settings/chat-flag-rules/${rule.id}`, { method: 'DELETE' });
      if (editingId === rule.id) resetDraft();
      setPendingDelete(null);
      await loadRules();
      setMsg({ kind: 'ok', text: 'Правило удалено.' });
    } catch (e) {
      setPendingDelete(null);
      setMsg({ kind: 'err', text: describeLoadError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function runReindex() {
    setBusy(true);
    setMsg(null);
    try {
      const summary = await apiFetch<ReindexSummary>('/api/v1/settings/chat-flag-rules/reindex', {
        method: 'POST',
        json: { days: clampReindexDays(reindexDaysInput) },
      });
      setMsg({ kind: 'ok', text: summarizeReindex(summary) });
    } catch (e) {
      const text =
        e instanceof ApiError && e.status === 409
          ? 'Переиндексация уже выполняется — дождитесь её завершения.'
          : describeLoadError(e);
      setMsg({ kind: 'err', text });
    } finally {
      setBusy(false);
    }
  }

  const needle = query.trim().toLowerCase();
  const shownRules = rules.filter(
    (rule) =>
      (status === 'all' || rule.enabled === (status === 'on')) &&
      (!needle || rule.pattern.toLowerCase().includes(needle)),
  );
  const enabledCount = countEnabled(rules);
  const sheetError = sheetOpen && msg?.kind === 'err' ? msg.text : null;

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Флаги чата"
        subtitle="Совпавшие сообщения помечаются в «Чате»."
        subtitleDetails="Сообщение помечается, если совпало с правилом. Новые проверяются при записи, историю пере-помечает переиндексация."
        meta={loading ? undefined : `Включено ${enabledCount} из ${rules.length}`}
        actions={
          canEdit && !loading ? (
            <Button variant="primary" onClick={startCreate}>
              <PlusIcon />
              Создать правило
            </Button>
          ) : undefined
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
      {msg?.kind === 'err' && !sheetOpen ? (
        <RequestErrorBanner message={msg.text} onRetry={() => void loadAll()} />
      ) : null}

      {/* Реестр (спека §1.5, макет settings-registry-sheet-desktop.png): список сначала,
          создание и правка — в Sheet справа (на телефоне — Drawer снизу). */}
      {rules.length > 0 ? (
        <Toolbar
          search={
            <SearchField
              value={query}
              onCommit={setQuery}
              delay={0}
              label="Поиск по паттерну"
              placeholder="Паттерн"
              clearLabel="Очистить поиск"
            />
          }
          filters={
            <SegmentedControl
              ariaLabel="Статус правил"
              size="sm"
              value={status}
              onChange={(value) => setStatus(value as 'all' | 'on' | 'off')}
              items={[
                { value: 'all', label: `Все ${rules.length}` },
                { value: 'on', label: `Включённые ${enabledCount}` },
                { value: 'off', label: `Выключенные ${rules.length - enabledCount}` },
              ]}
            />
          }
        />
      ) : null}

      <Card padding="none">
        {loading ? (
          <div className="p-3">
            <SkeletonTable rows={6} cols={canEdit ? 6 : 5} label="Загрузка правил" />
          </div>
        ) : rules.length === 0 ? (
          <EmptyState
            title="Правил пока нет"
            description="Заведите первое правило — воркер начнёт помечать новые сообщения сразу после сохранения."
            action={
              canEdit ? (
                <Button variant="primary" onClick={startCreate}>
                  <PlusIcon />
                  Создать правило
                </Button>
              ) : null
            }
          />
        ) : shownRules.length === 0 ? (
          <EmptyState
            variant="filtered"
            title="Ничего не нашлось"
            description="Ни одно правило не подходит под запрос."
            action={
              <Button
                onClick={() => {
                  setQuery('');
                  setStatus('all');
                }}
              >
                Сбросить фильтр
              </Button>
            }
          />
        ) : (
          <Table ariaLabel="Правила пометки чата">
            <TableHead>
              <tr>
                <Th>Паттерн</Th>
                <Th>Тип</Th>
                <Th className="max-sm:hidden">Язык</Th>
                <Th>Статус</Th>
                <Th className="max-sm:hidden">Кто добавил</Th>
                {canEdit ? (
                  <Th align="right">
                    <span className="sr-only">Действия</span>
                  </Th>
                ) : null}
              </tr>
            </TableHead>
            <TableBody>
              {shownRules.map((rule) => (
                <TableRow key={rule.id}>
                  <Td className={`break-all font-mono text-xs ${rule.enabled ? '' : 'text-ink-3'}`}>
                    {rule.pattern}
                  </Td>
                  <Td>
                    <Badge size="sm">{PATTERN_TYPE_LABELS[rule.pattern_type]}</Badge>
                  </Td>
                  <Td className="text-ink-2 max-sm:hidden">{LOCALE_LABELS[rule.locale]}</Td>
                  <Td>
                    {canEdit ? (
                      <span className="inline-flex items-center gap-2">
                        <Switch
                          checked={rule.enabled}
                          disabled={busy}
                          label={`${rule.enabled ? 'Выключить' : 'Включить'} правило «${rule.pattern}»`}
                          onChange={(enabled) => void setRuleEnabled(rule, enabled)}
                        />
                        <span className="text-xs text-ink-3 max-sm:sr-only">
                          {rule.enabled ? 'включено' : 'отключено'}
                        </span>
                      </span>
                    ) : rule.enabled ? (
                      <Badge tone="good">включено</Badge>
                    ) : (
                      <Badge tone="neutral">отключено</Badge>
                    )}
                  </Td>
                  <Td className="text-ink-3 max-sm:hidden">{rule.author_name ?? 'Система'}</Td>
                  {canEdit ? (
                    <Td align="right" className="whitespace-nowrap">
                      <RowActions
                        label={`Действия: ${rule.pattern}`}
                        title={rule.pattern}
                        cancelLabel="Отмена"
                        actions={[
                          { label: 'Изменить', onSelect: () => startEdit(rule), disabled: busy },
                          {
                            label: 'Удалить',
                            destructive: true,
                            onSelect: () => setPendingDelete(rule),
                            disabled: busy,
                          },
                        ]}
                      />
                    </Td>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Card>

      {canEdit ? (
        <EntitySheet
          open={sheetOpen}
          onOpenChange={(open) => {
            setSheetOpen(open);
            if (!open) {
              resetDraft();
              if (msg?.kind === 'err') setMsg(null);
            }
          }}
          title={editingId ? 'Изменить правило' : 'Новое правило'}
          description="Флаги чата"
          submitLabel={editingId ? 'Сохранить' : 'Создать правило'}
          cancelLabel="Отмена"
          onSubmit={() => void submitDraft()}
          submitting={busy}
        >
          {sheetError ? <InlineBanner tone="crit" title={sheetError} /> : null}
          <FieldRow label="Тип">
            <SegmentedControl
              ariaLabel="Тип паттерна"
              size="sm"
              value={draft.patternType}
              onChange={(value) =>
                setDraft((d) => ({ ...d, patternType: value as ChatFlagPatternType }))
              }
              items={CHAT_FLAG_PATTERN_TYPES.map((type) => ({
                value: type,
                label: PATTERN_TYPE_LABELS[type],
              }))}
            />
          </FieldRow>
          <p className="text-xs text-ink-3">
            Слово — совпадение целого слова без учёта регистра. Регэксп — для вариантов написания.
          </p>
          <FieldRow label="Паттерн" htmlFor={patternId}>
            <TextInput
              id={patternId}
              type="text"
              value={draft.pattern}
              onChange={(e) => setDraft((d) => ({ ...d, pattern: e.target.value }))}
              maxLength={200}
              className="font-mono"
              placeholder={draft.patternType === 'regex' ? 'сволоч[ьи]' : 'мудак'}
            />
          </FieldRow>
          <FieldRow label="Язык" htmlFor={`${patternId}-loc`}>
            <Select
              id={`${patternId}-loc`}
              value={draft.locale}
              onChange={(e) =>
                setDraft((d) => ({ ...d, locale: e.target.value as ChatFlagLocale }))
              }
            >
              {CHAT_FLAG_LOCALES.map((locale) => (
                <option key={locale} value={locale}>
                  {LOCALE_LABELS[locale]}
                </option>
              ))}
            </Select>
          </FieldRow>
          <div className="flex items-start justify-between gap-4 border-t border-line pt-4">
            <div className="space-y-1">
              <p className="text-[13px] text-ink">Включено</p>
              <p className="text-xs text-ink-3">
                Выключенное правило сохраняется, но не помечает сообщения.
              </p>
            </div>
            <Switch
              checked={draft.enabled}
              label="Включено"
              onChange={(enabled) => setDraft((d) => ({ ...d, enabled }))}
            />
          </div>
          <InlineBanner
            tone="info"
            title="Уже сохранённые сообщения правило не пометит. Чтобы применить его к истории — «Переиндексация» после сохранения."
          />
        </EntitySheet>
      ) : null}

      {canEdit && !loading ? (
        // Компактная строка-карточка (§2.G, review-pkg3 W9): «Дней назад [ n ] [Переиндексировать]»,
        // длинное объяснение свёрнуто в «Как это работает».
        <Card>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h2 className="text-sm font-medium text-ink">Переиндексация</h2>
            <div className="flex items-center gap-2 sm:ml-auto">
              <label htmlFor={`${patternId}-days`} className="shrink-0 text-xs text-ink-3">
                Дней назад
              </label>
              <span className="w-20 shrink-0">
                <TextInput
                  id={`${patternId}-days`}
                  type="number"
                  min={1}
                  max={365}
                  value={reindexDaysInput}
                  onChange={(e) => setReindexDaysInput(e.target.value)}
                  onBlur={() => setReindexDaysInput(String(clampReindexDays(reindexDaysInput)))}
                />
              </span>
              <Button loading={busy} onClick={() => void runReindex()}>
                Переиндексировать
              </Button>
            </div>
          </div>
          <details className="mt-2 text-xs text-ink-3">
            <summary className="cursor-pointer text-accent pointer-coarse:py-3">
              Как это работает
            </summary>
            <p className="mt-1.5 text-sm text-ink-2">
              Пере-помечает уже сохранённые сообщения за выбранный период по текущим правилам.
              Удаление, отключение или смена паттерна правила сразу снимает его прежние пометки, а
              новое или изменённое правило применяется к истории только после переиндексации.
              Операция идемпотентна; одновременно выполняется только одна переиндексация.
            </p>
          </details>
        </Card>
      ) : null}

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить правило"
        body={
          <>
            Правило «{pendingDelete?.pattern}» перестанет помечать новые сообщения. Уже
            проставленные пометки останутся до следующей переиндексации.
          </>
        }
        confirmLabel="Удалить правило"
        busy={busy && pendingDelete !== null}
        onConfirm={() => {
          if (pendingDelete) void deleteRule(pendingDelete);
        }}
      />
    </PageContainer>
  );
}
