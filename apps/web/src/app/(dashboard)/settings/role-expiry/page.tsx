'use client';

import { type RoleExpirySettingsResponse, roleExpirySettingsResponse } from '@squad/shared-types';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { RequestErrorBanner } from '@/components/RequestErrorBanner';
import {
  Button,
  Card,
  CardBody,
  CardFooter,
  Checkbox,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  TextInput,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { formatDateOrDash } from '@/lib/format';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { useMe } from '@/lib/me-context';
import { formatWindows, parseWindows, WINDOWS_ERROR } from './helpers';

const SETTINGS_URL = '/api/v1/settings/role-expiry';
const MANAGE_PERMISSION = 'user:manage_roles';

/**
 * `/settings/role-expiry` — when holders of a timed role are reminded that it runs out (#252):
 * the reminder windows in days and the one-shot in-game warning. Reads and saves
 * `GET/PUT /api/v1/settings/role-expiry`; editing needs `user:manage_roles`, everyone else sees
 * the values read-only.
 */
export default function RoleExpirySettingsPage() {
  const { me } = useMe();
  const [settings, setSettings] = useState<RoleExpirySettingsResponse | null>(null);
  const [windowsInput, setWindowsInput] = useState('');
  const [warnInGame, setWarnInGame] = useState(true);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const windowsId = useId();
  // Set once the form took the server values: a retry after a failed request
  // must not overwrite what the operator has typed since.
  const formInitialised = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const res = await apiResult<unknown>(SETTINGS_URL);
      if (!res.ok) {
        setGlobalErr(`Не удалось загрузить настройки: ${describeHttpStatus(res.error.status)}`);
        return;
      }
      const parsed = roleExpirySettingsResponse.safeParse(res.data);
      if (!parsed.success) {
        setGlobalErr('Не удалось загрузить настройки: неожиданный ответ сервера.');
        return;
      }
      setSettings(parsed.data);
      if (!formInitialised.current) {
        formInitialised.current = true;
        setWindowsInput(formatWindows(parsed.data.windows_days));
        setWarnInGame(parsed.data.warn_in_game);
      }
      setGlobalErr(null);
    } catch {
      setGlobalErr('Не удалось загрузить настройки: ошибка сети.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canManage = me?.permissions.includes(MANAGE_PERMISSION) ?? false;

  async function save() {
    if (!settings || !canManage) return;
    const windows = parseWindows(windowsInput);
    if (!windows) {
      setFieldError(WINDOWS_ERROR);
      setGlobalErr('Исправьте выделенное поле.');
      return;
    }
    setFieldError(null);
    setGlobalErr(null);
    setSaving(true);
    try {
      const res = await apiResult<unknown>(SETTINGS_URL, {
        method: 'PUT',
        json: { windows_days: windows, warn_in_game: warnInGame },
      });
      if (!res.ok) {
        setGlobalErr(`Ошибка сохранения: ${describeHttpStatus(res.error.status)}`);
        return;
      }
      const fresh = roleExpirySettingsResponse.safeParse(res.data);
      if (!fresh.success) {
        setGlobalErr('Настройки сохранены, но сервер вернул неожиданный ответ. Обновите страницу.');
        return;
      }
      setSettings(fresh.data);
      setWindowsInput(formatWindows(fresh.data.windows_days));
      setWarnInGame(fresh.data.warn_in_game);
      setNotice('Настройки напоминаний сохранены.');
    } catch (err) {
      setGlobalErr(`Ошибка сети: ${describeLoadError(err)}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Сроки ролей"
        subtitle="Напоминания администраторам и игрокам о том, что срок выданной роли (например, VIP) подходит к концу."
      />

      {globalErr ? <RequestErrorBanner message={globalErr} onRetry={() => void refresh()} /> : null}
      {notice ? (
        <InlineBanner
          tone="good"
          title={notice}
          onDismiss={() => setNotice(null)}
          dismissLabel="Скрыть сообщение"
        />
      ) : null}
      {settings && me && !canManage ? (
        <InlineBanner
          tone="info"
          title="Только просмотр"
          description="Для изменения настроек нужно право «Назначать роли»."
        />
      ) : null}

      {!settings || !me ? (
        <Card>
          <Skeleton variant="block" count={2} label="Загрузка настроек" />
        </Card>
      ) : (
        <Card padding="none">
          <CardBody className="space-y-4">
            <FieldRow
              label="Окна напоминаний (дней, через запятую)"
              htmlFor={windowsId}
              hint="За сколько дней до окончания роли напоминать. Каждое окно срабатывает один раз; продление роли выдаёт напоминания заново."
              error={fieldError}
            >
              <TextInput
                id={windowsId}
                value={windowsInput}
                disabled={!canManage}
                invalid={fieldError !== null}
                onChange={(e) => {
                  setWindowsInput(e.target.value);
                  setFieldError(null);
                  setNotice(null);
                }}
              />
            </FieldRow>
            <div className="space-y-1">
              <Checkbox
                label="Предупреждать игрока в игре"
                checked={warnInGame}
                disabled={!canManage}
                onChange={(e) => {
                  setWarnInGame(e.target.checked);
                  setNotice(null);
                }}
              />
              <p className="text-xs text-ink-3">
                Разовый AdminWarn «VIP истекает через N дн.» при следующем заходе на сервер.
              </p>
            </div>
            <p className="text-xs text-ink-3">
              Последнее изменение: {formatDateOrDash(settings.updated_at, 'ещё не сохранялись')}
            </p>
          </CardBody>
          {canManage ? (
            <CardFooter>
              <Button variant="primary" loading={saving} onClick={() => void save()}>
                Сохранить
              </Button>
            </CardFooter>
          ) : null}
        </Card>
      )}
    </PageContainer>
  );
}
