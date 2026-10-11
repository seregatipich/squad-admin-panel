'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertDialog,
  Badge,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  Checkbox,
  EmptyState,
  FieldRow,
  GroupedRow,
  IconButton,
  InlineBanner,
  PageHeader,
  Select,
  Skeleton,
  SkeletonTable,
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
import { ApiError, apiResult, apiSend } from '@/lib/api';
import { describeLoadError } from '@/lib/load-error';

interface AlertRule {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  channels: string[];
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

interface AlertEvent {
  id: string;
  rule_id: string;
  rule_name: string | null;
  rule_type: string | null;
  triggered_at: string;
  payload: Record<string, unknown>;
  severity: string;
  delivered: boolean;
}

interface Me {
  permissions: string[];
}

const TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string; hint: string }> = [
  {
    value: 'server_crashed',
    label: 'Падение сервера',
    hint: 'Срабатывает на событие server.crashed.',
  },
  {
    value: 'unusual_activity',
    label: 'Аномальная активность',
    hint: 'N подключений за окно из M минут.',
  },
  {
    value: 'admin_login_new_ip',
    label: 'Вход админа с нового IP',
    hint: 'Админ панели подключается с IP, которого нет в его истории.',
  },
  { value: 'custom', label: 'Своё правило', hint: 'Условие по типу события и порогу.' },
];

const CHANNEL_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'email', label: 'Email' },
  { value: 'webpush', label: 'Web Push' },
];

/** Важность срабатывания: тон подложки и русская подпись, которая его дублирует (§5). */
const SEVERITY: Record<string, { tone: 'crit' | 'warn' | 'accent'; label: string }> = {
  critical: { tone: 'crit', label: 'Критично' },
  warning: { tone: 'warn', label: 'Предупреждение' },
  info: { tone: 'accent', label: 'Информация' },
};

function severityBadge(severity: string) {
  return SEVERITY[severity] ?? { tone: 'accent' as const, label: severity };
}

function channelLabel(channel: string): string {
  return CHANNEL_OPTIONS.find((option) => option.value === channel)?.label ?? channel;
}

// Read-only labels for rule types that exist but are not creatable through
// the form (system-seeded, e.g. VIPSUB-4's role_expiring) — deliberately kept
// out of TYPE_OPTIONS.
const READONLY_TYPE_LABELS: Record<string, string> = {
  role_expiring: 'Истечение VIP',
};

/** System-seeded rules are immutable: the API answers 409 to any PUT or DELETE on them. */
function isSystemRule(rule: AlertRule): boolean {
  return rule.type in READONLY_TYPE_LABELS;
}

function typeLabel(type: string): string {
  return (
    TYPE_OPTIONS.find((option) => option.value === type)?.label ??
    READONLY_TYPE_LABELS[type] ??
    type
  );
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU');
}

/** Russian text for the machine codes the alert-rules API answers with. */
const ALERT_ERROR_TEXT: Record<string, string> = {
  system_rule_immutable: 'системное правило нельзя изменить или удалить',
  alert_rule_not_found: 'правило не найдено — возможно, его уже удалили',
  invalid_config: 'параметры правила не прошли проверку',
  forbidden: 'недостаточно прав',
  unauthenticated: 'сессия истекла, войдите заново',
  insert_failed: 'правило не удалось сохранить',
};

/** Russian reason for a failed alert-rule call: a known API code, else the HTTP status. */
function describeAlertError(error: unknown): string {
  if (error instanceof ApiError) {
    const code = error.jsonBody<{ error?: unknown }>()?.error;
    if (typeof code === 'string' && ALERT_ERROR_TEXT[code]) return ALERT_ERROR_TEXT[code];
  }
  return describeLoadError(error);
}

/**
 * The add-rule form. The numeric fields stay raw text while the operator types
 * (a cleared field must not snap to a default) and are parsed on submit.
 */
const EMPTY_FORM = {
  name: '',
  type: 'server_crashed',
  channels: ['email'] as string[],
  windowMinutes: '5',
  connectThreshold: '20',
  eventKind: '',
  threshold: '0',
};

