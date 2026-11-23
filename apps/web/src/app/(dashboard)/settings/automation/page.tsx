'use client';

import { useState } from 'react';
import { RuleRowControls } from '@/components/RuleRowControls';
import { EntitySheet, ResponsiveList } from '@/components/templates';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardHeader,
  DateTime,
  EmptyState,
  FieldRow,
  GroupedRow,
  InlineBanner,
  PageHeader,
  PlusIcon,
  Select,
  Skeleton,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Textarea,
  TextInput,
  Th,
} from '@/components/ui';
import { ApiError, apiFetch, apiResult, apiSend } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';
import { describeMatched, sampleFor as sampleForCondition } from './helpers';

interface AutomationRule {
  id: string;
  server_id: string | null;
  name: string;
  condition_type: string;
  condition: Record<string, unknown>;
  action_type: string;
  action: Record<string, unknown>;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

interface AutomationRun {
  id: string;
  rule_id: string;
  rule_name: string | null;
  condition_type: string | null;
  action_type: string | null;
  fired_at: string;
  matched: Record<string, unknown>;
  action_result: Record<string, unknown> | null;
  dry_run: boolean;
  status: string;
}

const CONDITION_OPTIONS = [
  { value: 'chat_keyword', label: 'Ключевое слово в чате' },
  { value: 'player_count', label: 'Число игроков' },
  { value: 'time_of_day', label: 'Время суток' },
  { value: 'player_flag', label: 'Флаг игрока' },
] as const;

const ACTION_OPTIONS = [
  { value: 'rcon_command', label: 'RCON-команда' },
  { value: 'kick', label: 'Кик' },
  { value: 'warn', label: 'Предупреждение' },
  { value: 'notify_admin', label: 'Уведомить админа' },
] as const;

/** Операторы сравнения хранятся кодом, а оператору показываются знаком и словом. */
const OPERATOR_OPTIONS = [
  { value: 'gte', label: '≥ не меньше' },
  { value: 'lte', label: '≤ не больше' },
  { value: 'gt', label: '> больше' },
  { value: 'lt', label: '< меньше' },
  { value: 'eq', label: '= равно' },
] as const;

const RCON_COMMANDS = [
  'AdminBroadcast',
  'AdminChangeLayer',
  'AdminSetNextLayer',
  'AdminEndMatch',
  'AdminKick',
  'AdminWarn',
] as const;

/** Исход запуска: тон подложки и русская подпись, которая его дублирует (§5). */
const RUN_STATUS: Record<
  string,
  { tone: 'good' | 'accent' | 'neutral' | 'warn' | 'crit'; label: string }
> = {
  executed: { tone: 'good', label: 'Выполнено' },
  matched: { tone: 'accent', label: 'Условие совпало' },
  no_match: { tone: 'neutral', label: 'Не совпало' },
  skipped: { tone: 'warn', label: 'Пропущено' },
  failed: { tone: 'crit', label: 'Ошибка' },
};

/** Russian text for the machine codes the automation-rules API answers with. */
const AUTOMATION_ERROR_TEXT: Record<string, string> = {
  automation_rule_not_found: 'правило не найдено — возможно, его уже удалили',
  server_not_found: 'сервер не найден',
  invalid_condition: 'условие правила заполнено некорректно',
  invalid_action: 'действие правила заполнено некорректно',
  insert_failed: 'правило не удалось сохранить',
  forbidden: 'недостаточно прав',
};

/** Russian reason for a failed automation call: a known API code, else the HTTP status. */
function describeAutomationError(error: unknown): string {
  if (error instanceof ApiError) {
    const code = error.jsonBody<{ error?: unknown }>()?.error;
    if (typeof code === 'string' && AUTOMATION_ERROR_TEXT[code]) return AUTOMATION_ERROR_TEXT[code];
    // A schema rejection carries an English validator message; do not show it.
    if (error.status === 400) return 'введённые значения не прошли проверку';
  }
  return describeLoadError(error);
}

function runStatus(status: string) {
  return RUN_STATUS[status] ?? { tone: 'neutral' as const, label: status };
}

/**
 * Condition kinds whose worker really retries a failure a later attempt can fix: the
 * `time_of_day` cooldown and the `player_count` latch are cut to a short back-off, so the rule
 * fires again on its own. Any other kind only fires again on its next qualifying event.
 */
const SELF_RETRYING_CONDITIONS = ['time_of_day', 'player_count'];

/**
 * Why a run failed: `action_result.error` plus whether the worker will try again, which depends on
 * the rule's condition kind. `null` when the run carries no error (an executed or skipped run).
 * A run of a deleted rule (`conditionType` null) has no kind to judge, so it gets no hint for a
 * retryable failure.
 */
function runFailureNote(
  actionResult: Record<string, unknown> | null,
  conditionType: string | null,
): { error: string; retryHint: string | null } | null {
  if (typeof actionResult?.error !== 'string') return null;
  const { retryable } = actionResult;
  let retryHint: string | null = null;
  if (retryable === true && conditionType !== null) {
    retryHint = SELF_RETRYING_CONDITIONS.includes(conditionType)
      ? 'будет повторено'
      : 'повтор возможен при следующем событии';
  }
  if (retryable === false) retryHint = 'не будет повторено';
  return { error: actionResult.error, retryHint };
}

function conditionLabel(type: string): string {
  return CONDITION_OPTIONS.find((o) => o.value === type)?.label ?? type;
}
function actionLabel(type: string): string {
  return ACTION_OPTIONS.find((o) => o.value === type)?.label ?? type;
}

const EMPTY_FORM = {
  name: '',
  conditionType: 'chat_keyword',
  keyword: '',
  operator: 'gte',
  threshold: 60,
  startMinute: 0,
  endMinute: 300,
  timezone: 'UTC',
  flag: '',
  actionType: 'warn',
  command: 'AdminBroadcast',
  commandArgs: '',
  reason: '',
  message: '',
};

type Form = typeof EMPTY_FORM;

function buildCondition(form: Form): Record<string, unknown> {
  switch (form.conditionType) {
    case 'chat_keyword':
      return { keyword: form.keyword.trim() };
    case 'player_count':
      return { operator: form.operator, threshold: form.threshold };
    case 'time_of_day':
      return { startMinute: form.startMinute, endMinute: form.endMinute, timezone: form.timezone };
    case 'player_flag':
      return { flag: form.flag.trim() };
    default:
      return {};
  }
}

function buildAction(form: Form): Record<string, unknown> {
  switch (form.actionType) {
    case 'rcon_command':
      return {
        command: form.command,
        args: form.commandArgs
          .split('\n')
          .map((a) => a.trim())
          .filter(Boolean),
      };
    case 'kick':
      return { reason: form.reason };
    case 'warn':
      return { message: form.message.trim() };
    case 'notify_admin':
      return { message: form.message.trim() };
    default:
      return {};
  }
}

/** A representative sample for the dry-run, derived from the rule's condition. */
function sampleFor(rule: AutomationRule): Record<string, unknown> {
  return sampleForCondition(rule.condition_type, rule.condition);
}

export default function AutomationPage() {
  const rulesRead = useApiResource<AutomationRule[]>('/api/v1/automation-rules');
  const runsRead = useApiResource<AutomationRun[]>('/api/v1/automation-runs');
  const { me } = useMe();
  const rules = rulesRead.data;
  const runs = runsRead.data;
  const loadFailed = rulesRead.error !== null || runsRead.error !== null;
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<Form>({ ...EMPTY_FORM });
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AutomationRule | null>(null);

  const refresh = () => Promise.all([rulesRead.refresh(), runsRead.refresh()]);

  const canManage = hasPermission(me, 'trigger:edit');

  async function createRule() {
    if (!form.name.trim()) {
      setError('Укажите имя правила.');
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const res = await apiResult<unknown>('/api/v1/automation-rules', {
        method: 'POST',
        json: {
          name: form.name.trim(),
          condition_type: form.conditionType,
          condition: buildCondition(form),
          action_type: form.actionType,
          action: buildAction(form),
          enabled: true,
        },
        discardBody: true,
      });
      if (!res.ok) throw res.error;
      setForm({ ...EMPTY_FORM });
      setCreateOpen(false);
      await refresh();
    } catch (err) {
      setError(`Не удалось создать правило: ${describeAutomationError(err)}`);
    } finally {
      setCreating(false);
    }
  }

  async function setRuleEnabled(rule: AutomationRule, enabled: boolean) {
    if (!canManage) return;
    setBusyId(rule.id);
    setError(null);
    try {
      await apiSend(`/api/v1/automation-rules/${rule.id}`, {
        method: 'PUT',
        json: { enabled },
      });
      await refresh();
    } catch (err) {
      setError(`Не удалось изменить статус: ${describeAutomationError(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  async function dryRun(rule: AutomationRule) {
    if (!canManage) return;
    setBusyId(rule.id);
    setError(null);
    setNotice(null);
    try {
      const outcome = await apiFetch<{ matched: boolean }>(
        `/api/v1/automation-rules/${rule.id}/dry-run`,
        { method: 'POST', json: { sample: sampleFor(rule) } },
      );
      setNotice(
        outcome.matched
          ? `Тест правила «${rule.name}»: условие сработало (действие НЕ выполнено).`
          : `Тест правила «${rule.name}»: условие не сработало.`,
      );
      await refresh();
    } catch (err) {
      setError(`Не удалось протестировать: ${describeAutomationError(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  async function removeRule(rule: AutomationRule) {
    if (!canManage) return;
    setBusyId(rule.id);
    setError(null);
    try {
      await apiSend(`/api/v1/automation-rules/${rule.id}`, { method: 'DELETE' });
      await refresh();
    } catch (err) {
      setError(`Не удалось удалить: ${describeAutomationError(err)}`);
    } finally {
      setBusyId(null);
      setPendingDelete(null);
    }
  }

  const loading = !rules || !runs || !me;

  function openCreate() {
    setError(null);
    setNotice(null);
    setCreateOpen(true);
  }

  return (
    <>
      <PageHeader
        title="Автоматизация"
        subtitle={
          <span title="Ключевое слово в чате, число игроков, время суток или флаг игрока запускают RCON-команду, кик, предупреждение или уведомление админа. Кнопка «Тест» проверяет правило без выполнения действия; все срабатывания пишутся в историю и журнал аудита.">
            Правила «если условие → действие» для серверов.
          </span>
        }
        actions={
          canManage && !loading ? (
            <Button variant="primary" onClick={openCreate}>
              <PlusIcon />
              Создать правило
            </Button>
          ) : undefined
        }
      />

      {!loading && !canManage ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="У вас нет прав на изменение правил автоматизации."
        />
      ) : null}

      {loadFailed ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить автоматизацию"
          description="Часть данных не пришла — список правил или история могут быть неполными."
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {error && !createOpen ? <InlineBanner tone="crit" title={error} /> : null}
      {notice ? <InlineBanner tone="info" title={notice} /> : null}

      {loading ? (
        loadFailed ? null : (
          <>
            <Card>
              <Skeleton variant="row" count={3} label="Загрузка правил автоматизации" />
            </Card>
            <Card padding="sm">
              <SkeletonTable rows={4} cols={5} />
            </Card>
          </>
        )
      ) : (
        <>
          <Card padding="none" as="section">
            <CardHeader title="Правила" count={rules.length > 0 ? rules.length : undefined} />
            {rules.length === 0 ? (
              <EmptyState
                title="Правил пока нет"
                description={
                  canManage
                    ? 'Добавьте первое правило кнопкой «Создать правило» — до этого автоматика ничего не делает.'
                    : 'Правила добавляет администратор с правом изменения ролей.'
                }
              />
            ) : (
              <div className="divide-y divide-line">
                {rules.map((rule) => (
                  <GroupedRow
                    key={rule.id}
                    label={
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-medium">{rule.name}</span>
                        <span className="text-xs text-ink-3">
                          Если{' '}
                          <em className="text-ink-2 not-italic">
                            {conditionLabel(rule.condition_type)}
                          </em>
                          {' → '}
                          <em className="text-ink-2 not-italic">{actionLabel(rule.action_type)}</em>
                        </span>
                      </span>
                    }
                    control={
                      <>
                        {canManage ? (
                          <Button
                            size="sm"
                            disabled={busyId === rule.id}
                            onClick={() => void dryRun(rule)}
                          >
                            Тест
                          </Button>
                        ) : null}
                        <RuleRowControls
                          name={rule.name}
                          enabled={rule.enabled}
                          canManage={canManage}
                          busy={busyId === rule.id}
                          onToggle={(next) => void setRuleEnabled(rule, next)}
                          onDelete={() => setPendingDelete(rule)}
                        />
                      </>
                    }
                  />
                ))}
              </div>
            )}
          </Card>

          <Card padding="none" as="section">
            <CardHeader
              title="История срабатываний"
              count={runs.length > 0 ? runs.length : undefined}
            />
            {runs.length === 0 ? (
              <EmptyState
                title="Срабатываний пока нет"
                description="Здесь появятся запуски правил — и настоящие, и проверочные."
              />
            ) : (
              // На телефоне — карточки, как история оповещений (Ж6): пять колонок не помещались.
              <ResponsiveList
                label="История срабатываний правил автоматизации"
                framed={false}
                items={runs}
                getKey={(run) => run.id}
                renderCard={(run) => {
                  const status = runStatus(run.status);
                  const failure = runFailureNote(run.action_result, run.condition_type);
                  return (
                    <div className="space-y-1 px-3 py-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-ink">
                          {run.rule_name ?? '—'}
                        </span>
                        <Badge tone={status.tone} size="sm">
                          {status.label}
                        </Badge>
                        {run.dry_run ? (
                          <Badge tone="accent" size="sm">
                            тест
                          </Badge>
                        ) : null}
                      </div>
                      <div className="font-mono text-[11px] text-ink-3">
                        <DateTime value={run.fired_at} />
                      </div>
                      {failure ? (
                        <p className="break-words text-xs text-ink-3">
                          {failure.error}
                          {failure.retryHint ? ` (${failure.retryHint})` : ''}
                        </p>
                      ) : null}
                      <p className="text-xs text-ink-2">
                        {describeMatched(run.condition_type, run.matched)}
                      </p>
                      <details className="text-2xs text-ink-4">
                        <summary className="cursor-pointer select-none pointer-coarse:min-h-10 pointer-coarse:py-3">
                          JSON
                        </summary>
                        <code className="break-all font-mono text-ink-3">
                          {JSON.stringify(run.matched)}
                        </code>
                      </details>
                    </div>
                  );
                }}
                table={
                  <Table ariaLabel="История срабатываний правил автоматизации">
                    <TableHead>
                      <tr>
                        <Th>Время</Th>
                        <Th>Правило</Th>
                        <Th>Статус</Th>
                        <Th>Тест</Th>
                        <Th>Совпадение</Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {runs.map((run) => {
                        const status = runStatus(run.status);
                        const failure = runFailureNote(run.action_result, run.condition_type);
                        return (
                          <TableRow key={run.id}>
                            <Td className="whitespace-nowrap text-xs text-ink-2">
                              <DateTime value={run.fired_at} />
                            </Td>
                            <Td>{run.rule_name ?? '—'}</Td>
                            <Td>
                              <Badge tone={status.tone} size="sm">
                                {status.label}
                              </Badge>
                              {failure ? (
                                <p className="mt-1 break-words text-xs text-ink-3">
                                  {failure.error}
                                  {failure.retryHint ? ` (${failure.retryHint})` : ''}
                                </p>
                              ) : null}
                            </Td>
                            <Td>
                              <Badge tone={run.dry_run ? 'accent' : 'neutral'} size="sm">
                                {run.dry_run ? 'да' : 'нет'}
                              </Badge>
                            </Td>
                            <Td>
                              <span className="text-xs text-ink-2">
                                {describeMatched(run.condition_type, run.matched)}
                              </span>
                              {/* Исходные данные — по запросу, а не вместо описания (§2.G). */}
                              <details className="mt-0.5 text-2xs text-ink-4">
                                <summary className="cursor-pointer select-none pointer-coarse:min-h-10 pointer-coarse:py-3">
                                  JSON
                                </summary>
                                <code className="break-all font-mono text-ink-3">
                                  {JSON.stringify(run.matched)}
                                </code>
                              </details>
                            </Td>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                }
              />
            )}
          </Card>
        </>
      )}

      {canManage ? (
        <EntitySheet
          open={createOpen}
          onOpenChange={(open) => {
            if (!open && !creating) setCreateOpen(false);
          }}
          title="Новое правило"
          description="Автоматизация"
          submitLabel="Добавить правило"
          cancelLabel="Отмена"
          onSubmit={() => void createRule()}
          submitting={creating}
        >
          {createOpen ? (
            <div className="space-y-4">
              {error ? <InlineBanner tone="crit" title={error} /> : null}
              <FieldRow label="Имя">
                <TextInput
                  value={form.name}
                  onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="Кик за спам"
                />
              </FieldRow>

              <div className="grid grid-cols-1 gap-4">
                <FieldRow label="Условие">
                  <Select
                    value={form.conditionType}
                    onChange={(e) => setForm((p) => ({ ...p, conditionType: e.target.value }))}
                  >
                    {CONDITION_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </FieldRow>
                <FieldRow label="Действие">
                  <Select
                    value={form.actionType}
                    onChange={(e) => setForm((p) => ({ ...p, actionType: e.target.value }))}
                  >
                    {ACTION_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </FieldRow>
              </div>

              {form.conditionType === 'chat_keyword' ? (
                <FieldRow label="Ключевое слово">
                  <TextInput
                    value={form.keyword}
                    onChange={(e) => setForm((p) => ({ ...p, keyword: e.target.value }))}
                  />
                </FieldRow>
              ) : null}

              {form.conditionType === 'player_count' ? (
                <div className="grid grid-cols-1 gap-4">
                  <FieldRow label="Оператор">
                    <Select
                      value={form.operator}
                      onChange={(e) => setForm((p) => ({ ...p, operator: e.target.value }))}
                    >
                      {OPERATOR_OPTIONS.map((op) => (
                        <option key={op.value} value={op.value}>
                          {op.label}
                        </option>
                      ))}
                    </Select>
                  </FieldRow>
                  <FieldRow label="Порог">
                    <TextInput
                      type="number"
                      min={0}
                      value={form.threshold}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, threshold: Number(e.target.value) || 0 }))
                      }
                    />
                  </FieldRow>
                </div>
              ) : null}

              {form.conditionType === 'time_of_day' ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <FieldRow label="Начало, мин от 00:00">
                    <TextInput
                      type="number"
                      min={0}
                      max={1439}
                      value={form.startMinute}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, startMinute: Number(e.target.value) || 0 }))
                      }
                    />
                  </FieldRow>
                  <FieldRow label="Конец, мин от 00:00">
                    <TextInput
                      type="number"
                      min={0}
                      max={1439}
                      value={form.endMinute}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, endMinute: Number(e.target.value) || 0 }))
                      }
                    />
                  </FieldRow>
                  <FieldRow label="Часовой пояс">
                    <TextInput
                      value={form.timezone}
                      onChange={(e) => setForm((p) => ({ ...p, timezone: e.target.value }))}
                    />
                  </FieldRow>
                </div>
              ) : null}

              {form.conditionType === 'player_flag' ? (
                <FieldRow label="Флаг">
                  <TextInput
                    value={form.flag}
                    onChange={(e) => setForm((p) => ({ ...p, flag: e.target.value }))}
                    placeholder="steam_eos_conflict"
                  />
                </FieldRow>
              ) : null}

              {form.actionType === 'rcon_command' ? (
                <div className="grid grid-cols-1 gap-4">
                  <FieldRow label="Команда">
                    <Select
                      value={form.command}
                      onChange={(e) => setForm((p) => ({ ...p, command: e.target.value }))}
                    >
                      {RCON_COMMANDS.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </Select>
                  </FieldRow>
                  <FieldRow label="Аргументы" hint="По одному в строке.">
                    <Textarea
                      value={form.commandArgs}
                      onChange={(e) => setForm((p) => ({ ...p, commandArgs: e.target.value }))}
                      rows={2}
                    />
                  </FieldRow>
                </div>
              ) : null}

              {form.actionType === 'kick' ? (
                <FieldRow label="Причина кика">
                  <TextInput
                    value={form.reason}
                    onChange={(e) => setForm((p) => ({ ...p, reason: e.target.value }))}
                  />
                </FieldRow>
              ) : null}

              {form.actionType === 'warn' || form.actionType === 'notify_admin' ? (
                <FieldRow label="Сообщение">
                  <TextInput
                    value={form.message}
                    onChange={(e) => setForm((p) => ({ ...p, message: e.target.value }))}
                  />
                </FieldRow>
              ) : null}
            </div>
          ) : null}
        </EntitySheet>
      ) : null}

      <AlertDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Удалить правило"
        body={
          pendingDelete
            ? `Правило «${pendingDelete.name}» и вся его история срабатываний будут удалены без возможности восстановления.`
            : ''
        }
        confirmLabel="Удалить правило"
        busy={pendingDelete !== null && busyId === pendingDelete.id}
        onConfirm={() => {
          if (pendingDelete) void removeRule(pendingDelete);
        }}
      />
    </>
  );
}
