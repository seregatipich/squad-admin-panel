'use client';

import type { RoleOption } from '@squad/shared-types';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  DateTime,
  EmptyState,
  FieldRow,
  InlineBanner,
  Pagination,
  SegmentedControl,
  Select,
  TextInput,
} from '@/components/ui';
import { apiFetch, apiResult } from '@/lib/api';
import { formatDateTimeRu } from '@/lib/format';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { useLatestRequest } from '@/lib/use-latest-request';

interface ApplicationSettings {
  enabled: boolean;
  default_days: number | null;
}

interface ApplicationItem {
  id: string;
  steam_id64: string;
  player_id: string | null;
  player_name: string | null;
  contact: string | null;
  body: string;
  requested_role_id: string | null;
  requested_role_name: string | null;
  status: string;
  reviewer_name: string | null;
  review_note: string | null;
  granted_role_name: string | null;
  granted_until: string | null;
  source: string;
  /** True when submitted from a Steam login for this SteamID64 (ownership proven). */
  verified: boolean;
  created_at: string;
  decided_at: string | null;
}

type StatusFilter = 'pending' | 'approved' | 'rejected';

const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'pending', label: 'На рассмотрении' },
  { value: 'approved', label: 'Одобренные' },
  { value: 'rejected', label: 'Отклонённые' },
];

/** Approval term presets → an `expires_at` resolver. `default` omits the field
 * so the API applies the portal's `default_days`; `permanent` sends an explicit
 * null (never expires). */
const TERM_PRESETS: { value: string; label: string; days: number | null | 'default' }[] = [
  { value: 'default', label: 'По умолчанию', days: 'default' },
  { value: '30', label: '30 дней', days: 30 },
  { value: '90', label: '90 дней', days: 90 },
  { value: '180', label: '180 дней', days: 180 },
  { value: '365', label: '365 дней', days: 365 },
  { value: 'permanent', label: 'Бессрочно', days: null },
];

const DAY_MS = 24 * 60 * 60 * 1000;
/** Mirrors PAGE_SIZE_DEFAULT in apps/api/src/routes/whitelist-applications.ts. */
const PAGE_SIZE = 20;

/** Russian text for the approval refusals of the whitelist role guard. */
const DECISION_ERROR_TEXT: Record<string, string> = {
  owner_assignment_forbidden: 'роль владельца панели нельзя выдать через заявку',
  owner_role_protected: 'заявитель — владелец панели, его роль не меняется через заявку',
  role_assignment_forbidden:
    'выдать другую роль или заменить текущую роль заявителя может только пользователь с правом управления ролями',
  application_not_pending: 'заявка уже обработана',
  application_not_found: 'заявка не найдена',
  self_approval_forbidden: 'нельзя одобрить собственную заявку',
  whitelist_role_not_configured: 'в заявке нет роли, а роль whitelist не настроена',
  role_not_found: 'выбранной роли больше нет',
  player_not_found: 'заявитель не найден среди игроков',
  role_expiry_must_be_future: 'срок действия роли должен быть в будущем',
};

/**
 * Parses the «Срок по умолчанию» field: empty means no expiry (`null`), a plain
 * positive integer is the day count, anything else (`1.9`, `1e2`, `0`) is
 * invalid (`undefined`) rather than silently truncated.
 */
function parseDefaultDays(raw: string): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const days = Number.parseInt(trimmed, 10);
  return days >= 1 ? days : undefined;
}

/**
 * «Заявки на whitelist» — секция на `/settings/whitelist`: мастер-свитч публичного портала, срок по умолчанию и очередь заявок
 * с одобрением (роль + срок → time-bounded grant, авто-снятие через `worker-role-expirer`) или отклонением.
 * Управление — `whitelist:edit`, просмотр — `whitelist:view`; роль, отличная от whitelist, требует `user:manage_roles`.
 */
