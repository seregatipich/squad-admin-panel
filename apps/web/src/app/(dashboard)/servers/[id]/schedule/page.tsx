'use client';

import { use, useState } from 'react';
import { LoadFailureState } from '@/components/LoadFailureState';
import { EntitySheet } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardHeader,
  DateTime,
  EmptyState,
  FieldRow,
  IconButton,
  InlineBanner,
  Select,
  Skeleton,
  Switch,
  TextInput,
  TrashIcon,
} from '@/components/ui';
import { classifyLoadFailure } from '@/lib/data/access';
import {
  createScheduledTask,
  deleteScheduledTask,
  listScheduledTasks,
  patchScheduledTask,
  type ScheduledTask,
  type TaskAction,
  type TaskMode,
} from '@/lib/data/server-ops';
import { useHolds } from '@/lib/me-context';
import { describeMutationError } from '@/lib/mutation-error';
import { usePolledResource } from '@/lib/use-polled-resource';
import {
  ACTION_LABELS,
  bodyFromForm,
  describeCron,
  EMPTY_FORM,
  MODE_LABELS,
  SCHEDULE_ERRORS,
  type TaskForm,
} from './helpers';

const POLL_MS = 30_000;

/**
 * Scheduled actions of one server on `/servers/{id}/scheduled-tasks`: a five-field UTC cron with the
 * action restart, stop, start or broadcast. Reading needs `servers:read`, changes `servers:control`.
 */
