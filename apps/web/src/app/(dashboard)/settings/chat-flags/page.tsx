'use client';

import { useId, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import { type RowAction, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  EmptyState,
  FieldRow,
  InlineBanner,
  Modal,
  PageContainer,
  PageHeader,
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
import { classifyLoadFailure } from '@/lib/data/access';
import {
  type ChatFlagView,
  createChatFlag,
  deleteChatFlag,
  FLAG_KINDS,
  FLAG_LANGS,
  listChatFlags,
  startChatReindex,
  updateChatFlag,
} from '@/lib/data/chat-flags';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  CHAT_FLAG_ERRORS,
  draftFromRule,
  EMPTY_DRAFT,
  filterRules,
  KIND_LABELS,
  LANG_LABELS,
  type RuleDraft,
  type StatusFilter,
  validateDraft,
} from './helpers';

const NO_RULES: readonly ChatFlagView[] = [];

/**
 * Chat flag rules on `/settings/chat-flag-rules`. Every route needs `bans:rules_manage`, so a viewer
 * without it gets «Нет доступа» instead of an empty list. Reindexing starts the `chat_reindex` job over
 * the last 90 days; it has no parameters.
 */
export default function ChatFlagsPage() {
  const resource = usePolledResource('settings:chat-flags', (signal) => listChatFlags({ signal }));
  const { refresh } = resource;
  const rules = resource.data ?? NO_RULES;
  const [rejected, setRejected] = useState(false);
  const canEdit = useHolds('bans:rules_manage') && !rejected;
  const [draft, setDraft] = useState<RuleDraft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState<ChatFlagView | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<ChatFlagView | null>(null);
  const [confirmReindex, setConfirmReindex] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const patternId = useId();
  const loadFailure = resource.error && !resource.data ? classifyLoadFailure(resource.error) : null;
  const enabledCount = rules.filter((rule) => rule.enabled).length;
  const shown = filterRules(rules, query, status);

  /** Runs one mutation, then reloads; returns whether it succeeded. */
  async function run<T>(action: () => Promise<T>, done: (result: T) => string): Promise<boolean> {
    setError(null);
    setNotice(null);
    let result: T;
    try {
      result = await action();
    } catch (failure) {
      const described = describeMutationError(failure, CHAT_FLAG_ERRORS);
      if (described.rejected) setRejected(true);
      else setError(described.message);
      return false;
    }
    setNotice(done(result));
    await refresh();
    return true;
  }

  function openForm(rule: ChatFlagView | null) {
    setEditing(rule);
    setDraft(rule ? draftFromRule(rule) : EMPTY_DRAFT);
    setError(null);
    setNotice(null);
    setFormOpen(true);
  }

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = validateDraft(draft);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    const ok = editing
      ? await run(
          () => updateChatFlag(editing.id, checked.body),
          () => 'Правило сохранено.',
        )
      : await run(
          () => createChatFlag(checked.body),
          () => 'Правило создано.',
        );
    setBusy(false);
    if (ok) setFormOpen(false);
  }

  async function toggle(rule: ChatFlagView, enabled: boolean) {
    setBusy(true);
    await run(
      () => updateChatFlag(rule.id, { enabled }),
      () => (enabled ? 'Правило включено.' : 'Правило выключено.'),
    );
    setBusy(false);
  }

  async function remove(rule: ChatFlagView) {
    setBusy(true);
    await run(
      () => deleteChatFlag(rule.id),
      () => 'Правило удалено.',
    );
    setBusy(false);
    setPendingDelete(null);
  }

  async function reindex() {
    setBusy(true);
    await run(
      () => startChatReindex(),
      () => 'Переиндексация запущена: чат за последние 90 дней будет помечен заново.',
    );
    setBusy(false);
    setConfirmReindex(false);
  }

  const actionsOf = (rule: ChatFlagView): RowAction[] => [
    { label: 'Изменить', onSelect: () => openForm(rule) },
    { label: 'Удалить…', destructive: true, onSelect: () => setPendingDelete(rule) },
  ];

  const body = loadFailure ? (
    <LoadFailureState
      failure={loadFailure}
      subject="правила флагов чата"
      onRetry={() => void refresh()}
    />
  ) : !resource.data ? (
    <Card padding="none">
      <SkeletonTable rows={5} cols={5} label="Загрузка правил" />
    </Card>
  ) : rules.length === 0 ? (
    <Card padding="none">
      <EmptyState
        title="Правил пока нет"
        description="Заведите первое правило — новые сообщения будут помечаться сразу после сохранения."
      />
    </Card>
  ) : (
    <Card padding="none">
      {shown.length === 0 ? (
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
        <Table ariaLabel="Правила флагов чата">
          <TableHead>
            <tr>
              <Th>Паттерн</Th>
              <Th>Тип</Th>
              <Th>Язык</Th>
              <Th>Вкл.</Th>
              {canEdit ? <Th align="right">Действия</Th> : null}
            </tr>
          </TableHead>
          <TableBody>
            {shown.map((rule) => (
              <TableRow key={rule.id}>
                <Td className="font-mono text-xs">{rule.pattern}</Td>
                <Td>
                  <Badge size="sm" tone={rule.kind === 'regex' ? 'accent' : 'neutral'}>
                    {KIND_LABELS[rule.kind]}
                  </Badge>
                </Td>
                <Td className="text-ink-2">{LANG_LABELS[rule.lang]}</Td>
                <Td>
                  <Switch
                    label={`Включить правило ${rule.pattern}`}
                    checked={rule.enabled}
                    disabled={!canEdit || busy}
                    onChange={(next) => void toggle(rule, next)}
                  />
                </Td>
                {canEdit ? (
                  <Td align="right">
                    <RowActions
                      label={`Действия: ${rule.pattern}`}
                      title={rule.pattern}
                      cancelLabel="Отмена"
                      actions={actionsOf(rule)}
                    />
                  </Td>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Флаги чата"
        subtitle="Совпавшие сообщения помечаются в «Чате»."
        subtitleDetails="Новые сообщения проверяются при записи, историю за 90 дней пере-помечает переиндексация."
        meta={resource.data ? `Включено ${enabledCount} из ${rules.length}` : undefined}
        actions={
          resource.data && canEdit ? (
            <div className="flex gap-2">
              <Button disabled={busy} onClick={() => setConfirmReindex(true)}>
                Переиндексировать
              </Button>
              <Button variant="primary" onClick={() => openForm(null)}>
                Создать правило
              </Button>
            </div>
          ) : undefined
        }
      />
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {error && !formOpen ? <InlineBanner tone="crit" title={error} /> : null}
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
              onChange={(value) => setStatus(value as StatusFilter)}
              items={[
                { value: 'all', label: `Все ${rules.length}` },
                { value: 'on', label: `Включённые ${enabledCount}` },
                { value: 'off', label: `Выключенные ${rules.length - enabledCount}` },
              ]}
            />
          }
        />
      ) : null}
      {body}

      {canEdit && formOpen ? (
        <Modal
          open
          onClose={() => {
            if (!busy) setFormOpen(false);
          }}
          title={editing ? 'Изменение правила' : 'Новое правило'}
          size="md"
          mobileFullscreen
          closeLabel="Закрыть окно"
          footer={
            <>
              <Button onClick={() => setFormOpen(false)} disabled={busy}>
                Отмена
              </Button>
              <Button type="submit" form={patternId} variant="primary" loading={busy}>
                {editing ? 'Сохранить' : 'Создать'}
              </Button>
            </>
          }
        >
          <form id={patternId} onSubmit={submit} className="space-y-4">
            {error ? <InlineBanner tone="crit" title={error} /> : null}
            <FieldRow
              label="Паттерн"
              hint="Слово — целиком, без учёта регистра. Выражение — Rust regex."
            >
              <TextInput
                value={draft.pattern}
                maxLength={200}
                onChange={(event) => setDraft({ ...draft, pattern: event.target.value })}
              />
            </FieldRow>
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldRow label="Тип">
                <Select
                  value={draft.kind}
                  onChange={(event) =>
                    setDraft({ ...draft, kind: event.target.value as RuleDraft['kind'] })
                  }
                >
                  {FLAG_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABELS[kind]}
                    </option>
                  ))}
                </Select>
              </FieldRow>
              <FieldRow label="Язык сообщений">
                <Select
                  value={draft.lang}
                  onChange={(event) =>
                    setDraft({ ...draft, lang: event.target.value as RuleDraft['lang'] })
                  }
                >
                  {FLAG_LANGS.map((lang) => (
                    <option key={lang} value={lang}>
                      {LANG_LABELS[lang]}
                    </option>
                  ))}
                </Select>
              </FieldRow>
            </div>
            <Switch
              label="Правило включено"
              checked={draft.enabled}
              onChange={(next) => setDraft({ ...draft, enabled: next })}
            />
          </form>
        </Modal>
      ) : null}

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить правило"
        body={`Правило «${pendingDelete?.pattern}» будет удалено. Уже поставленные флаги останутся до переиндексации.`}
        confirmLabel="Удалить правило"
        busy={busy}
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete);
        }}
      />
      <AlertDialog
        open={confirmReindex}
        onClose={() => setConfirmReindex(false)}
        title="Переиндексировать чат"
        body="Чат за последние 90 дней будет проверен по всем включённым правилам заново. Это фоновая задача, она может идти несколько минут."
        confirmLabel="Запустить"
        busy={busy}
        onConfirm={() => void reindex()}
      />
    </PageContainer>
  );
}
