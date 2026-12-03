'use client';

import Link from 'next/link';
import { useId, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import { type RowAction, RowActions } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  type BadgeTone,
  Button,
  Card,
  Checkbox,
  EmptyState,
  FieldRow,
  InlineBanner,
  Modal,
  PageContainer,
  PageHeader,
  Select,
  SkeletonTable,
  Switch,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Textarea,
  TextInput,
  Th,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  type BanSourceView,
  createBanSource,
  deleteBanSource,
  listBanSources,
  syncBanSource,
  updateBanSource,
} from '@/lib/data/external-bans';
import { formatDateOrDash } from '@/lib/format';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  EMPTY_FORM,
  FORMAT_LABELS,
  formFromSource,
  REACTION_LABELS,
  requestFromForm,
  requestWithEnabled,
  SOURCE_FORMATS,
  SOURCE_REACTIONS,
  SOURCE_TRUSTS,
  type SourceForm,
  syncStatusLabel,
  TRUST_LABELS,
  usesFieldMap,
} from './helpers';

const TRUST_TONE: Record<BanSourceView['trust'], BadgeTone> = {
  trusted: 'good',
  normal: 'accent',
  low: 'warn',
};

/** Machine codes of the `/ban-sources` routes (`moderation/service/external_bans.rs`). */
const ERROR_MESSAGES: Record<string, string> = {
  source_exists: 'Источник с таким названием уже есть.',
  kick_needs_trusted: 'Кик возможен только для доверенного источника.',
  not_found: 'Источник не найден — возможно, его уже удалили.',
};

/**
 * External ban lists on `GET/POST /ban-sources`, `PUT/DELETE /ban-sources/{id}` and
 * `POST /ban-sources/{id}/sync`. Reading needs `bans:read`; every change needs `bans:rules_manage`.
 * The list URL and auth header are write-only: the API never returns them.
 */
