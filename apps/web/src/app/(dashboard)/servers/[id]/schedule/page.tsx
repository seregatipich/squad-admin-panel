'use client';

import { isValidCron5 } from '@squad/shared-types';
import { use, useState } from 'react';
import { EntitySheet } from '@/components/templates';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  DateField,
  DateTime,
  EmptyState,
  FieldRow,
  IconButton,
  InlineBanner,
  PageContainer,
  Select,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
  TrashIcon,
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

/**
 * `YYYY-MM-DD` + `чч:мм` → `YYYY-MM-DDTHH:mm` — то же значение, что отдавал `datetime-local`;
 * неполное или неверное время — пустая строка (кнопка «Создать задачу» неактивна).
 */
function joinSchedule(date: string, time: string): string {
  const match = /^(\d{1,2})[:.](\d{2})$/.exec(time.trim());
  if (!date || !match) return '';
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return '';
  return `${date}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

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
  const [scheduledDate, setScheduledDate] = useState('');
  const [scheduledTime, setScheduledTime] = useState('');
  const [recurrence, setRecurrence] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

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
      setScheduledDate('');
      setScheduledTime('');
      setRecurrence('');
      setMsg('Задача создана');
      setCreateOpen(false);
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
      {/* Заголовок раздела, как у «Журнала событий» сервера (§2.B, ревью П5). */}
      <h2 className="text-[17px] font-semibold text-ink">Планировщик</h2>
      <p className="-mt-2 text-xs text-ink-3">
        Рестарты сервера по расписанию: разово или по 5-полевому cron (UTC). Во время обновления
        депота выполнение откладывается.
      </p>

      {err && !createOpen ? (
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
        <CardHeader
          title="Задачи"
          count={tasks.length}
          actions={
            canEdit ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  setErr(null);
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
                description="Создайте задачу кнопкой «Новая задача» — панель выполнит её разово или по расписанию."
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
                {/* §2.B: расписание по-человечески, cron — моноширинно рядом. */}
                <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-xs text-ink-2">
                  {task.recurrence ? (
                    <>
                      {describeCron(task.recurrence) ? (
                        <span>{describeCron(task.recurrence)}</span>
                      ) : null}
                      <span className="font-mono text-ink-4">{task.recurrence}</span>
                    </>
                  ) : (
                    <span>
                      Разово:{' '}
                      {task.scheduled_at ? (
                        <span title={utcTitle(task.scheduled_at)}>
                          <DateTime value={task.scheduled_at} fallback={task.scheduled_at} />{' '}
                          <span className="text-ink-4" suppressHydrationWarning>
                            {localZoneLabel()}
                          </span>
                        </span>
                      ) : (
                        '—'
                      )}
                    </span>
                  )}
                  {task.last_executed_at ? (
                    <span className="text-ink-3">
                      · последний запуск{' '}
                      <span title={utcTitle(task.last_executed_at)}>
                        <DateTime value={task.last_executed_at} fallback={task.last_executed_at} />{' '}
                        <span className="text-ink-4" suppressHydrationWarning>
                          {localZoneLabel()}
                        </span>
                      </span>
                    </span>
                  ) : null}
                </div>
              </div>
              {canEdit ? (
                <div className="flex shrink-0 items-center gap-2">
                  <Switch
                    checked={task.enabled}
                    disabled={busyTaskId === task.id}
                    onChange={() => void toggle(task)}
                    label={`Задача «${task.name}» включена`}
                  />
                  <IconButton
                    icon={<TrashIcon />}
                    label={`Удалить задачу «${task.name}»`}
                    size="sm"
                    tone="destructive"
                    disabled={busyTaskId === task.id}
                    onClick={() => void remove(task)}
                  />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>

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
      {canEdit && createOpen ? (
        <EntitySheet
          open
          onOpenChange={(open) => {
            if (!open) setCreateOpen(false);
          }}
          title="Новый рестарт"
          description="Планировщик"
          submitLabel="Создать задачу"
          cancelLabel="Отмена"
          onSubmit={() => void submit()}
          submitting={saving}
          submitDisabled={!canSubmit}
        >
          <div className="space-y-3">
            {actionError ? <InlineBanner tone="crit" title={actionError} /> : null}
            <div className="grid grid-cols-1 gap-3">
              <FieldRow label="Название задачи">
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
                // Дата — русское поле дд.мм.гггг, время — чч:мм (BUG-12): нативный datetime-local
                // показывал маску mm/dd/yyyy. В API уходит то же `YYYY-MM-DDTHH:mm` → ISO.
                <div className="grid grid-cols-2 gap-3">
                  <FieldRow
                    label="Дата (UTC)"
                    error={
                      scheduledInPast
                        ? 'Это время уже прошло: выберите момент в будущем.'
                        : undefined
                    }
                  >
                    <DateField
                      value={scheduledDate}
                      onChange={(iso) => {
                        setScheduledDate(iso);
                        setScheduledAt(joinSchedule(iso, scheduledTime));
                      }}
                    />
                  </FieldRow>
                  <FieldRow label="Время (UTC)">
                    <TextInput
                      type="text"
                      inputMode="numeric"
                      autoComplete="off"
                      placeholder="чч:мм"
                      value={scheduledTime}
                      onChange={(e) => {
                        setScheduledTime(e.target.value);
                        setScheduledAt(joinSchedule(scheduledDate, e.target.value));
                      }}
                    />
                  </FieldRow>
                </div>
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
          </div>
        </EntitySheet>
      ) : null}
    </PageContainer>
  );
}

/** «2026-11-21 04:15:00 UTC» для подсказки; нераспознанное значение — как пришло. */
/**
 * Подпись пояса зрителя рядом со временем запуска (§1.2, ревью П5 W20): расписание задано в UTC,
 * а время запуска показано по-местному — без подписи «07:15» читалось как сдвиг на 3 часа.
 */
function localZoneLabel(): string {
  const part = new Intl.DateTimeFormat('ru-RU', { timeZoneName: 'short' })
    .formatToParts(new Date())
    .find((p) => p.type === 'timeZoneName');
  return part?.value ?? '';
}

function utcTitle(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

const WEEKDAYS_RU = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

/**
 * Человеческое описание частых 5-полевых cron (UTC): «Ежедневно в 04:15 UTC», «Каждый час в :30»,
 * «Каждые 15 мин», «пн, ср в 06:00 UTC», «Ежемесячно, 1-го в 03:00 UTC». Прочее — `null`, тогда
 * остаётся только само выражение.
 */
function describeCron(expr: string): string | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  const num = (v: string) => /^\d{1,2}$/.test(v);
  const at = () => `${hour.padStart(2, '0')}:${min.padStart(2, '0')} UTC`;
  if (/^\*\/\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*')
    return `Каждые ${min.slice(2)} мин`;
  if (num(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*')
    return `Каждый час в :${min.padStart(2, '0')}`;
  if (!num(min) || !num(hour) || mon !== '*') return null;
  if (dom === '*' && dow === '*') return `Ежедневно в ${at()}`;
  if (dom === '*' && /^[0-7](,[0-7])*$/.test(dow)) {
    const days = dow.split(',').map((d) => WEEKDAYS_RU[Number(d) % 7]);
    return `${days.join(', ')} в ${at()}`;
  }
  if (num(dom) && dow === '*') return `Ежемесячно, ${dom}-го в ${at()}`;
  return null;
}
