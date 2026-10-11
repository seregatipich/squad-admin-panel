'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardFooter,
  FieldRow,
  GroupedList,
  GroupedRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  Switch,
  TextInput,
} from '@/components/ui';
import { apiResult } from '@/lib/api';
import { formatDateOrDash } from '@/lib/format';
import { describeHttpStatus, describeLoadError } from '@/lib/load-error';
import { type ClanGuardSettings, validateGracePeriod } from './helpers';

interface Me {
  can_manage_clans: boolean;
}

export default function ClanGuardSettingsPage() {
  const [settings, setSettings] = useState<ClanGuardSettings | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [gracePeriodInput, setGracePeriodInput] = useState('300');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [globalErr, setGlobalErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const graceId = useId();
  // Set once the form took the server values: a retry after a failed request
  // must not overwrite what the operator has typed since.
  const formInitialised = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const [settingsRes, meRes] = await Promise.all([
        apiResult<ClanGuardSettings>('/api/v1/settings/clan-guard'),
        apiResult<Me>('/api/v1/me'),
      ]);
      let loadErr: string | null = null;
      if (settingsRes.ok) {
        const loaded = settingsRes.data;
        setSettings(loaded);
        if (!formInitialised.current) {
          formInitialised.current = true;
          setEnabled(loaded.enabled);
          setGracePeriodInput(String(loaded.grace_period_seconds));
        }
      } else {
        loadErr = `Не удалось загрузить настройки: ${settingsRes.error.status}`;
      }
      if (meRes.ok) {
        setMe(meRes.data);
      } else {
        loadErr ??= `Не удалось загрузить данные пользователя: ${meRes.error.status}`;
      }
      setGlobalErr(loadErr);
    } catch {
      setGlobalErr('Не удалось загрузить настройки: ошибка сети.');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canManage = me?.can_manage_clans ?? false;

  async function save() {
    if (!settings || !canManage) return;
    const validation = validateGracePeriod(gracePeriodInput);
    if (!validation.ok) {
      setFieldError(validation.error);
      setGlobalErr('Исправьте выделенное поле.');
      return;
    }
    setFieldError(null);
    setGlobalErr(null);
    setSaving(true);
    try {
      const res = await apiResult<ClanGuardSettings>('/api/v1/settings/clan-guard', {
        method: 'PATCH',
        json: { enabled, grace_period_seconds: validation.value },
      });
      if (!res.ok) {
        setGlobalErr(`Ошибка сохранения: ${describeHttpStatus(res.error.status)}`);
        return;
      }
      const fresh = res.data;
      setSettings(fresh);
      setEnabled(fresh.enabled);
      setGracePeriodInput(String(fresh.grace_period_seconds));
      setNotice('Настройки защиты клан-тегов сохранены.');
    } catch (err) {
      setGlobalErr(`Ошибка сети: ${describeLoadError(err)}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Защита клан-тегов"
        subtitle="Механизм предупреждает и кикает игроков, которые носят тег клана с включённой защитой тега, но не состоят в его ростере. Настройки конкретного клана — на его странице."
      />

      {globalErr ? (
        <InlineBanner
          tone="crit"
          title="Не удалось выполнить запрос"
          description={globalErr}
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}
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
          description="Для изменения настроек нужно право «Управление кланами»."
        />
      ) : null}

      {!settings || !me ? (
        <Card>
          <Skeleton variant="block" count={2} label="Загрузка настроек" />
        </Card>
      ) : (
        <>
          <GroupedList
            footnote={`Последнее изменение: ${formatDateOrDash(settings.updated_at, 'ещё не сохранялись')}`}
          >
            <GroupedRow
              label="Механизм защиты клан-тегов"
              description="Глобальный выключатель. Изменение вступает в силу только после нажатия «Сохранить»."
              control={
                <>
                  <Badge tone={settings.enabled ? 'good' : 'neutral'}>
                    {settings.enabled ? 'Механизм активен' : 'Механизм выключен'}
                  </Badge>
                  {enabled !== settings.enabled ? (
                    <Badge tone="warn">Есть несохранённые изменения</Badge>
                  ) : null}
                  <Switch
                    label="Механизм защиты клан-тегов"
                    checked={enabled}
                    disabled={!canManage}
                    onChange={(next) => {
                      setEnabled(next);
                      setNotice(null);
                    }}
                  />
                </>
              }
            />
          </GroupedList>

          <Card padding="none">
            <CardBody>
              <FieldRow
                label="Грейс-период (сек.)"
                htmlFor={graceId}
                hint="Время между предупреждением и киком, если игрок не сменил ник."
                error={fieldError}
              >
                <TextInput
                  id={graceId}
                  type="number"
                  inputMode="numeric"
                  step="1"
                  min={0}
                  max={3600}
                  invalid={fieldError !== null}
                  value={gracePeriodInput}
                  disabled={!canManage}
                  onChange={(e) => {
                    setGracePeriodInput(e.target.value);
                    setFieldError(null);
                    setNotice(null);
                  }}
                />
              </FieldRow>
            </CardBody>
            {canManage ? (
              <CardFooter>
                <Button variant="primary" loading={saving} onClick={() => void save()}>
                  Сохранить
                </Button>
              </CardFooter>
            ) : null}
          </Card>
        </>
      )}
    </PageContainer>
  );
}
