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
  Checkbox,
  DateTime,
  EmptyState,
  FieldRow,
  GroupedRow,
  InlineBanner,
  PageHeader,
  Select,
  Skeleton,
  SkeletonTable,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  TextInput,
  Th,
} from '@/components/ui';
import { apiSend } from '@/lib/api';
import { describeKnownError } from '@/lib/api-error-text';
import { hasPermission, useMe } from '@/lib/me-context';
import { useApiResource } from '@/lib/use-polled-resource';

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

const TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string; hint: string }> = [
  {
    value: 'server_crashed',
    label: 'Падение сервера',
    hint: 'Срабатывает, когда игровой сервер падает.',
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

/** Как назвать поле данных срабатывания по-русски; ключи-идентификаторы остаются только в JSON. */
const PAYLOAD_TEXT: Record<string, (value: unknown) => string> = {
  server: (v) => `сервер ${String(v)}`,
  server_name: (v) => `сервер ${String(v)}`,
  exit_code: (v) => `код выхода ${String(v)}`,
  connectCount: (v) => `подключений: ${String(v)}`,
  windowMinutes: (v) => `за ${String(v)} мин`,
  threshold: (v) => `порог ${String(v)}`,
  ip: (v) => `IP ${String(v)}`,
  source_name: (v) => `источник «${String(v)}»`,
  consecutive_failures: (v) => `неудач подряд: ${String(v)}`,
  error: (v) => `ошибка: ${String(v)}`,
  age_seconds: (v) => `список не обновлялся ${Math.round(Number(v) / 60)} мин`,
  stale: (v) => `устаревших списков: ${String(v)}`,
};

/**
 * Человеческая строка по данным срабатывания (§2.G): «сервер Narva, код выхода 1». Сырой JSON —
 * в раскрытии под ней (ревью П5 W5).
 */
function describeAlertPayload(payload: Record<string, unknown>): string {
  const parts = Object.entries(payload)
    .filter(([key, value]) => value !== null && value !== undefined && key in PAYLOAD_TEXT)
    .map(([key, value]) => (PAYLOAD_TEXT[key] as (v: unknown) => string)(value));
  if (parts.length === 0) return 'Подробности — в JSON';
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function typeLabel(type: string): string {
  return TYPE_OPTIONS.find((option) => option.value === type)?.label ?? type;
}

/** Russian text for the machine codes the alert-rules API answers with. */
const ALERT_ERROR_TEXT: Record<string, string> = {
  alert_rule_not_found: 'правило не найдено — возможно, его уже удалили',
  invalid_config: 'параметры правила не прошли проверку',
  forbidden: 'недостаточно прав',
  unauthenticated: 'сессия истекла, войдите заново',
  insert_failed: 'правило не удалось сохранить',
};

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
  // A failed leg shows the retry banner and falls back to what was already loaded.
  const rulesRead = useApiResource<AlertRule[]>('/api/v1/alert-rules');
  const eventsRead = useApiResource<AlertEvent[]>('/api/v1/alerts');
  const { me, loading: meLoading } = useMe();
  const rules = rulesRead.data ?? [];
  const events = eventsRead.data ?? [];
  const loadFailed = rulesRead.error !== null || eventsRead.error !== null;
  const loading = rulesRead.loading || eventsRead.loading || meLoading;
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [creating, setCreating] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AlertRule | null>(null);

  const refresh = () => Promise.all([rulesRead.refresh(), eventsRead.refresh()]);

  const canManage = hasPermission(me, 'role:edit');

  function toggleChannel(channel: string) {
    setForm((prev) => ({
      ...prev,
      channels: prev.channels.includes(channel)
        ? prev.channels.filter((entry) => entry !== channel)
        : [...prev.channels, channel],
    }));
  }

  async function createRule() {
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
      setCreateOpen(false);
      await refresh();
    } catch (err) {
      setError(`Не удалось создать правило: ${describeKnownError(err, ALERT_ERROR_TEXT)}`);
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
      setError(`Не удалось изменить статус: ${describeKnownError(err, ALERT_ERROR_TEXT)}`);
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
      setError(`Не удалось удалить: ${describeKnownError(err, ALERT_ERROR_TEXT)}`);
    } finally {
      setBusyId(null);
      setPendingDelete(null);
    }
  }

  const selectedType = TYPE_OPTIONS.find((option) => option.value === form.type);

  function openCreate() {
    setError(null);
    setCreateOpen(true);
  }

  return (
    <>
      <PageHeader
        title="Оповещения"
        subtitle={
          <span title="Доставка по Email и Web Push включается ключами окружения; без них срабатывания записываются в историю без отправки.">
            Падение сервера, аномальная активность и вход админов с нового IP.
          </span>
        }
        actions={
          canManage && !loading ? (
            <Button variant="primary" onClick={openCreate}>
              Новое правило
            </Button>
          ) : undefined
        }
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

      {error && !createOpen ? <InlineBanner tone="crit" title={error} /> : null}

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
          <Card padding="none" as="section">
            <CardHeader title="Правила" count={rules.length > 0 ? rules.length : undefined} />
            {rules.length === 0 ? (
              <EmptyState
                title="Правил пока нет"
                description={
                  canManage
                    ? 'Добавьте первое правило кнопкой «Новое правило» — до этого срабатывания не записываются.'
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
                      <RuleRowControls
                        name={rule.name}
                        enabled={rule.enabled}
                        canManage={canManage}
                        busy={busyId === rule.id}
                        onToggle={(next) => void setRuleEnabled(rule, next)}
                        onDelete={() => setPendingDelete(rule)}
                      />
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
              // На телефоне — карточки (Recheck П5): таблица в пять колонок не помещалась.
              <ResponsiveList
                label="История срабатываний правил"
                framed={false}
                items={events}
                getKey={(event) => event.id}
                renderCard={(event) => {
                  const severity = severityBadge(event.severity);
                  return (
                    <div className="space-y-1 px-3 py-2.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-ink">
                          {event.rule_name ?? '—'}
                        </span>
                        <Badge tone={severity.tone} size="sm">
                          {severity.label}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-x-3 font-mono text-[11px] text-ink-3">
                        <span>
                          <DateTime value={event.triggered_at} />
                        </span>
                        {event.rule_type ? <span>{typeLabel(event.rule_type)}</span> : null}
                        <span>доставлено: {event.delivered ? 'да' : 'нет'}</span>
                      </div>
                      <p className="text-xs text-ink-2">{describeAlertPayload(event.payload)}</p>
                      <details className="text-2xs text-ink-4">
                        <summary className="cursor-pointer select-none pointer-coarse:min-h-10 pointer-coarse:py-3">
                          JSON
                        </summary>
                        <code className="break-all font-mono text-ink-3">
                          {JSON.stringify(event.payload)}
                        </code>
                      </details>
                    </div>
                  );
                }}
                table={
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
                              <DateTime value={event.triggered_at} />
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
                              <span className="text-xs text-ink-2">
                                {describeAlertPayload(event.payload)}
                              </span>
                              {/* Исходные данные — по запросу, а не вместо описания (§2.G). */}
                              <details className="mt-0.5 text-2xs text-ink-4">
                                <summary className="cursor-pointer select-none pointer-coarse:min-h-10 pointer-coarse:py-3">
                                  JSON
                                </summary>
                                <code className="break-all font-mono text-ink-3">
                                  {JSON.stringify(event.payload)}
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
        // §2.G: правила первыми, создание — в диалоге «Новое правило».
        <EntitySheet
          open={createOpen}
          onOpenChange={(open) => {
            if (!open && !creating) setCreateOpen(false);
          }}
          title="Новое правило"
          description="Оповещения"
          submitLabel="Добавить правило"
          cancelLabel="Отмена"
          onSubmit={() => void createRule()}
          submitting={creating}
        >
          {createOpen ? (
            <div className="space-y-4">
              {error ? <InlineBanner tone="crit" title={error} /> : null}
              <div className="grid grid-cols-1 gap-4">
                <FieldRow label="Имя">
                  <TextInput
                    value={form.name}
                    onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
                    placeholder="Падение боевого сервера"
                  />
                </FieldRow>
                <FieldRow label="Тип" hint={selectedType?.hint}>
                  <Select
                    value={form.type}
                    onChange={(event) => setForm((prev) => ({ ...prev, type: event.target.value }))}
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
                <div className="grid grid-cols-1 gap-4">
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
                <div className="grid grid-cols-1 gap-4">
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
