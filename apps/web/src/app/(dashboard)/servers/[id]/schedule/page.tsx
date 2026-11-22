'use client';

import { isValidCron5 } from '@squad/shared-types';
import { use, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  DateTime,
  EmptyState,
  FieldRow,
  InlineBanner,
  PageContainer,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { apiFetch, apiSend } from '@/lib/api';
import { usePolledResource } from '@/lib/use-polled-resource';
import { describeServerApiError } from '../../server-errors';

type ScheduleMode = 'one_off' | 'cron';
type RunStatus = 'executed' | 'skipped_depot_update' | 'failed';

/** Mirrors PAST_SCHEDULE_TOLERANCE_MS in the scheduled-tasks API (`schedule_in_past`). */
const PAST_SCHEDULE_TOLERANCE_MS = 60_000;

/** A scheduled server restart: the only task type the panel schedules (#253). */
interface ScheduledTask {
  id: string;
  server_id: string;
  name: string;
  task_type: 'restart';
  scheduled_at: string | null;
  recurrence: string | null;
  enabled: boolean;
  last_executed_at: string | null;
}

interface TaskRun {
  id: string;
  task_id: string;
  task_name: string;
  task_type: 'restart';
  executed_at: string;
  status: RunStatus;
  detail: Record<string, unknown>;
}

interface Capabilities {
  restart: boolean;
}

const STATUS_LABELS: Record<RunStatus, string> = {
  executed: 'Выполнено',
  skipped_depot_update: 'Пропущено (обновление)',
  failed: 'Ошибка',
};

/** Тон результата дублируется словом в той же ячейке (§5). */
const STATUS_TONE: Record<RunStatus, 'good' | 'warn' | 'crit'> = {
  executed: 'good',
  skipped_depot_update: 'warn',
  failed: 'crit',
};

const EMPTY_CAPS: Capabilities = { restart: false };

function utcMillis(localValue: string): number {
  return Date.parse(`${localValue}Z`);
}

/**
 * Manages the scheduled restarts (`scheduled_tasks`) of a server, run on a one-off instant or a
 * recurring 5-field cron, plus a read-only execution history. Backed by
 * `/api/v1/servers/:id/scheduled-tasks`; execution happens out-of-band in `worker-scheduler`.
 * The panel does not schedule in-game broadcasts (#253). Without the `restart` capability the
 * page is read-only.
 */
export default function SchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);

  // The whole screen is one resource keyed by server: a response of another
  // server, or of a refresh that lost the race, never reaches the page.
  const schedule = usePolledResource(`schedule:${id}`, async (signal) => {
    const [tasksBody, historyBody] = await Promise.all([
      apiFetch<{ tasks: ScheduledTask[]; capabilities: Capabilities }>(
        `/api/v1/servers/${id}/scheduled-tasks`,
        { signal },
      ),
      apiFetch<{ runs: TaskRun[] }>(`/api/v1/servers/${id}/scheduled-tasks/history`, { signal }),
    ]);
    return { tasks: tasksBody.tasks, caps: tasksBody.capabilities, runs: historyBody.runs };
  });
  const { data, refresh } = schedule;
  const tasks = data?.tasks ?? [];
  const runs = data?.runs ?? [];
  const canEdit = (data?.caps ?? EMPTY_CAPS).restart;
  const [actionError, setErr] = useState<string | null>(null);
  const err = actionError ?? schedule.errorMessage;
  const [msg, setMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>('one_off');
  const [scheduledAt, setScheduledAt] = useState('');
  const [recurrence, setRecurrence] = useState('');

  const cronInvalid =
    scheduleMode === 'cron' && recurrence.trim() !== '' && !isValidCron5(recurrence);

  const scheduledInPast =
    scheduleMode === 'one_off' &&
    !Number.isNaN(utcMillis(scheduledAt)) &&
    utcMillis(scheduledAt) < Date.now() - PAST_SCHEDULE_TOLERANCE_MS;

  const scheduleValid =
    scheduleMode === 'one_off'
      ? !Number.isNaN(utcMillis(scheduledAt)) && !scheduledInPast
      : recurrence.trim() !== '' && isValidCron5(recurrence);
  const canSubmit = canEdit && name.trim() !== '' && scheduleValid && !saving;

  async function submit() {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const body: Record<string, unknown> = { name: name.trim(), task_type: 'restart' };
      if (scheduleMode === 'one_off') body.scheduled_at = new Date(`${scheduledAt}Z`).toISOString();
      else body.recurrence = recurrence.trim();

      await apiFetch(`/api/v1/servers/${id}/scheduled-tasks`, { method: 'POST', json: body });
      setName('');
      setScheduledAt('');
      setRecurrence('');
      setMsg('Задача создана');
      await refresh();
    } catch (e) {
      setErr(describeServerApiError(e));
    } finally {
      setSaving(false);
    }
  }

  async function toggle(task: ScheduledTask) {
    if (busyTaskId) return;
    setBusyTaskId(task.id);
    setErr(null);
    try {
      await apiSend(`/api/v1/servers/${id}/scheduled-tasks/${task.id}`, {
        method: 'PATCH',
        json: { enabled: !task.enabled },
      });
      await refresh();
    } catch (e) {
      setErr(describeServerApiError(e));
    } finally {
      setBusyTaskId(null);
    }
  }

  async function remove(task: ScheduledTask) {
    if (busyTaskId) return;
    setBusyTaskId(task.id);
    setErr(null);
    try {
      await apiSend(`/api/v1/servers/${id}/scheduled-tasks/${task.id}`, { method: 'DELETE' });
      await refresh();
    } catch (e) {
      setErr(describeServerApiError(e));
    } finally {
      setBusyTaskId(null);
    }
  }

  if (schedule.loading) {
    return (
      <PageContainer width="wide">
        <Skeleton variant="row" count={6} label="Планировщик загружается" />
      </PageContainer>
    );
  }

  if (!data) {
    return (
      <PageContainer width="wide">
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить расписание"
          description={err ?? undefined}
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      </PageContainer>
    );
  }

  return (
    <PageContainer width="wide">
      <p className="text-xs text-ink-3">
        Рестарты сервера по расписанию: разово или по 5-полевому cron (UTC). Во время обновления
        депота выполнение откладывается.
      </p>

      {err ? (
        <InlineBanner
          tone="crit"
          title={err}
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}
      {msg ? <InlineBanner tone="good" title={msg} /> : null}

      {!canEdit ? (
        <InlineBanner
          tone="info"
          title="Только просмотр — нужна привилегия на рестарт (server:restart)."
        />
      ) : null}

      <Card padding="none">
        <CardHeader title="Задачи" count={tasks.length} />
        <ul className="divide-y divide-line" data-testid="scheduled-tasks-list">
          {tasks.length === 0 ? (
            <li>
              <EmptyState
                title="Задач нет"
                description="Создайте задачу ниже — панель выполнит её разово или по расписанию."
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
                  <span className="text-[13px] font-semibold text-ink">{task.name}</span>
                  <Badge>Рестарт</Badge>
                  {!task.enabled ? <Badge tone="warn">Выключена</Badge> : null}
                </div>
                <div className="mt-0.5 font-mono text-xs text-ink-3">
                  {task.recurrence
                    ? `cron: ${task.recurrence}`
                    : `разово: ${task.scheduled_at ?? '—'}`}
                </div>
              </div>
              {canEdit ? (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyTaskId === task.id}
                    onClick={() => toggle(task)}
                  >
                    {task.enabled ? 'выключить' : 'включить'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busyTaskId === task.id}
                    onClick={() => void remove(task)}
                  >
                    удалить
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>

      {canEdit ? (
        <Card padding="none">
          <CardHeader title="Новый рестарт" />
          <CardBody className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldRow label="Название задачи" className="sm:col-span-2">
                <TextInput
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Название задачи"
                />
              </FieldRow>

              <FieldRow label="Тип расписания">
                <Select
                  value={scheduleMode}
                  onChange={(e) => setScheduleMode(e.target.value as ScheduleMode)}
                >
                  <option value="one_off">Разово</option>
                  <option value="cron">По расписанию (cron)</option>
                </Select>
              </FieldRow>

              {scheduleMode === 'one_off' ? (
                <FieldRow
                  label="Дата и время (UTC)"
                  error={
                    scheduledInPast ? 'Это время уже прошло: выберите момент в будущем.' : undefined
                  }
                >
                  <TextInput
                    type="datetime-local"
                    value={scheduledAt}
                    onChange={(e) => setScheduledAt(e.target.value)}
                  />
                </FieldRow>
              ) : (
                <FieldRow
                  label="Расписание (cron, UTC)"
                  error={cronInvalid ? 'Неверное cron-выражение (5 полей, UTC).' : undefined}
                >
                  <TextInput
                    type="text"
                    value={recurrence}
                    onChange={(e) => setRecurrence(e.target.value)}
                    placeholder="* * * * *"
                    className="font-mono"
                  />
                </FieldRow>
              )}
            </div>
            <div className="flex justify-end">
              <Button variant="primary" onClick={submit} disabled={!canSubmit}>
                Создать задачу
              </Button>
            </div>
          </CardBody>
        </Card>
      ) : null}

      <Card padding="none">
        <CardHeader title="История выполнений" count={runs.length} />
        <div data-testid="scheduled-tasks-history">
          {runs.length === 0 ? (
            <EmptyState
              title="Выполнений пока нет"
              description="Как только планировщик выполнит задачу, запись появится здесь."
            />
          ) : (
            <Table ariaLabel="История выполнения задач планировщика" dense>
              <TableHead sticky={false}>
                <TableRow>
                  <Th>Когда</Th>
                  <Th>Задача</Th>
                  <Th>Результат</Th>
                </TableRow>
              </TableHead>
              <TableBody>
                {runs.map((run) => (
                  <TableRow key={run.id}>
                    <Td className="font-mono text-xs">
                      {/* Panel-locale time, not the raw ISO string (BUG-7); an unparsable
                          value is still shown as received. The UTC instant — what cron
                          schedules in — is in the tooltip, so the header does not say UTC. */}
                      <span title={utcTitle(run.executed_at)}>
                        <DateTime value={run.executed_at} fallback={run.executed_at} />
                      </span>
                    </Td>
                    <Td>{run.task_name}</Td>
                    <Td>
                      <Badge tone={STATUS_TONE[run.status]}>{STATUS_LABELS[run.status]}</Badge>
                    </Td>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </Card>
    </PageContainer>
  );
}

/** «2026-11-21 04:15:00 UTC» для подсказки; нераспознанное значение — как пришло. */
function utcTitle(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}