/** Parses a whole number of at least `min`; `null` for empty, fractional or malformed text. */
function parseWholeNumber(raw: string, min: number): number | null {
  if (!/^\d+$/.test(raw.trim())) return null;
  const value = Number(raw);
  return value >= min ? value : null;
}

/** Why the numeric fields of the selected rule type cannot be submitted, or `null` when they can. */
function validateNumericFields(form: typeof EMPTY_FORM): string | null {
  if (form.type === 'unusual_activity') {
    if (parseWholeNumber(form.windowMinutes, 1) === null) {
      return 'Окно должно быть целым числом минут, не меньше 1.';
    }
    if (parseWholeNumber(form.connectThreshold, 1) === null) {
      return 'Порог подключений должен быть целым числом, не меньше 1.';
    }
  }
  if (form.type === 'custom' && parseWholeNumber(form.threshold, 0) === null) {
    return 'Порог должен быть целым неотрицательным числом.';
  }
  return null;
}

function buildConfig(form: typeof EMPTY_FORM): Record<string, unknown> {
  if (form.type === 'unusual_activity') {
    return {
      windowMinutes: Number(form.windowMinutes),
      connectThreshold: Number(form.connectThreshold),
    };
  }
  if (form.type === 'custom') {
    const config: Record<string, unknown> = { eventKind: form.eventKind.trim() };
    if (Number(form.threshold) > 0) config.threshold = Number(form.threshold);
    return config;
  }
  return {};
}

