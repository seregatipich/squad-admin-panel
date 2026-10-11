'use client';

import { isValidCron5, minCron5IntervalMinutes } from '@squad/shared-types';
import { use, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TemplatePicker } from '@/components/TemplatePicker';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  EmptyState,
  FieldRow,
  IconButton,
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
import { apiFetch, apiResult, apiSend, describeHttpError } from '@/lib/api';
import type { MessageTemplate } from '@/lib/messageTemplates';
import { describeServerApiError } from '../../server-errors';

type TaskType = 'restart' | 'set_next_layer' | 'change_layer' | 'broadcast';
type ScheduleMode = 'one_off' | 'cron';
type RunStatus = 'executed' | 'skipped_depot_update' | 'failed';

/** MSG-4 (#187): minimum minutes between recurring broadcast fires (anti-spam floor). */
const MIN_BROADCAST_INTERVAL_MINUTES = 5;
/** MSG-4 (#187): a broadcast rotation carries at most this many messages. */
const MAX_ROTATION_MESSAGES = 10;
/** Mirrors BROADCAST_MESSAGE_MAX in the scheduled-tasks API (AdminBroadcast cap). */
const BROADCAST_MESSAGE_MAX = 300;
/** Mirrors PAST_SCHEDULE_TOLERANCE_MS in the scheduled-tasks API (`schedule_in_past`). */
const PAST_SCHEDULE_TOLERANCE_MS = 60_000;

interface ScheduledTask {
  id: string;
  server_id: string;
  name: string;
  task_type: TaskType;
  params: { layer?: string; message?: string; messages?: string[]; template_ids?: string[] };
  scheduled_at: string | null;
  recurrence: string | null;
  enabled: boolean;
  rotation_index?: number;
  last_executed_at: string | null;
}

interface ServerRow {
  id: string;
  display_name: string;
}

interface TaskRun {
  id: string;
  task_id: string;
  task_name: string;
  task_type: TaskType;
  executed_at: string;
  status: RunStatus;
  detail: Record<string, unknown>;
}

interface Capabilities {
  restart: boolean;
  set_next_layer: boolean;
  change_layer: boolean;
  broadcast: boolean;
}

interface LayerRow {
  id?: string;
  name: string;
}

const TASK_TYPE_LABELS: Record<TaskType, string> = {
  restart: 'Рестарт',
  set_next_layer: 'Слой (следующий)',
  change_layer: 'Слой (сейчас)',
  broadcast: 'Оповещение',
};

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

const ALL_TASK_TYPES: TaskType[] = ['restart', 'set_next_layer', 'change_layer', 'broadcast'];

const EMPTY_CAPS: Capabilities = {
  restart: false,
  set_next_layer: false,
  change_layer: false,
  broadcast: false,
};

function isLayerType(taskType: TaskType): boolean {
  return taskType === 'set_next_layer' || taskType === 'change_layer';
}

/** Milliseconds of a `datetime-local` value read as UTC; `NaN` for an incomplete value. */
function utcMillis(localValue: string): number {
  return Date.parse(`${localValue}Z`);
}

/** ISO form of a run timestamp; the raw value when it is not a valid date. */
function formatRunTime(value: string): string {
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : time.toISOString();
}

/**
 * AUTO-2 (#73): manages the general `scheduled_tasks` for a server — restart,
 * layer change (`set_next_layer`/`change_layer`) and broadcast actions run on a
 * one-off instant or a recurring 5-field cron — plus a read-only execution
 * history. Backed by `/api/v1/servers/:id/scheduled-tasks`; execution happens
 * out-of-band in `@squad/worker-scheduler`. Actions the caller lacks permission
 * for (per the API's `capabilities`) are hidden.
 */
