'use client';

import {
  type EconomyMeResponse,
  economyMeResponse,
  economySettingsResponse,
  type RoleOptionResponse,
  roleOptionListResponse,
  vipTierListResponse,
} from '@squad/shared-types';
import { useCallback, useEffect, useState } from 'react';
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
  GroupedList,
  GroupedRow,
  IconButton,
  InlineBanner,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableHead,
  TableRow,
  Td,
  Textarea,
  TextInput,
  Th,
  TrashIcon,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { formatDateOrDash } from '@/lib/format';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import {
  COEFFICIENT_FIELDS,
  type EconomyFormState,
  type EconomySettings,
  emptyTierForm,
  formatTierDuration,
  formatTierPrice,
  SEED_THRESHOLD_MAX,
  SEED_THRESHOLD_MIN,
  settingsToForm,
  tierToForm,
  VIP_TIER_DEFAULT_DAYS_MAX,
  VIP_TIER_DEFAULT_DAYS_MIN,
  VIP_TIER_NAME_MAX,
  VIP_TIER_PRICE_BONUSES_MAX,
  VIP_TIER_PRICE_BONUSES_MIN,
  VIP_TIER_SORT_ORDER_MAX,
  VIP_TIER_SORT_ORDER_MIN,
  type VipTier,
  type VipTierFormState,
  validateEconomyForm,
  validateVipTierForm,
} from './helpers';

type RoleOption = RoleOptionResponse;

type FieldErrors = Partial<Record<keyof EconomyFormState, string>>;

type TierFieldErrors = Partial<Record<keyof VipTierFormState, string>>;

const TIER_ERROR_MESSAGES: Record<string, string> = {
  vip_tier_name_taken: 'Тир с таким названием уже существует.',
  role_grants_panel_access: 'Тир нельзя привязать к системной роли или роли с доступом к панели.',
  vip_tier_has_active_assignments: 'Нельзя удалить тир: у него есть активные назначения.',
  vip_tier_has_subscriptions:
    'Нельзя удалить тир: на него оформлялись подписки. Отключите тир вместо удаления.',
  vip_tier_not_found: 'Тир не найден — возможно, его уже удалили.',
  forbidden: 'Недостаточно прав для этого действия.',
  role_referenced_by_vip_tier: 'Роль привязана к VIP-тиру — сначала удалите тир.',
  role_in_use: 'Роль используется и не может быть удалена.',
  price_requires_days: 'Цена требует срок по умолчанию: укажите срок или очистите цену.',
  role_not_found: 'Выбранная роль не найдена.',
  persist_failed: 'Не удалось сохранить изменения, повторите попытку.',
  unauthenticated: 'Сессия истекла, войдите заново.',
  seed_reward_role_not_found: 'Роль награды за сиды не найдена.',
  seed_reward_role_requires_no_panel_access:
    'Роль награды за сиды не должна давать доступ к панели.',
  seed_reward_threshold_required: 'Для награды за сиды укажите порог.',
};

/** Russian text for an API error code; an unknown code falls back to the HTTP status. */
function tierErrorText(code: unknown, status: number): string {
  return (typeof code === 'string' && TIER_ERROR_MESSAGES[code]) || describeHttpStatus(status);
}