export default function AlertsPage() {
  const [rules, setRules] = useState<AlertRule[] | null>(null);
  const [events, setEvents] = useState<AlertEvent[] | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AlertRule | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [rulesRes, eventsRes, meRes] = await Promise.all([
        apiResult<AlertRule[]>('/api/v1/alert-rules'),
        apiResult<AlertEvent[]>('/api/v1/alerts'),
        apiResult<Me>('/api/v1/me'),
      ]);
      // A failed leg falls back to whatever was already loaded (or an empty
      // list on the very first load) instead of leaving its state null
      // forever — otherwise `loading` below never clears and the retry
      // banner sits behind a permanent skeleton (#670).
      if (rulesRes.ok) setRules(rulesRes.data);
      else setRules((prev) => prev ?? []);
      if (eventsRes.ok) setEvents(eventsRes.data);
      else setEvents((prev) => prev ?? []);
      if (meRes.ok) setMe(meRes.data);
      else setMe((prev) => prev ?? { permissions: [] });
      setLoadFailed(!rulesRes.ok || !eventsRes.ok || !meRes.ok);
    } catch {
      // Network-level failure (offline, DNS, aborted): still surface the
      // retry banner instead of leaving the page an unhandled rejection
      // with no error UI at all.
      setRules((prev) => prev ?? []);
      setEvents((prev) => prev ?? []);
      setMe((prev) => prev ?? { permissions: [] });
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canManage = me?.permissions.includes('role:edit') ?? false;

  function toggleChannel(channel: string) {
    setForm((prev) => ({
      ...prev,
      channels: prev.channels.includes(channel)
        ? prev.channels.filter((entry) => entry !== channel)
        : [...prev.channels, channel],
    }));
  }

  async function createRule(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.name.trim()) {
      setError('Укажите имя правила.');
      return;
    }
    if (form.type === 'custom' && !form.eventKind.trim()) {
      setError('Для своего правила укажите тип события (eventKind).');
      return;
    }
    const numericError = validateNumericFields(form);
    if (numericError) {
      setError(numericError);
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await apiSend('/api/v1/alert-rules', {
        method: 'POST',
        json: {
          name: form.name.trim(),
          type: form.type,
          config: buildConfig(form),
          channels: form.channels,
          enabled: true,
        },
      });
      setForm({ ...EMPTY_FORM });
      await refresh();
    } catch (err) {
      setError(`Не удалось создать правило: ${describeAlertError(err)}`);
    } finally {
      setCreating(false);
    }
  }

  async function setRuleEnabled(rule: AlertRule, enabled: boolean) {
    if (!canManage) return;
    setBusyId(rule.id);
    setError(null);
    try {
      await apiSend(`/api/v1/alert-rules/${rule.id}`, {
        method: 'PUT',
        json: { enabled },
      });
      await refresh();
    } catch (err) {
      setError(`Не удалось изменить статус: ${describeAlertError(err)}`);
    } finally {
      setBusyId(null);
    }
  }

  async function removeRule(rule: AlertRule) {
    if (!canManage) return;
    setBusyId(rule.id);
    setError(null);
    try {
      await apiSend(`/api/v1/alert-rules/${rule.id}`, { method: 'DELETE' });
      await refresh();
    } catch (err) {
      setError(`Не удалось удалить: ${describeAlertError(err)}`);
    } finally {
      setBusyId(null);
      setPendingDelete(null);
    }
  }

  const loading = !rules || !events || !me;
  const selectedType = TYPE_OPTIONS.find((option) => option.value === form.type);

  return (
    <>
      <PageHeader
        title="Оповещения"
        subtitle="Правила оповещений о падении сервера, аномальной активности и входе админов с нового IP. Доставка по Email и Web Push включается ключами окружения; без них срабатывания записываются в историю без отправки."
      />

      {!loading && !canManage ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="У вас нет прав на изменение правил оповещений."
        />
      ) : null}

      {loadFailed ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить оповещения"
          description="Часть данных не пришла — список правил или история могут быть неполными."
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {error ? <InlineBanner tone="crit" title={error} /> : null}

      {loading ? (
        <>
          <Card>
            <Skeleton variant="row" count={3} label="Загрузка правил оповещений" />
          </Card>
          <Card padding="sm">
            <SkeletonTable rows={4} cols={5} />
          </Card>
        </>
      ) : (
        <>
          {canManage ? (
            <Card padding="none" as="section">
              <CardHeader title="Добавить правило" />
              <form onSubmit={createRule}>
                <CardBody className="space-y-4">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <FieldRow label="Имя">
                      <TextInput
                        value={form.name}
                        onChange={(event) =>
                          setForm((prev) => ({ ...prev, name: event.target.value }))
                        }
                        placeholder="Падение боевого сервера"
                      />
                    </FieldRow>
                    <FieldRow label="Тип" hint={selectedType?.hint}>
                      <Select
                        value={form.type}
                        onChange={(event) =>
                          setForm((prev) => ({ ...prev, type: event.target.value }))
                        }
                      >
                        {TYPE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </Select>
                    </FieldRow>
                  </div>

                  {form.type === 'unusual_activity' ? (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <FieldRow label="Окно, мин">
                        <TextInput
                          type="number"
                          min={1}
                          value={form.windowMinutes}
                          onChange={(event) =>
                            setForm((prev) => ({
                              ...prev,
                              windowMinutes: event.target.value,
                            }))
                          }
                        />
                      </FieldRow>
                      <FieldRow label="Порог подключений">
                        <TextInput
                          type="number"
                          min={1}
                          value={form.connectThreshold}
                          onChange={(event) =>
                            setForm((prev) => ({
                              ...prev,
                              connectThreshold: event.target.value,
                            }))
                          }
                        />
                      </FieldRow>
                    </div>
                  ) : null}

                  {form.type === 'custom' ? (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <FieldRow label="Тип события (eventKind)">
                        <TextInput
                          value={form.eventKind}
                          onChange={(event) =>
                            setForm((prev) => ({ ...prev, eventKind: event.target.value }))
                          }
                          placeholder="rcon.disconnected"
                        />
                      </FieldRow>
                      <FieldRow label="Порог" hint="0 — без порога.">
                        <TextInput
                          type="number"
                          min={0}
                          value={form.threshold}
                          onChange={(event) =>
                            setForm((prev) => ({
                              ...prev,
                              threshold: event.target.value,
                            }))
                          }
                        />
                      </FieldRow>
                    </div>
                  ) : null}

                  <fieldset className="space-y-1">
                    <legend className="text-xs font-medium text-ink-2">Каналы доставки</legend>
                    <div className="flex flex-wrap gap-4">
                      {CHANNEL_OPTIONS.map((option) => (
                        <Checkbox
                          key={option.value}
                          label={option.label}
                          checked={form.channels.includes(option.value)}
                          onChange={() => toggleChannel(option.value)}
                        />
                      ))}
                    </div>
                  </fieldset>
                </CardBody>
                <CardFooter>
                  <Button type="submit" variant="primary" loading={creating}>
                    Добавить правило
                  </Button>
                </CardFooter>
              </form>
            </Card>
          ) : null}

          <Card padding="none" as="section">
            <CardHeader title="Правила" count={rules.length > 0 ? rules.length : undefined} />
            {rules.length === 0 ? (
              <EmptyState
                title="Правил пока нет"
                description={
                  canManage
                    ? 'Добавьте первое правило формой выше — до этого срабатывания не записываются.'
                    : 'Правила добавляет администратор с правом изменения ролей.'
                }
              />
            ) : (
              <div className="divide-y divide-line">
                {rules.map((rule) => (
                  <GroupedRow
                    key={rule.id}
                    label={
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{rule.name}</span>
                        <Badge size="sm">{typeLabel(rule.type)}</Badge>
                        {rule.channels.map((channel) => (
                          <Badge key={channel} size="sm">
                            {channelLabel(channel)}
                          </Badge>
                        ))}
                      </span>
                    }
                    control={
                      <>
                        <span className="text-xs text-ink-3">
                          {rule.enabled ? 'Включено' : 'Выключено'}
                        </span>
                        <Switch
                          label={`Включить правило ${rule.name}`}
                          checked={rule.enabled}
                          disabled={!canManage || isSystemRule(rule) || busyId === rule.id}
                          onChange={(next) => void setRuleEnabled(rule, next)}
                        />
                        {isSystemRule(rule) ? (
                          <Badge size="sm">Системное</Badge>
                        ) : canManage ? (
                          <IconButton
                            icon={<TrashIcon />}
                            label={`Удалить правило ${rule.name}`}
                            tone="destructive"
                            disabled={busyId === rule.id}
                            onClick={() => setPendingDelete(rule)}
                          />
                        ) : null}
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
              count={events.length > 0 ? events.length : undefined}
            />
            {events.length === 0 ? (
              <EmptyState
                title="Срабатываний пока нет"
                description="Здесь появятся события, поднятые правилами, — вместе с тем, ушло ли по ним оповещение."
              />
            ) : (
              <Table ariaLabel="История срабатываний правил">
                <TableHead>
                  <tr>
                    <Th>Время</Th>
                    <Th>Правило</Th>
                    <Th>Важность</Th>
                    <Th>Доставлено</Th>
                    <Th>Данные</Th>
                  </tr>
                </TableHead>
                <TableBody>
                  {events.map((event) => {
                    const severity = severityBadge(event.severity);
                    return (
                      <TableRow key={event.id}>
                        <Td className="whitespace-nowrap text-xs text-ink-2">
                          {formatDate(event.triggered_at)}
                        </Td>
                        <Td>
                          {event.rule_name ?? '—'}
                          {event.rule_type ? (
                            <span className="ml-1 text-xs text-ink-3">
                              ({typeLabel(event.rule_type)})
                            </span>
                          ) : null}
                        </Td>
                        <Td>
                          <Badge tone={severity.tone} size="sm">
                            {severity.label}
                          </Badge>
                        </Td>
                        <Td>
                          <Badge tone={event.delivered ? 'good' : 'neutral'} size="sm">
                            {event.delivered ? 'да' : 'нет'}
                          </Badge>
                        </Td>
                        <Td>
                          <code className="break-all font-mono text-2xs text-ink-3">
                            {JSON.stringify(event.payload)}
                          </code>
                        </Td>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Card>
        </>
      )}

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
        cancelLabel="Отмена"
        tone="destructive"
        busy={pendingDelete !== null && busyId === pendingDelete.id}
        onConfirm={() => {
          if (pendingDelete) void removeRule(pendingDelete);
        }}
      />
    </>
  );
}