export default function SchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const tasksResource = usePolledResource(
    `schedule:${id}`,
    (signal) => listScheduledTasks(id, { signal }),
    { intervalMs: POLL_MS },
  );
  const tasks = tasksResource.data;
  const control = useHolds('servers:control');
  const [rejected, setRejected] = useState(false);
  const canEdit = control && !rejected;
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState<TaskForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ScheduledTask | null>(null);

  function fail(thrown: unknown): string {
    const described = describeMutationError(thrown, SCHEDULE_ERRORS);
    if (described.rejected) setRejected(true);
    return described.message;
  }

  const failure = tasksResource.error && !tasks ? classifyLoadFailure(tasksResource.error) : null;
  if (failure) {
    return (
      <LoadFailureState
        failure={failure}
        subject="расписание сервера"
        onRetry={() => void tasksResource.refresh()}
      />
    );
  }
  if (!tasks) return <Skeleton variant="row" count={4} label="Планировщик загружается" />;

  async function toggle(task: ScheduledTask) {
    if (busyId !== null) return;
    setBusyId(task.id);
    setError(null);
    setNotice(null);
    try {
      await patchScheduledTask(id, task.id, { enabled: !task.enabled });
      await tasksResource.refresh();
    } catch (thrown) {
      setError(fail(thrown));
    } finally {
      setBusyId(null);
    }
  }

  async function submit() {
    const checked = bodyFromForm(form);
    if (!checked.ok) {
      setSheetError(checked.error);
      return;
    }
    setSaving(true);
    setSheetError(null);
    try {
      await createScheduledTask(id, checked.body);
      setCreateOpen(false);
      setForm(EMPTY_FORM);
      setNotice('Задача создана.');
      await tasksResource.refresh();
    } catch (thrown) {
      setSheetError(fail(thrown));
    } finally {
      setSaving(false);
    }
  }

  async function remove(task: ScheduledTask) {
    setBusyId(task.id);
    setError(null);
    try {
      await deleteScheduledTask(id, task.id);
      setNotice('Задача удалена.');
      await tasksResource.refresh();
    } catch (thrown) {
      setError(fail(thrown));
    } finally {
      setBusyId(null);
      setRemoving(null);
    }
  }

  return (
    <div className="space-y-4">
      <h2 className="text-[17px] font-semibold text-ink">Планировщик</h2>
      <p className="-mt-2 text-xs text-ink-3">
        Рестарт, остановка, запуск и объявление по 5-полевому cron (UTC). Пропущенные, пока панель
        была недоступна, запуски сливаются в один.
      </p>

      {error ? <InlineBanner tone="crit" title={error} /> : null}
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {!canEdit ? (
        <InlineBanner
          tone="info"
          title="Только просмотр — для изменений нужно право servers:control."
        />
      ) : null}

      <Card padding="none">
        <CardHeader
          title="Задачи"
          count={tasks.length}
          actions={
            canEdit ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setSheetError(null);
                  setCreateOpen(true);
                }}
              >
                Новая задача
              </Button>
            ) : undefined
          }
        />
        <ul className="divide-y divide-line" data-testid="scheduled-tasks-list">
          {tasks.length === 0 ? (
            <li>
              <EmptyState
                title="Задач нет"
                description="Создайте задачу кнопкой «Новая задача» — панель выполнит её по расписанию."
              />
            </li>
          ) : null}
          {tasks.map((task) => (
            <li
              key={task.id}
              className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-semibold text-ink">
                    {ACTION_LABELS[task.action]}
                  </span>
                  {task.action !== 'start' ? <Badge>{MODE_LABELS[task.mode]}</Badge> : null}
                  {!task.enabled ? <Badge tone="warn">Выключена</Badge> : null}
                </div>
                <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-xs text-ink-2">
                  {describeCron(task.cron) ? <span>{describeCron(task.cron)}</span> : null}
                  <span className="font-mono text-ink-4">{task.cron}</span>
                  {task.enabled ? (
                    <span className="text-ink-3">
                      · следующий запуск <DateTime value={task.next_run_at} />
                    </span>
                  ) : null}
                </div>
                {task.message ? <p className="mt-1 text-xs text-ink-2">«{task.message}»</p> : null}
              </div>
              {canEdit ? (
                <div className="flex shrink-0 items-center gap-2">
                  <Switch
                    checked={task.enabled}
                    disabled={busyId === task.id}
                    onChange={() => void toggle(task)}
                    label={`Задача «${ACTION_LABELS[task.action]} ${task.cron}» включена`}
                  />
                  <IconButton
                    icon={<TrashIcon />}
                    label={`Удалить задачу «${ACTION_LABELS[task.action]} ${task.cron}»`}
                    size="sm"
                    tone="destructive"
                    disabled={busyId === task.id}
                    onClick={() => setRemoving(task)}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>

      {canEdit && createOpen ? (
        <EntitySheet
          open
          onOpenChange={(open) => {
            if (!open) setCreateOpen(false);
          }}
          title="Новая задача"
          description="Планировщик"
          submitLabel="Создать задачу"
          cancelLabel="Отмена"
          onSubmit={() => void submit()}
          submitting={saving}
          submitDisabled={form.cron.trim() === ''}
        >
          <div className="space-y-3">
            {sheetError ? <InlineBanner tone="crit" title={sheetError} /> : null}
            <FieldRow label="Действие">
              <Select
                value={form.action}
                onChange={(event) => setForm({ ...form, action: event.target.value as TaskAction })}
              >
                {(Object.keys(ACTION_LABELS) as TaskAction[]).map((action) => (
                  <option key={action} value={action}>
                    {ACTION_LABELS[action]}
                  </option>
                ))}
              </Select>
            </FieldRow>
            <FieldRow
              label="Расписание (cron, UTC)"
              hint="Пять полей: минута час день месяц день-недели."
            >
              <TextInput
                value={form.cron}
                placeholder="0 4 * * *"
                onChange={(event) => setForm({ ...form, cron: event.target.value })}
              />
            </FieldRow>
            <FieldRow label="Когда выполнять">
              <Select
                value={form.mode}
                onChange={(event) => setForm({ ...form, mode: event.target.value as TaskMode })}
              >
                <option value="now">Сразу</option>
                <option value="round_end">После конца раунда</option>
              </Select>
            </FieldRow>
            <FieldRow
              label="Объявление игрокам"
              hint={form.action === 'broadcast' ? 'Обязательно для объявления.' : 'Необязательно.'}
            >
              <TextInput
                value={form.message}
                onChange={(event) => setForm({ ...form, message: event.target.value })}
              />
            </FieldRow>
          </div>
        </EntitySheet>
      ) : null}

      {removing ? (
        <AlertDialog
          open
          onClose={() => {
            if (busyId === null) setRemoving(null);
          }}
          title="Удалить задачу"
          body={`Задача «${ACTION_LABELS[removing.action]} ${removing.cron}» будет удалена.`}
          confirmLabel="Удалить"
          busy={busyId === removing.id}
          onConfirm={() => remove(removing)}
        />
      ) : null}
    </div>
  );
}