export default function BanSourcesPage() {
  const resource = usePolledResource('settings:ban-sources', (signal) =>
    listBanSources({ signal }),
  );
  const { refresh } = resource;
  const sources = resource.data;
  const canManageHeld = useHolds('bans:rules_manage');
  const [rejected, setRejected] = useState(false);
  const canManage = canManageHeld && !rejected;
  const [form, setForm] = useState<SourceForm>(EMPTY_FORM);
  const [editing, setEditing] = useState<BanSourceView | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<BanSourceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const formId = useId();
  const loadFailure = resource.error && !sources ? classifyLoadFailure(resource.error) : null;

  function openCreate() {
    setForm(EMPTY_FORM);
    setEditing(null);
    setError(null);
    setNotice(null);
    setFormOpen(true);
  }

  function openEdit(source: BanSourceView) {
    setForm(formFromSource(source));
    setEditing(source);
    setError(null);
    setNotice(null);
    setFormOpen(true);
  }

  function closeForm() {
    setFormOpen(false);
    setEditing(null);
    setError(null);
  }

  /** Runs one mutation, then reloads; returns whether it succeeded. */
  async function run<T>(action: () => Promise<T>, done: (result: T) => string): Promise<boolean> {
    setError(null);
    setNotice(null);
    let result: T;
    try {
      result = await action();
    } catch (failure) {
      const described = describeMutationError(failure, ERROR_MESSAGES);
      if (described.rejected) setRejected(true);
      else setError(described.message);
      return false;
    }
    setNotice(done(result));
    await refresh();
    return true;
  }

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = requestFromForm(form, editing ? 'edit' : 'create');
    if (!request.ok) {
      setError(request.error);
      return;
    }
    setSubmitting(true);
    const ok = editing
      ? await run(
          () => updateBanSource(editing.id, request.body),
          () => 'Источник сохранён.',
        )
      : await run(
          () => createBanSource(request.body),
          () => 'Источник добавлен.',
        );
    setSubmitting(false);
    if (ok) closeForm();
  }

  async function withBusy(source: BanSourceView, action: () => Promise<boolean>) {
    setBusyId(source.id);
    await action();
    setBusyId(null);
  }

  const toggleEnabled = (source: BanSourceView, enabled: boolean) =>
    withBusy(source, () =>
      run(
        () => updateBanSource(source.id, requestWithEnabled(source, enabled)),
        () => (enabled ? 'Источник включён.' : 'Источник выключен.'),
      ),
    );

  const syncNow = (source: BanSourceView) =>
    withBusy(source, () =>
      run(
        () => syncBanSource(source.id),
        (report) =>
          report.status === 'ok'
            ? `Синхронизация: в списке ${report.fetched}, новых ${report.added}, изменено ${report.updated}, снято ${report.revoked}.`
            : `Синхронизация: ${syncStatusLabel(report.status)}.`,
      ),
    );

  const remove = (source: BanSourceView) =>
    withBusy(source, async () => {
      const ok = await run(
        () => deleteBanSource(source.id),
        () => 'Источник удалён.',
      );
      if (ok) setPendingDelete(null);
      return ok;
    });

  const actionsOf = (source: BanSourceView): RowAction[] => [
    { label: 'Изменить', onSelect: () => openEdit(source) },
    { label: 'Синхронизировать', disabled: busyId !== null, onSelect: () => void syncNow(source) },
    { label: 'Удалить…', destructive: true, onSelect: () => setPendingDelete(source) },
  ];

  const body = loadFailure ? (
    <LoadFailureState
      failure={loadFailure}
      subject="источники банов"
      onRetry={() => void refresh()}
    />
  ) : !sources ? (
    <Card padding="none">
      <SkeletonTable rows={3} cols={7} label="Загрузка источников банов" />
    </Card>
  ) : sources.length === 0 ? (
    <Card padding="none">
      <EmptyState
        title="Источников пока нет"
        description={
          canManage
            ? 'Подпишитесь на внешний банлист кнопкой «Новый источник» — записи начнут импортироваться по расписанию.'
            : 'Подписки на внешние банлисты добавляет администратор с правом bans:rules_manage.'
        }
      />
    </Card>
  ) : (
    <Card padding="none">
      <Table ariaLabel="Источники банов">
        <TableHead>
          <tr>
            <Th>Источник</Th>
            <Th>Доверие</Th>
            <Th>Реакция</Th>
            <Th>Опрос</Th>
            <Th>Последняя синхронизация</Th>
            <Th align="right">Банов</Th>
            <Th>Вкл.</Th>
            {canManage ? <Th align="right">Действия</Th> : null}
          </tr>
        </TableHead>
        <TableBody>
          {sources.map((source) => (
            <TableRow key={source.id}>
              <Td>
                <div className="font-medium">{source.name}</div>
                <div className="text-xs text-ink-3">{FORMAT_LABELS[source.format]}</div>
              </Td>
              <Td>
                <Badge tone={TRUST_TONE[source.trust]} size="sm">
                  {TRUST_LABELS[source.trust]}
                </Badge>
              </Td>
              <Td className="text-ink-2">{REACTION_LABELS[source.reaction]}</Td>
              <Td className="whitespace-nowrap text-ink-2">
                раз в {source.sync_interval_minutes} мин
              </Td>
              <Td>
                <div className="whitespace-nowrap">{formatDateOrDash(source.last_sync_at)}</div>
                <div className="text-xs text-ink-3">
                  {syncStatusLabel(source.last_status)}
                  {source.failures > 0 ? ` · сбоев подряд: ${source.failures}` : ''}
                </div>
              </Td>
              <Td align="right">
                <Link
                  href={`/external-bans?source=${source.id}&status=active`}
                  className="underline-offset-2 hover:underline"
                >
                  {source.active_bans}
                </Link>
              </Td>
              <Td>
                <Switch
                  label={`Включить источник ${source.name}`}
                  checked={source.enabled}
                  disabled={!canManage || busyId === source.id}
                  onChange={(next) => void toggleEnabled(source, next)}
                />
              </Td>
              {canManage ? (
                <Td align="right">
                  <RowActions
                    label={`Действия: ${source.name}`}
                    title={source.name}
                    cancelLabel="Отмена"
                    actions={actionsOf(source)}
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
        title="Источники банов"
        subtitle="Подписки на внешние банлисты сообществ. Синхронизация импортирует записи в список внешних банов."
        actions={
          sources && canManage ? (
            <Button variant="primary" onClick={openCreate}>
              Новый источник
            </Button>
          ) : undefined
        }
      />
      {sources && !canManage ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="Для изменения источников нужно право bans:rules_manage."
        />
      ) : null}
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {error && !formOpen ? <InlineBanner tone="crit" title={error} /> : null}
      {body}

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить источник банов"
        body={
          <>
            Источник «{pendingDelete?.name}» и все импортированные из него баны будут удалены
            безвозвратно. Восстановить их можно только повторным добавлением источника.
          </>
        }
        confirmLabel="Удалить источник"
        busy={pendingDelete !== null && busyId === pendingDelete.id}
        challenge={
          pendingDelete
            ? {
                expected: pendingDelete.name,
                label: 'Повторите имя источника',
                hint: pendingDelete.name,
              }
            : undefined
        }
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete);
        }}
      />

      {canManage && formOpen ? (
        <Modal
          open
          onClose={() => {
            if (!submitting) closeForm();
          }}
          title={editing ? 'Изменение источника' : 'Новый источник'}
          size="md"
          mobileFullscreen
          closeLabel="Закрыть окно"
          footer={
            <>
              <Button onClick={closeForm} disabled={submitting}>
                Отмена
              </Button>
              <Button type="submit" form={formId} variant="primary" loading={submitting}>
                {editing ? 'Сохранить' : 'Добавить'}
              </Button>
            </>
          }
        >
          <form id={formId} onSubmit={submit} className="space-y-4">
            {error ? <InlineBanner tone="crit" title={error} /> : null}
            <FieldRow label="Название">
              <TextInput
                value={form.name}
                maxLength={100}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </FieldRow>
            <FieldRow
              label="Адрес списка"
              hint={
                editing
                  ? 'Адрес не показывается. Оставьте пустым, чтобы сохранить прежний.'
                  : 'http или https.'
              }
            >
              <TextInput
                value={form.url}
                maxLength={2000}
                onChange={(event) => setForm({ ...form, url: event.target.value })}
              />
            </FieldRow>
            <FieldRow
              label="Заголовок Authorization"
              hint={
                editing?.has_auth_header
                  ? 'Заголовок сохранён. Оставьте пустым, чтобы не менять.'
                  : 'Необязательно.'
              }
            >
              <TextInput
                value={form.authHeader}
                disabled={form.clearAuth}
                autoComplete="off"
                onChange={(event) => setForm({ ...form, authHeader: event.target.value })}
              />
            </FieldRow>
            {editing?.has_auth_header ? (
              <Checkbox
                label="Удалить сохранённый заголовок"
                checked={form.clearAuth}
                onChange={(event) => setForm({ ...form, clearAuth: event.target.checked })}
              />
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldRow label="Формат">
                <Select
                  value={form.format}
                  onChange={(event) =>
                    setForm({ ...form, format: event.target.value as SourceForm['format'] })
                  }
                >
                  {SOURCE_FORMATS.map((format) => (
                    <option key={format} value={format}>
                      {FORMAT_LABELS[format]}
                    </option>
                  ))}
                </Select>
              </FieldRow>
              <FieldRow label="Интервал синхронизации (мин)" hint="От 15 до 10080.">
                <TextInput
                  inputMode="numeric"
                  value={form.interval}
                  onChange={(event) => setForm({ ...form, interval: event.target.value })}
                />
              </FieldRow>
              <FieldRow label="Доверие">
                <Select
                  value={form.trust}
                  onChange={(event) =>
                    setForm({ ...form, trust: event.target.value as SourceForm['trust'] })
                  }
                >
                  {SOURCE_TRUSTS.map((trust) => (
                    <option key={trust} value={trust}>
                      {TRUST_LABELS[trust]}
                    </option>
                  ))}
                </Select>
              </FieldRow>
              <FieldRow label="Реакция на подключение">
                <Select
                  value={form.reaction}
                  onChange={(event) =>
                    setForm({ ...form, reaction: event.target.value as SourceForm['reaction'] })
                  }
                >
                  {SOURCE_REACTIONS.map((reaction) => (
                    <option key={reaction} value={reaction}>
                      {REACTION_LABELS[reaction]}
                    </option>
                  ))}
                </Select>
              </FieldRow>
            </div>
            {usesFieldMap(form.format) ? (
              <FieldRow
                label="Соответствие колонок (JSON)"
                hint='Например {"steam_id": "steamid64", "reason": "comment"}. Пусто — стандартные имена.'
              >
                <Textarea
                  rows={4}
                  value={form.fieldMap}
                  onChange={(event) => setForm({ ...form, fieldMap: event.target.value })}
                />
              </FieldRow>
            ) : null}
            <Checkbox
              label="Источник включён"
              checked={form.enabled}
              onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
            />
          </form>
        </Modal>
      ) : null}
    </PageContainer>
  );
}