export default function SchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);

  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [runs, setRuns] = useState<TaskRun[]>([]);
  const [caps, setCaps] = useState<Capabilities>(EMPTY_CAPS);
  const [pool, setPool] = useState<LayerRow[]>([]);
  const [loading, setLoading] = useState(true);
  // Distinguishes "the load failed" from "there is nothing": caps and tasks
  // default to empty, which must never be read as a permission problem or an
  // empty schedule.
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [taskToDelete, setTaskToDelete] = useState<ScheduledTask | null>(null);
  // Generation of the newest load: a response of an older one (another server,
  // or a refresh that lost the race) never reaches state.
  const loadSeq = useRef(0);

  const [name, setName] = useState('');
  const [taskType, setTaskType] = useState<TaskType>('restart');
  const [layer, setLayer] = useState('');
  const [message, setMessage] = useState('');
  const [scheduleMode, setScheduleMode] = useState<ScheduleMode>('one_off');
  const [scheduledAt, setScheduledAt] = useState('');
  const [recurrence, setRecurrence] = useState('');

  // MSG-4 (#187): broadcast rotation + fan-out targets.
  const [templates, setTemplates] = useState<MessageTemplate[]>([]);
  const [serverList, setServerList] = useState<ServerRow[]>([]);
  const [rotation, setRotation] = useState<string[]>([]);
  const [selectedServerIds, setSelectedServerIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setErr(null);
    try {
      const [tasksBody, historyBody, layersBody] = await Promise.all([
        apiFetch<{ tasks: ScheduledTask[]; capabilities: Capabilities }>(
          `/api/v1/servers/${id}/scheduled-tasks`,
        ),
        apiFetch<{ runs: TaskRun[] }>(`/api/v1/servers/${id}/scheduled-tasks/history`),
        apiFetch<{ rows: LayerRow[] }>('/api/v1/layers'),
      ]);
      if (seq !== loadSeq.current) return;
      setTasks(tasksBody.tasks);
      setCaps(tasksBody.capabilities);
      setRuns(historyBody.runs);
      setPool(layersBody.rows);
      setLoaded(true);

      // Broadcast extras (templates + servers) are best-effort: a failure here
      // only disables the template picker / server multi-select, never the page.
      try {
        const [templatesRes, serversRes] = await Promise.all([
          apiResult<MessageTemplate[]>('/api/v1/message-templates'),
          apiResult<{ items: ServerRow[] }>('/api/v1/servers'),
        ]);
        if (seq !== loadSeq.current) return;
        if (templatesRes.ok) setTemplates(templatesRes.data);
        if (serversRes.ok) setServerList(serversRes.data.items ?? []);
      } catch {
        // ignore — broadcast extras stay empty
      }
    } catch (e) {
      if (seq === loadSeq.current) setErr(describeHttpError(e));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [id]);

  // Mutations reload through this ref: a closure captured at click time would
  // reload the server the page showed then, not the one it shows now.
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    setLoading(true);
    setLoaded(false);
    setTasks([]);
    setRuns([]);
    setCaps(EMPTY_CAPS);
    void load();
    return () => {
      loadSeq.current += 1;
    };
  }, [load]);

  const allowedTypes = useMemo(() => ALL_TASK_TYPES.filter((t) => caps[t]), [caps]);
  const canEditAny = allowedTypes.length > 0;

  // Keep the selected task type valid as capabilities load in.
  useEffect(() => {
    if (allowedTypes.length > 0 && !allowedTypes.includes(taskType)) {
      setTaskType(allowedTypes[0] as TaskType);
    }
  }, [allowedTypes, taskType]);

  function canManage(type: TaskType): boolean {
    return caps[type];
  }

  const otherServers = useMemo(() => serverList.filter((s) => s.id !== id), [serverList, id]);
  const allServersSelected =
    otherServers.length > 0 && selectedServerIds.length === otherServers.length;

  // The rotation drives the broadcast; any un-added free text becomes a
  // trailing message so nothing the operator typed is lost on submit.
  const effectiveMessages = useMemo(() => {
    const list = [...rotation];
    if (taskType === 'broadcast' && message.trim() !== '') list.push(message.trim());
    return list;
  }, [rotation, message, taskType]);

  function addToRotation(text: string) {
    const trimmed = text.trim();
    if (trimmed === '') return;
    setRotation((prev) => (prev.length >= MAX_ROTATION_MESSAGES ? prev : [...prev, trimmed]));
  }
  function addCustomMessage() {
    if (message.trim() === '') return;
    addToRotation(message);
    setMessage('');
  }
  function removeFromRotation(index: number) {
    setRotation((prev) => prev.filter((_, i) => i !== index));
  }
  function toggleServer(sid: string) {
    setSelectedServerIds((prev) =>
      prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid],
    );
  }
  function toggleAllServers(checked: boolean) {
    setSelectedServerIds(checked ? otherServers.map((s) => s.id) : []);
  }

  const broadcastIntervalTooShort =
    taskType === 'broadcast' &&
    scheduleMode === 'cron' &&
    recurrence.trim() !== '' &&
    isValidCron5(recurrence) &&
    minCron5IntervalMinutes(recurrence) < MIN_BROADCAST_INTERVAL_MINUTES;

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
  const paramsValid =
    taskType === 'restart'
      ? true
      : isLayerType(taskType)
        ? layer !== ''
        : effectiveMessages.length >= 1 &&
          effectiveMessages.length <= MAX_ROTATION_MESSAGES &&
          effectiveMessages.every((text) => text.length <= BROADCAST_MESSAGE_MAX);
  const canSubmit =
    canEditAny &&
    name.trim() !== '' &&
    paramsValid &&
    scheduleValid &&
    !broadcastIntervalTooShort &&
    !saving;

  async function submit() {
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      const body: Record<string, unknown> = { name: name.trim(), task_type: taskType };
      if (isLayerType(taskType)) body.params = { layer };
      else if (taskType === 'broadcast') {
        body.params = { messages: effectiveMessages };
        if (selectedServerIds.length > 0) body.server_ids = selectedServerIds;
      }
      if (scheduleMode === 'one_off') body.scheduled_at = new Date(`${scheduledAt}Z`).toISOString();
      else body.recurrence = recurrence.trim();

      const created = await apiFetch<{ also_created?: { id: string; server_id: string }[] }>(
        `/api/v1/servers/${id}/scheduled-tasks`,
        { method: 'POST', json: body },
      );
      setName('');
      setLayer('');
      setMessage('');
      setScheduledAt('');
      setRecurrence('');
      setRotation([]);
      setSelectedServerIds([]);
      // A broadcast fan-out creates one independent task per server: say where
      // the copies went, because each one is edited and deleted on its own page.
      const copies = (created.also_created ?? []).map(
        (copy) =>
          serverList.find((server) => server.id === copy.server_id)?.display_name ?? copy.server_id,
      );
      setMsg(
        copies.length > 0
          ? `Задача создана. Копии созданы на серверах: ${copies.join(', ')}. Каждая копия редактируется и удаляется отдельно, на странице расписания своего сервера.`
          : 'Задача создана',
      );
      await loadRef.current();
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
      await loadRef.current();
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
      await loadRef.current();
    } catch (e) {
      setErr(describeServerApiError(e));
    } finally {
      setBusyTaskId(null);
    }
  }

  /** A broadcast may have copies on other servers, so its deletion is confirmed first. */
  function requestRemove(task: ScheduledTask) {
    if (task.task_type === 'broadcast') {
      setTaskToDelete(task);
      return;
    }
    void remove(task);
  }

  if (loading) {
    return (
      <PageContainer width="wide">
        <Skeleton variant="row" count={6} label="Планировщик загружается" />
      </PageContainer>
    );
  }

  if (!loaded) {
    return (
      <PageContainer width="wide">
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить расписание"
          description={err ?? undefined}
          action={
            <Button size="sm" onClick={() => void load()}>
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
        Задачи по расписанию: рестарт, смена слоя, оповещение. Разовые или по 5-полевому cron (UTC).
        Во время обновления депота выполнение откладывается.
      </p>

      {err ? (
        <InlineBanner
          tone="crit"
          title={err}
          action={
            <Button size="sm" onClick={() => void load()}>
              Повторить
            </Button>
          }
        />
      ) : null}
      {msg ? <InlineBanner tone="good" title={msg} /> : null}

      {!canEditAny ? (
        <InlineBanner
          tone="info"
          title="Только просмотр — нужны привилегии на рестарт (server:restart), смену слоя (changemap) или оповещение (chat и role:edit)."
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
                  <Badge>{TASK_TYPE_LABELS[task.task_type]}</Badge>
                  {!task.enabled ? <Badge tone="warn">Выключена</Badge> : null}
                </div>
                <div className="mt-0.5 font-mono text-xs text-ink-3">
                  {task.recurrence
                    ? `cron: ${task.recurrence}`
                    : `разово: ${task.scheduled_at ?? '—'}`}
                  {task.params.layer ? ` · ${task.params.layer}` : ''}
                  {task.params.messages && task.params.messages.length > 0
                    ? ` · ротация ${task.params.messages.length} (индекс ${task.rotation_index ?? 0})`
                    : task.params.message
                      ? ` · «${task.params.message}»`
                      : ''}
                </div>
                {task.params.messages && task.params.messages.length > 0 ? (
                  <ol className="mt-1 space-y-0.5 text-2xs text-ink-3">
                    {task.params.messages.map((entry, index) => (
                      <li
                        key={`${task.id}-${index}`}
                        className={index === (task.rotation_index ?? 0) ? 'text-good' : ''}
                      >
                        {index + 1}. {entry}
                        {index === (task.rotation_index ?? 0) ? ' — следующее' : ''}
                      </li>
                    ))}
                  </ol>
                ) : null}
              </div>
              {canManage(task.task_type) ? (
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
                    onClick={() => requestRemove(task)}
                  >
                    удалить
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>

      {canEditAny ? (
        <Card padding="none">
          <CardHeader title="Новая задача" />
          <CardBody className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldRow label="Название задачи">
                <TextInput
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Название задачи"
                />
              </FieldRow>
              <FieldRow label="Тип задачи">
                <Select value={taskType} onChange={(e) => setTaskType(e.target.value as TaskType)}>
                  {allowedTypes.map((t) => (
                    <option key={t} value={t}>
                      {TASK_TYPE_LABELS[t]}
                    </option>
                  ))}
                </Select>
              </FieldRow>

              {isLayerType(taskType) ? (
                <FieldRow label="Слой">
                  <Select value={layer} onChange={(e) => setLayer(e.target.value)}>
                    <option value="">— выбрать слой —</option>
                    {pool.map((l) => (
                      <option key={l.id ?? l.name} value={l.name}>
                        {l.name}
                      </option>
                    ))}
                  </Select>
                </FieldRow>
              ) : null}

              {taskType === 'broadcast' ? (
                <div className="space-y-3 sm:col-span-2" data-testid="broadcast-editor">
                  <div className="flex items-end gap-2">
                    <FieldRow label="Текст оповещения" className="flex-1">
                      <TextInput
                        type="text"
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        maxLength={BROADCAST_MESSAGE_MAX}
                        placeholder="Текст оповещения"
                      />
                    </FieldRow>
                    <Button
                      onClick={addCustomMessage}
                      disabled={message.trim() === '' || rotation.length >= MAX_ROTATION_MESSAGES}
                      aria-label="добавить в ротацию"
                    >
                      Добавить
                    </Button>
                  </div>

                  <div className="space-y-1">
                    <p className="text-xs text-ink-3">
                      Шаблоны ({'{server}'} подставляется при отправке для каждого сервера):
                    </p>
                    <TemplatePicker templates={templates} context={{}} onSelect={addToRotation} />
                  </div>

                  <div className="space-y-1">
                    <p className="text-xs text-ink-3">
                      Ротация ({rotation.length}/{MAX_ROTATION_MESSAGES}) — по кругу за каждый
                      запуск:
                    </p>
                    <ol className="space-y-1" data-testid="broadcast-rotation">
                      {rotation.length === 0 ? (
                        <li className="text-xs text-ink-3">
                          Пусто — выберите шаблон или добавьте текст.
                        </li>
                      ) : null}
                      {rotation.map((entry, index) => (
                        <li
                          key={`${index}-${entry}`}
                          className="flex items-center justify-between gap-2 rounded-ctl border border-line bg-raised px-2 py-1 text-xs text-ink"
                        >
                          <span className="truncate">
                            {index + 1}. {entry}
                          </span>
                          <IconButton
                            icon={<span aria-hidden="true">×</span>}
                            label={`убрать из ротации ${index + 1}`}
                            tone="destructive"
                            onClick={() => removeFromRotation(index)}
                          />
                        </li>
                      ))}
                    </ol>
                  </div>

                  {otherServers.length > 0 ? (
                    <fieldset className="space-y-1">
                      <legend className="text-xs text-ink-3">Серверы получатели</legend>
                      <Checkbox
                        label="Все серверы"
                        checked={allServersSelected}
                        onChange={(e) => toggleAllServers(e.target.checked)}
                      />
                      {otherServers.map((s) => (
                        <Checkbox
                          key={s.id}
                          label={s.display_name}
                          checked={selectedServerIds.includes(s.id)}
                          onChange={() => toggleServer(s.id)}
                        />
                      ))}
                    </fieldset>
                  ) : null}
                </div>
              ) : null}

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
            {broadcastIntervalTooShort ? (
              <p className="text-xs text-crit" data-testid="broadcast-interval-hint">
                Слишком часто: минимальный интервал оповещения — {MIN_BROADCAST_INTERVAL_MINUTES}{' '}
                мин.
              </p>
            ) : null}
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
                  <Th>Когда (UTC)</Th>
                  <Th>Задача</Th>
                  <Th>Результат</Th>
                </TableRow>
              </TableHead>
              <TableBody>
                {runs.map((run) => (
                  <TableRow key={run.id}>
                    <Td>{formatRunTime(run.executed_at)}</Td>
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

      <AlertDialog
        open={taskToDelete !== null}
        onClose={() => setTaskToDelete(null)}
        title="Удалить оповещение"
        body={`Задача «${taskToDelete?.name ?? ''}» будет удалена только на этом сервере. Если оповещение создавалось сразу для нескольких серверов, его копии на других серверах останутся — удалите их на страницах расписания этих серверов.`}
        confirmLabel="Удалить"
        cancelLabel="Отмена"
        tone="destructive"
        busy={busyTaskId !== null}
        onConfirm={async () => {
          if (!taskToDelete) return;
          const task = taskToDelete;
          setTaskToDelete(null);
          await remove(task);
        }}
      />
    </PageContainer>
  );
}