export function ApplicationsSection({
  canEdit,
  canManageRoles,
  settingsSlot,
  onPendingCount,
}: {
  canEdit: boolean;
  canManageRoles: boolean;
  /**
   * Куда вынести настройки портала (приём заявок, срок по умолчанию): §2.G относит их к вкладке
   * «Настройки» (ревью П5 W12). `undefined` — рядом со списком, как раньше; `null` — слот ещё не
   * смонтирован. Состояние формы остаётся здесь, запросы те же.
   */
  settingsSlot?: HTMLElement | null;
  /** Число заявок на рассмотрении — для счётчика на вкладке; из того же ответа списка. */
  onPendingCount?: (count: number) => void;
}) {
  const [settings, setSettings] = useState<ApplicationSettings | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [defaultDays, setDefaultDays] = useState('');
  const [items, setItems] = useState<ApplicationItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [roleOptions, setRoleOptions] = useState<RoleOption[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('pending');
  const [savingSettings, setSavingSettings] = useState(false);
  // Decisions on different rows can overlap; each row stays busy until its own request settles.
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Per-row approve inputs.
  const [rolePick, setRolePick] = useState<Record<string, string>>({});
  const [termPick, setTermPick] = useState<Record<string, string>>({});
  const [notePick, setNotePick] = useState<Record<string, string>>({});

  // Bumped by every list request: a slow answer for a previous tab or page is dropped.
  const listGeneration = useRef(0);
  // Set once the portal form took the server values: a later reload must not
  // overwrite what the operator has typed since.
  const settingsFormInitialised = useRef(false);

  const loadList = useCallback(async (status: StatusFilter, requestedPage: number) => {
    listGeneration.current += 1;
    const generation = listGeneration.current;
    try {
      const params = new URLSearchParams({
        status,
        page: String(requestedPage),
        page_size: String(PAGE_SIZE),
      });
      const body = await apiFetch<{ items: ApplicationItem[]; total: number }>(
        `/api/v1/whitelist/applications?${params.toString()}`,
      );
      if (generation === listGeneration.current) {
        setItems(body.items);
        setTotal(body.total);
      }
    } catch (e) {
      if (generation === listGeneration.current) {
        setError(`Не удалось загрузить заявки: ${describeLoadError(e)}`);
      }
    }
  }, []);

  const startSettingsRequest = useLatestRequest();
  const loadSettings = useCallback(async () => {
    const request = startSettingsRequest();
    try {
      const [loaded, rolesRes] = await Promise.all([
        apiFetch<ApplicationSettings>('/api/v1/whitelist/applications/settings', request),
        apiResult<RoleOption[]>('/api/v1/roles', request),
      ]);
      if (request.signal.aborted) return;
      setSettings(loaded);
      if (!settingsFormInitialised.current) {
        settingsFormInitialised.current = true;
        setEnabled(loaded.enabled);
        setDefaultDays(loaded.default_days == null ? '' : String(loaded.default_days));
      }
      if (rolesRes.ok) setRoleOptions(rolesRes.data);
    } catch (e) {
      if (request.signal.aborted) return;
      setError(`Не удалось загрузить заявки: ${describeLoadError(e)}`);
    }
  }, [startSettingsRequest]);

  // Настройки портала и роли не зависят от вкладки статуса: их повторная загрузка
  // затирала бы несохранённые правки формы.
  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    void loadList(statusFilter, page);
  }, [loadList, statusFilter, page]);

  // Retries only what is missing: the settings request is repeated when it never
  // succeeded, so a retry never touches a form the operator already filled in.
  function retry() {
    setError(null);
    if (settings == null) void loadSettings();
    void loadList(statusFilter, page);
  }

  async function saveSettings() {
    if (!canEdit) return;
    const parsedDays = parseDefaultDays(defaultDays);
    if (parsedDays === undefined) {
      setError('Срок по умолчанию должен быть положительным числом дней или пустым.');
      return;
    }
    setSavingSettings(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiResult<ApplicationSettings>('/api/v1/whitelist/applications/settings', {
        method: 'PUT',
        json: { enabled, default_days: parsedDays },
      });
      if (!res.ok) {
        setError(`Ошибка сохранения: ${describeHttpStatus(res.error.status)}`);
        return;
      }
      setSettings(res.data);
      setNotice('Настройки портала сохранены.');
    } catch {
      setError(`Ошибка сети: ${describeLoadError(null)}`);
    } finally {
      setSavingSettings(false);
    }
  }

  function resolveExpiresAt(id: string): string | null | undefined {
    const preset = TERM_PRESETS.find((p) => p.value === (termPick[id] ?? 'default'));
    if (!preset || preset.days === 'default') return undefined;
    if (preset.days === null) return null;
    return new Date(Date.now() + preset.days * DAY_MS).toISOString();
  }

  async function decide(id: string, status: 'approved' | 'rejected') {
    if (!canEdit) return;
    setBusyIds((current) => new Set(current).add(id));
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = { status };
      if (status === 'approved') {
        // The role select defaults to the requested role; mirror that displayed
        // choice into the payload. The blank option is «по заявке»: it sends
        // nothing, and the API grants the applicant's requested role, or the
        // configured whitelist role when none was requested.
        const requestedRoleId = items.find((a) => a.id === id)?.requested_role_id ?? '';
        const roleId = rolePick[id] ?? requestedRoleId;
        if (canManageRoles && roleId) payload.role_id = roleId;
        const expiresAt = resolveExpiresAt(id);
        if (expiresAt !== undefined) payload.expires_at = expiresAt;
      }
      const note = notePick[id]?.trim();
      if (note) payload.review_note = note;

      const res = await apiResult<unknown>(`/api/v1/whitelist/applications/${id}`, {
        method: 'PATCH',
        json: payload,
        discardBody: true,
      });
      if (!res.ok) {
        const e = res.error.jsonBody<{ error?: string }>();
        const reason =
          (e?.error && DECISION_ERROR_TEXT[e.error]) || describeHttpStatus(res.error.status);
        setError(`Не удалось обработать заявку: ${reason}`);
        if (e?.error === 'application_not_pending') await loadList(statusFilter, page);
        return;
      }
      setNotice(status === 'approved' ? 'Заявка одобрена.' : 'Заявка отклонена.');
      await loadList(statusFilter, page);
    } catch (e) {
      setError(`Ошибка сети: ${describeLoadError(e)}`);
    } finally {
      setBusyIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  const assignableRoles = roleOptions.filter((r) => !(r.is_system_role && r.name === 'Owner'));
  const settingsUnchanged =
    settings != null &&
    enabled === settings.enabled &&
    parseDefaultDays(defaultDays) === settings.default_days;

  const portalSettings = (
    <div
      className={`flex flex-wrap items-end gap-4${settingsSlot === undefined ? ' border-b border-line pb-4' : ''}`}
    >
      <Checkbox
        label="Приём заявок открыт"
        checked={enabled}
        disabled={!canEdit}
        onChange={(e) => setEnabled(e.target.checked)}
      />
      <FieldRow label="Срок по умолчанию (дней)" hint="Пусто — бессрочно." className="w-52">
        <TextInput
          type="number"
          min={1}
          value={defaultDays}
          disabled={!canEdit}
          onChange={(e) => setDefaultDays(e.target.value)}
          placeholder="бессрочно"
        />
      </FieldRow>
      {canEdit ? (
        <Button
          variant="primary"
          loading={savingSettings}
          disabled={settingsUnchanged}
          onClick={() => void saveSettings()}
        >
          Сохранить настройки портала
        </Button>
      ) : null}
    </div>
  );

  useEffect(() => {
    if (statusFilter === 'pending') onPendingCount?.(total);
  }, [statusFilter, total, onPendingCount]);

  return (
    <Card padding="none">
      <CardHeader
        title="Заявки на whitelist"
        count={total}
        description={
          <>
            Публичный портал <code>/public/whitelist</code>: любой игрок оставляет заявку, а вы
            одобряете её с ролью и сроком (по истечении срок снимается автоматически) или
            отклоняете.
          </>
        }
      />

      <CardBody className="space-y-4">
        {error ? <RequestErrorBanner message={error} onRetry={retry} /> : null}
        {notice ? (
          <InlineBanner
            tone="good"
            title={notice}
            onDismiss={() => setNotice(null)}
            dismissLabel="Скрыть сообщение"
          />
        ) : null}

        {settingsSlot === undefined ? portalSettings : null}

        <SegmentedControl
          ariaLabel="Статус заявок"
          items={STATUS_FILTERS}
          value={statusFilter}
          onChange={(next) => {
            // A status change starts a fresh listing, or a page number from a longer queue could point past the end of a shorter one.
            setStatusFilter(next as StatusFilter);
            setPage(1);
          }}
        />

        {items.length === 0 ? (
          <EmptyState
            variant={statusFilter === 'pending' ? 'initial' : 'filtered'}
            title="Заявок нет"
            description={
              statusFilter === 'pending'
                ? 'Ни одной заявки на рассмотрении.'
                : 'В выбранном состоянии заявок не нашлось.'
            }
          />
        ) : (
          <ul className="space-y-3">
            {items.map((app) => (
              <li key={app.id} className="space-y-2 rounded-card border border-line bg-raised p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[13px]">{app.steam_id64}</span>
                    {app.verified ? (
                      <Badge tone="good" size="sm">
                        SteamID подтверждён входом через Steam
                      </Badge>
                    ) : (
                      <Badge tone="warn" size="sm">
                        SteamID не подтверждён
                      </Badge>
                    )}
                  </span>
                  <span className="text-xs text-ink-3">
                    <DateTime value={app.created_at} />
                  </span>
                </div>
                <div className="text-xs text-ink-3">
                  {app.player_name ? `Игрок: ${app.player_name}` : 'Игрок не найден в базе'}
                  {app.requested_role_name ? ` · запрошена роль: ${app.requested_role_name}` : ''}
                  {app.contact ? ` · контакт: ${app.contact}` : ''}
                </div>
                <p className="whitespace-pre-wrap text-[13px]">{app.body}</p>

                {app.status !== 'pending' ? (
                  <div className="text-xs text-ink-3">
                    {app.status === 'approved'
                      ? `Одобрено${app.granted_role_name ? ` (${app.granted_role_name})` : ''}, ${app.granted_until ? `до ${formatDateTimeRu(app.granted_until)}` : 'бессрочно'}`
                      : 'Отклонено'}
                    {app.reviewer_name ? ` · ${app.reviewer_name}` : ''}
                    {app.review_note ? ` · «${app.review_note}»` : ''}
                  </div>
                ) : null}

                {canEdit && app.status === 'pending' ? (
                  <div className="flex flex-wrap items-end gap-2 border-t border-line pt-3">
                    {canManageRoles ? (
                      <FieldRow label="Роль" className="w-44">
                        <Select
                          size="sm"
                          value={rolePick[app.id] ?? app.requested_role_id ?? ''}
                          onChange={(e) => setRolePick((m) => ({ ...m, [app.id]: e.target.value }))}
                        >
                          <option value="">— по заявке (иначе роль whitelist) —</option>
                          {assignableRoles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name}
                            </option>
                          ))}
                        </Select>
                      </FieldRow>
                    ) : null}
                    <FieldRow label="Срок" className="w-36">
                      <Select
                        size="sm"
                        value={termPick[app.id] ?? 'default'}
                        onChange={(e) => setTermPick((m) => ({ ...m, [app.id]: e.target.value }))}
                      >
                        {TERM_PRESETS.map((p) => (
                          <option key={p.value} value={p.value}>
                            {p.label}
                          </option>
                        ))}
                      </Select>
                    </FieldRow>
                    <FieldRow label="Комментарий (необязательно)" className="min-w-40 flex-1">
                      <TextInput
                        size="sm"
                        type="text"
                        value={notePick[app.id] ?? ''}
                        onChange={(e) => setNotePick((m) => ({ ...m, [app.id]: e.target.value }))}
                      />
                    </FieldRow>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busyIds.has(app.id)}
                      onClick={() => void decide(app.id, 'approved')}
                    >
                      Одобрить
                    </Button>
                    <Button
                      size="sm"
                      disabled={busyIds.has(app.id)}
                      onClick={() => void decide(app.id, 'rejected')}
                    >
                      Отклонить
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {total > PAGE_SIZE ? (
          <div className="flex justify-end">
            <Pagination
              page={page}
              pageCount={Math.max(1, Math.ceil(total / PAGE_SIZE))}
              onChange={setPage}
              allowJump
              labels={{
                previous: 'Назад',
                next: 'Вперёд',
                page: (current, of) => `Стр. ${current} из ${of}`,
              }}
            />
          </div>
        ) : null}
      </CardBody>
      {settingsSlot
        ? createPortal(
            <Card padding="none">
              <CardHeader
                title="Портал заявок"
                description="Публичная страница /public/whitelist: открыт ли приём и срок, который подставляется при одобрении."
              />
              <CardBody>{portalSettings}</CardBody>
            </Card>,
            settingsSlot,
          )
        : null}
    </Card>
  );
}
