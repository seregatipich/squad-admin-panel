'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertDialog,
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  FieldRow,
  InlineBanner,
  PageHeader,
  Switch,
  TextInput,
} from '@/components/ui';
import { apiFetch, apiSend } from '@/lib/api';
import { describeKnownError } from '@/lib/api-error-text';
import { useLatestRequest } from '@/lib/use-latest-request';

interface GeoipSettings {
  account_id: string | null;
  license_key_configured: boolean;
  license_key_mask: string | null;
  enabled: boolean;
  db_present: boolean;
  last_refreshed_at: string | null;
  updated_at: string | null;
}

type Banner = { kind: 'ok' | 'err'; text: string } | null;

/** Russian text for the machine codes the GeoIP settings API answers with. */
const GEOIP_ERROR_TEXT: Record<string, string> = {
  forbidden: 'Недостаточно прав.',
  unauthenticated: 'Сессия истекла, войдите заново.',
};

export default function GeoipIntegrationPage() {
  const [settings, setSettings] = useState<GeoipSettings | null>(null);
  const [accountId, setAccountId] = useState('');
  const [licenseKey, setLicenseKey] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [banner, setBanner] = useState<Banner>(null);
  const [err, setErr] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);

  // `keepForm` re-reads the status without touching the inputs, so a retry
  // never overwrites what the operator typed.
  const startRequest = useLatestRequest();
  const reload = useCallback(
    async ({ keepForm = false }: { keepForm?: boolean } = {}) => {
      const request = startRequest();
      try {
        const data = await apiFetch<GeoipSettings>('/api/v1/integrations/geoip', request);
        if (request.signal.aborted) return;
        setSettings(data);
        if (!keepForm) {
          setAccountId(data.account_id ?? '');
          setEnabled(data.enabled);
        }
        setErr(null);
      } catch (e) {
        if (request.signal.aborted) return;
        setErr(describeKnownError(e, GEOIP_ERROR_TEXT));
      }
    },
    [startRequest],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  async function save() {
    setSaving(true);
    setBanner(null);
    try {
      const payload: Record<string, unknown> = { account_id: accountId.trim() || null, enabled };
      if (licenseKey.trim().length > 0) payload.license_key = licenseKey.trim();
      await apiSend('/api/v1/integrations/geoip', { method: 'PUT', json: payload });
      setLicenseKey('');
      await reload();
      setBanner({ kind: 'ok', text: 'Сохранено.' });
    } catch (e) {
      setBanner({ kind: 'err', text: describeKnownError(e, GEOIP_ERROR_TEXT) });
    } finally {
      setSaving(false);
    }
  }

  async function clearKey() {
    setSaving(true);
    setBanner(null);
    try {
      await apiSend('/api/v1/integrations/geoip', {
        method: 'PUT',
        json: { license_key: null, enabled: false },
      });
      setLicenseKey('');
      await reload();
      setBanner({ kind: 'ok', text: 'Ключ удалён.' });
    } catch (e) {
      setBanner({ kind: 'err', text: describeKnownError(e, GEOIP_ERROR_TEXT) });
    } finally {
      setSaving(false);
      setClearing(false);
    }
  }

  return (
    <>
      <PageHeader
        title="GeoIP (MaxMind)"
        subtitle="Account ID и лицензионный ключ от MaxMind для базы GeoLite2-City. Ключ хранится в зашифрованном виде. Пока база не загружена, IP сохраняется, но страна и город по нему не определяются."
        // Состояние — мета-строкой под заголовком, а не отдельной карточкой с бейджами, которые
        // повторяли янтарное предупреждение (§2.G): «Ключ настроен · база не загружена · обновлено …».
        meta={
          settings ? (
            <>
              <span>{settings.license_key_configured ? 'Ключ настроен' : 'Ключ не настроен'}</span>
              <span aria-hidden="true">·</span>
              <span>{settings.db_present ? 'база загружена' : 'база не загружена'}</span>
              {settings.last_refreshed_at ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    обновлено{' '}
                    {new Date(settings.last_refreshed_at).toLocaleString('ru-RU', {
                      day: '2-digit',
                      month: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </>
              ) : null}
            </>
          ) : undefined
        }
      />

      {settings && !settings.db_present ? (
        <InlineBanner
          tone="warn"
          title="База GeoLite2-City не загружена"
          description="Панель пока не скачивает базу автоматически: сохранённый ключ не используется, страна и город по IP не определяются."
        />
      ) : null}

      {err ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить настройки GeoIP"
          description={err}
          action={
            <Button size="sm" onClick={() => void reload({ keepForm: settings !== null })}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {banner ? (
        <InlineBanner tone={banner.kind === 'ok' ? 'good' : 'crit'} title={banner.text} />
      ) : null}

      <Card padding="none">
        <CardHeader
          title="Доступ к MaxMind"
          description="Названия полей совпадают с личным кабинетом MaxMind, чтобы значения не пришлось искать по описанию."
        />
        <CardBody className="space-y-4">
          <FieldRow label="Account ID" hint="Идентификатор аккаунта из личного кабинета MaxMind.">
            <TextInput
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              placeholder="123456"
            />
          </FieldRow>

          <FieldRow
            label="Лицензионный ключ"
            hint="Лицензионный ключ из личного кабинета MaxMind. Оставьте поле пустым, чтобы сохранить текущий."
          >
            <TextInput
              type="password"
              className="font-mono"
              value={licenseKey}
              onChange={(e) => setLicenseKey(e.target.value)}
              placeholder={
                settings?.license_key_configured ? (settings.license_key_mask ?? '') : 'lic-key'
              }
            />
          </FieldRow>

          {/* Вкл./выкл. — Switch, как в Discord (ревью П6 W12). */}
          <div className="flex items-center gap-2">
            <Switch label="Включить GeoIP-резолвинг" checked={enabled} onChange={setEnabled} />
            <span aria-hidden="true" className="text-sm text-ink">
              Включить GeoIP-резолвинг
            </span>
          </div>
        </CardBody>
        <CardFooter>
          {settings?.license_key_configured ? (
            <Button variant="secondary" disabled={saving} onClick={() => setClearing(true)}>
              Удалить ключ
            </Button>
          ) : null}
          <Button
            variant="primary"
            loading={saving}
            disabled={saving || !settings}
            onClick={() => void save()}
          >
            Сохранить
          </Button>
        </CardFooter>
      </Card>

      <AlertDialog
        open={clearing}
        onClose={() => setClearing(false)}
        title="Удалить ключ MaxMind"
        body="Ключ будет стёрт, а GeoIP-резолвинг выключен: страна и город по IP определяться перестанут. Чтобы вернуть их, ключ придётся ввести заново."
        confirmLabel="Удалить ключ"
        busy={saving}
        onConfirm={() => void clearKey()}
      />
    </>
  );
}