export default function EconomySettingsPage() {
  const [settings, setSettings] = useState<EconomySettings | null>(null);
  const [me, setMe] = useState<EconomyMeResponse | null>(null);
  const [form, setForm] = useState<EconomyFormState | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tiers, setTiers] = useState<VipTier[]>([]);
  const [roleOptions, setRoleOptions] = useState<RoleOption[]>([]);
  const [tierForm, setTierForm] = useState<VipTierFormState | null>(null);
  const [editingTierId, setEditingTierId] = useState<string | null>(null);
  const [tierErrors, setTierErrors] = useState<TierFieldErrors>({});
  const [tierErr, setTierErr] = useState<string | null>(null);
  const [tierSaving, setTierSaving] = useState(false);
  const [pendingTierDelete, setPendingTierDelete] = useState<VipTier | null>(null);
  const [tierDeleting, setTierDeleting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [settingsRes, meRes] = await Promise.all([
        apiResult<unknown>('/api/v1/settings/economy'),
        apiResult<unknown>('/api/v1/me'),
      ]);
      if (settingsRes.ok) {
        const parsed = economySettingsResponse.safeParse(settingsRes.data);
        if (parsed.success) {
          setSettings(parsed.data);
          setForm(settingsToForm(parsed.data));
          setGlobalErr(null);
        } else {
          setGlobalErr('Сервер вернул настройки экономики в неожиданном формате.');
        }
      } else {
        setGlobalErr(`Не удалось загрузить настройки: ${settingsRes.error.status}`);
      }
      if (meRes.ok) {
        const parsed = economyMeResponse.safeParse(meRes.data);
        if (parsed.success) setMe(parsed.data);
        else setGlobalErr('Сервер вернул данные пользователя в неожиданном формате.');
      } else {
        setGlobalErr(`Не удалось загрузить данные пользователя: ${meRes.error.status}`);
      }
    } catch (err) {
      setGlobalErr(`Ошибка сети: ${describeLoadError(err)}`);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Reloads only the VIP tier list, without touching the economy form. */
  const refreshTiers = useCallback(async () => {
    try {
      const [tiersRes, rolesRes] = await Promise.all([
        apiResult<unknown>('/api/v1/vip-tiers'),
        apiResult<unknown>('/api/v1/roles'),
      ]);
      // Both endpoints 403 without can_edit_roles — the section is hidden then,
      // so a failed load is not an error worth surfacing.
      if (tiersRes.ok) {
        const parsed = vipTierListResponse.safeParse(tiersRes.data);
        if (parsed.success) setTiers(parsed.data.rows);
        else setGlobalErr('Сервер вернул список VIP-тиров в неожиданном формате.');
      }
      if (rolesRes.ok) {
        const parsed = roleOptionListResponse.safeParse(rolesRes.data);
        if (parsed.success) setRoleOptions(parsed.data);
        else setGlobalErr('Сервер вернул список ролей в неожиданном формате.');
      }
    } catch (err) {
      setGlobalErr(`Ошибка сети: ${describeLoadError(err)}`);
    }
  }, []);

  useEffect(() => {
    void refreshTiers();
  }, [refreshTiers]);

  const canManage = me?.can_manage_economy ?? false;
  const canEditTiers = me?.permissions?.includes('role:edit') ?? false;

  function updateField(key: keyof EconomyFormState, value: string | boolean) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setNotice(null);
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  async function save() {
    if (!form || !canManage) return;
    const validation = validateEconomyForm(form);
    if (!validation.ok) {
      setErrors(validation.errors);
      setGlobalErr('Исправьте выделенные поля.');
      return;
    }
    setErrors({});
    setGlobalErr(null);
    setSaving(true);
    try {
      const res = await apiResult<unknown>('/api/v1/settings/economy', {
        method: 'PUT',
        json: validation.value,
      });
      if (!res.ok) {
        setGlobalErr(
          `Ошибка сохранения: ${tierErrorText(res.error.jsonBody<{ error?: unknown }>()?.error, res.error.status)}`,
        );
        return;
      }
      const fresh = economySettingsResponse.safeParse(res.data);
      if (!fresh.success) {
        setGlobalErr('Сервер вернул настройки экономики в неожиданном формате.');
        return;
      }
      setSettings(fresh.data);
      setForm(settingsToForm(fresh.data));
      setNotice('Настройки экономики сохранены.');
    } catch (err) {
      setGlobalErr(`Ошибка сети: ${describeLoadError(err)}`);
    } finally {
      setSaving(false);
    }
  }

  function updateTierField(key: keyof VipTierFormState, value: string | boolean) {
    setTierForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setTierErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function startTierCreate() {
    setTierForm(emptyTierForm());
    setEditingTierId(null);
    setTierErrors({});
    setTierErr(null);
  }

  function startTierEdit(tier: VipTier) {
    setTierForm(tierToForm(tier));
    setEditingTierId(tier.id);
    setTierErrors({});
    setTierErr(null);
  }

  function cancelTierForm() {
    setTierForm(null);
    setEditingTierId(null);
    setTierErrors({});
  }

  async function saveTier() {
    if (!tierForm || !canEditTiers) return;
    const validation = validateVipTierForm(tierForm);
    if (!validation.ok) {
      setTierErrors(validation.errors);
      setTierErr('Исправьте выделенные поля.');
      return;
    }
    setTierErrors({});
    setTierErr(null);
    setTierSaving(true);
    try {
      const res = await apiResult<unknown>(
        editingTierId ? `/api/v1/vip-tiers/${editingTierId}` : '/api/v1/vip-tiers',
        { method: editingTierId ? 'PUT' : 'POST', json: validation.value, discardBody: true },
      );
      if (!res.ok) {
        const err = res.error.jsonBody<Record<string, unknown>>() ?? {};
        setTierErr(`Ошибка сохранения тира: ${tierErrorText(err.error, res.error.status)}`);
        return;
      }
      cancelTierForm();
      await refreshTiers();
    } catch (err) {
      setTierErr(`Ошибка сети: ${describeLoadError(err)}`);
    } finally {
      setTierSaving(false);
    }
  }

  async function removeTier(tier: VipTier) {
    if (!canEditTiers) return;
    setTierErr(null);
    setTierDeleting(true);
    try {
      const res = await apiResult<unknown>(`/api/v1/vip-tiers/${tier.id}`, {
        method: 'DELETE',
        discardBody: true,
      });
      if (!res.ok) {
        const err = res.error.jsonBody<Record<string, unknown>>() ?? {};
        setTierErr(`Ошибка удаления тира: ${tierErrorText(err.error, res.error.status)}`);
        return;
      }
      await refreshTiers();
    } catch (err) {
      setTierErr(`Ошибка сети: ${describeLoadError(err)}`);
    } finally {
      setTierDeleting(false);
      setPendingTierDelete(null);
    }
  }

  const loading = !settings || !form || !me;
  const roleNameById = new Map(roleOptions.map((r) => [r.id, r.name]));

  return (
    <>
      <PageHeader
        title="Экономика организации"
        subtitle="Коэффициенты начисления бонусов и порог сида. Изменения применяются к новым начислениям и к пересчёту за вчера и сегодня; более ранние дни не пересчитываются. Если пересчёт уменьшает уже потраченные бонусы, баланс не уходит в минус: недостающая часть прощается автокомпенсацией."
      />

      <InlineBanner
        tone="warn"
        title="Монетизационная механика"
        description={
          <>
            Экономика бонусов — это механика монетизации. По умолчанию она{' '}
            <span className="font-semibold">выключена</span>. Пока переключатель ниже выключен,
            воркер начислений не работает и связанные блоки интерфейса скрыты.
          </>
        }
      />

      {globalErr ? (
        <InlineBanner
          tone="crit"
          title={globalErr}
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}
      {notice ? <InlineBanner tone="good" title={notice} /> : null}
      {!loading && !canManage ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="Просмотр доступен, но для изменения настроек нужно право «Управление экономикой»."
        />
      ) : null}

      {loading || !form || !settings ? (
        <Card>
          <Skeleton variant="row" count={4} label="Загрузка настроек экономики" />
        </Card>
      ) : (
        <>
          <GroupedList>
            <GroupedRow
              label="Экономика включена"
              description="Разрешить воркеру начислять бонусы игрокам за онлайн, буст и сид."
              control={
                <>
                  <Badge tone={form.economyEnabled ? 'good' : 'neutral'}>
                    {form.economyEnabled ? 'Начисления активны' : 'Начисления выключены'}
                  </Badge>
                  <Switch
                    label="Экономика включена"
                    checked={form.economyEnabled}
                    disabled={!canManage}
                    onChange={(next) => updateField('economyEnabled', next)}
                  />
                </>
              }
            />
          </GroupedList>

          <Card padding="none" as="section">
            <CardHeader title="Коэффициенты начисления" />
            <CardBody className="space-y-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {COEFFICIENT_FIELDS.map((field) => (
                  <FieldRow
                    key={field.key}
                    label={field.label}
                    hint={field.hint}
                    error={errors[field.key]}
                  >
                    <TextInput
                      type="number"
                      inputMode="decimal"
                      step="0.1"
                      min={0}
                      value={form[field.key]}
                      disabled={!canManage}
                      invalid={Boolean(errors[field.key])}
                      onChange={(e) => updateField(field.key, e.target.value)}
                    />
                  </FieldRow>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <FieldRow
                  label="Порог сида (игроков), seed_threshold"
                  hint="Если на сервере меньше этого числа игроков, время засчитывается как сид."
                  error={errors.seedThreshold}
                >
                  <TextInput
                    type="number"
                    inputMode="numeric"
                    step="1"
                    min={SEED_THRESHOLD_MIN}
                    max={SEED_THRESHOLD_MAX}
                    value={form.seedThreshold}
                    disabled={!canManage}
                    invalid={Boolean(errors.seedThreshold)}
                    onChange={(e) => updateField('seedThreshold', e.target.value)}
                  />
                </FieldRow>
              </div>
            </CardBody>
          </Card>

          <section aria-label="Напоминания об истечении VIP">
            <Card padding="none">
              <CardHeader title="Напоминания об истечении VIP" />
              <CardBody className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <FieldRow
                  label="Окна напоминаний (дней, через запятую)"
                  hint="За сколько дней до истечения VIP напоминать. Каждое окно срабатывает один раз; продление роли выдаёт напоминания заново."
                  error={errors.vipExpiryWindows}
                >
                  <TextInput
                    value={form.vipExpiryWindows}
                    disabled={!canManage}
                    invalid={Boolean(errors.vipExpiryWindows)}
                    onChange={(e) => updateField('vipExpiryWindows', e.target.value)}
                  />
                </FieldRow>
                <div className="space-y-1">
                  <Checkbox
                    label="Предупреждать игрока в игре"
                    checked={form.vipExpiryWarnInGame}
                    disabled={!canManage}
                    onChange={(e) => updateField('vipExpiryWarnInGame', e.target.checked)}
                  />
                  <p className="text-xs text-ink-3">
                    Разовый AdminWarn «VIP истекает через N дн.» при следующем заходе на сервер.
                  </p>
                </div>
              </CardBody>
            </Card>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-ink-3">
              Последнее изменение: {formatDateOrDash(settings.updated_at, 'ещё не сохранялись')}
            </span>
            {canManage ? (
              <Button variant="primary" onClick={save} loading={saving}>
                Сохранить
              </Button>
            ) : null}
          </div>

          {canEditTiers ? (
            <section aria-label="VIP-тиры" className="space-y-4">
              <Card padding="none">
                <CardHeader
                  title="VIP-тиры"
                  count={tiers.length > 0 ? tiers.length : undefined}
                  description="Каталог VIP-привилегий. Тир связывает роль с описанием и сроком по умолчанию; деактивация скрывает тир из магазина, не снимая уже выданные роли."
                  actions={
                    tierForm === null ? (
                      <Button variant="primary" size="sm" onClick={startTierCreate}>
                        Добавить тир
                      </Button>
                    ) : null
                  }
                />

                {tierErr ? (
                  <CardBody padding="sm">
                    <InlineBanner tone="crit" title={tierErr} />
                  </CardBody>
                ) : null}

                {tiers.length === 0 ? (
                  <EmptyState
                    title="Тиров пока нет"
                    description="Добавьте первый тир и укажите цену в бонусах — иначе он не появится в магазине."
                  />
                ) : (
                  <Table ariaLabel="VIP-тиры">
                    <TableHead>
                      <tr>
                        <Th>Название</Th>
                        <Th>Роль</Th>
                        <Th>Срок</Th>
                        <Th>Цена</Th>
                        <Th align="right">Порядок</Th>
                        <Th>Состояние</Th>
                        <Th align="right">Действия</Th>
                      </tr>
                    </TableHead>
                    <TableBody>
                      {tiers.map((tier) => (
                        <TableRow key={tier.id}>
                          <Td>
                            <span className="font-medium">{tier.name}</span>
                            {tier.description ? (
                              <span className="mt-0.5 block text-xs text-ink-3">
                                {tier.description}
                              </span>
                            ) : null}
                          </Td>
                          <Td className="text-ink-2">
                            {roleNameById.get(tier.role_id) ?? tier.role_id}
                          </Td>
                          <Td className="text-ink-2">{formatTierDuration(tier.default_days)}</Td>
                          <Td className="text-ink-2">{formatTierPrice(tier.price_bonuses)}</Td>
                          <Td numeric className="text-ink-3">
                            {tier.sort_order}
                          </Td>
                          <Td>
                            <Badge tone={tier.is_active ? 'good' : 'neutral'} size="sm">
                              {tier.is_active ? 'Активен' : 'Скрыт'}
                            </Badge>
                          </Td>
                          <Td align="right">
                            <div className="flex items-center justify-end gap-2">
                              <Button size="sm" onClick={() => startTierEdit(tier)}>
                                Редактировать
                              </Button>
                              <IconButton
                                icon={<TrashIcon />}
                                label={`Удалить тир «${tier.name}»`}
                                size="sm"
                                tone="destructive"
                                onClick={() => setPendingTierDelete(tier)}
                              />
                            </div>
                          </Td>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </Card>

              {tierForm ? (
                <Card padding="none">
                  <CardHeader
                    title={editingTierId ? 'Редактирование тира' : 'Новый тир'}
                    headingLevel={3}
                  />
                  <CardBody className="space-y-4">
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      <FieldRow label="Название" error={tierErrors.name}>
                        <TextInput
                          maxLength={VIP_TIER_NAME_MAX}
                          value={tierForm.name}
                          invalid={Boolean(tierErrors.name)}
                          onChange={(e) => updateTierField('name', e.target.value)}
                        />
                      </FieldRow>
                      <FieldRow label="Роль" error={tierErrors.roleId}>
                        <Select
                          value={tierForm.roleId}
                          invalid={Boolean(tierErrors.roleId)}
                          onChange={(e) => updateTierField('roleId', e.target.value)}
                        >
                          <option value="">— выберите роль —</option>
                          {roleOptions.map((r) => {
                            const sellable = !r.panel_access && !r.is_system_role;
                            return (
                              <option key={r.id} value={r.id} disabled={!sellable}>
                                {sellable
                                  ? r.name
                                  : `${r.name} (нельзя продать — роль даёт доступ к панели)`}
                              </option>
                            );
                          })}
                        </Select>
                      </FieldRow>
                      <FieldRow
                        label="Описание"
                        error={tierErrors.description}
                        className="md:col-span-2"
                      >
                        <Textarea
                          rows={2}
                          value={tierForm.description}
                          invalid={Boolean(tierErrors.description)}
                          onChange={(e) => updateTierField('description', e.target.value)}
                        />
                      </FieldRow>
                      <FieldRow
                        label="Срок по умолчанию (дней)"
                        hint="Пустое поле — бессрочный тир."
                        error={tierErrors.defaultDays}
                      >
                        <TextInput
                          type="number"
                          inputMode="numeric"
                          step="1"
                          min={VIP_TIER_DEFAULT_DAYS_MIN}
                          max={VIP_TIER_DEFAULT_DAYS_MAX}
                          value={tierForm.defaultDays}
                          invalid={Boolean(tierErrors.defaultDays)}
                          onChange={(e) => updateTierField('defaultDays', e.target.value)}
                        />
                      </FieldRow>
                      <FieldRow
                        label="Цена (бонусы)"
                        hint="Пустое поле — тир не продаётся в магазине бонусов."
                        error={tierErrors.priceBonuses}
                      >
                        <TextInput
                          type="number"
                          inputMode="numeric"
                          step="1"
                          min={VIP_TIER_PRICE_BONUSES_MIN}
                          max={VIP_TIER_PRICE_BONUSES_MAX}
                          value={tierForm.priceBonuses}
                          invalid={Boolean(tierErrors.priceBonuses)}
                          onChange={(e) => updateTierField('priceBonuses', e.target.value)}
                        />
                      </FieldRow>
                      <FieldRow label="Порядок сортировки" error={tierErrors.sortOrder}>
                        <TextInput
                          type="number"
                          inputMode="numeric"
                          step="1"
                          min={VIP_TIER_SORT_ORDER_MIN}
                          max={VIP_TIER_SORT_ORDER_MAX}
                          value={tierForm.sortOrder}
                          invalid={Boolean(tierErrors.sortOrder)}
                          onChange={(e) => updateTierField('sortOrder', e.target.value)}
                        />
                      </FieldRow>
                    </div>
                    <div className="space-y-1">
                      <Checkbox
                        label="Тир активен"
                        checked={tierForm.isActive}
                        onChange={(e) => updateTierField('isActive', e.target.checked)}
                      />
                      <p className="text-xs text-ink-3">Активный тир виден в магазине.</p>
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <Button variant="secondary" onClick={cancelTierForm}>
                        Отмена
                      </Button>
                      <Button variant="primary" onClick={saveTier} loading={tierSaving}>
                        Сохранить тир
                      </Button>
                    </div>
                  </CardBody>
                </Card>
              ) : null}
            </section>
          ) : null}
        </>
      )}

      <AlertDialog
        open={pendingTierDelete !== null}
        onClose={() => setPendingTierDelete(null)}
        title="Удалить VIP-тир"
        body={
          pendingTierDelete
            ? `Тир «${pendingTierDelete.name}» будет удалён из каталога без возможности восстановления. Уже выданные роли останутся у игроков.`
            : ''
        }
        confirmLabel="Удалить тир"
        cancelLabel="Отмена"
        tone="destructive"
        busy={tierDeleting}
        onConfirm={() => {
          if (pendingTierDelete) void removeTier(pendingTierDelete);
        }}
      />
    </>
  );
}
