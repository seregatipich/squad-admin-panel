'use client';
import { useCallback, useEffect, useState } from 'react';
import { SteamLoginLink } from '@/components/SteamLoginLink';
import {
  Button,
  Card,
  CardBody,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  TextInput,
} from '@/components/ui';
import { apiFetch, apiResult } from '@/lib/api';

interface SetupStatus {
  setup_completed: boolean;
  first_owner_claimed: boolean;
}

const SETUP_TOKEN_ERRORS: Record<number, string> = {
  403: 'Неверный код настройки.',
  429: 'Слишком много попыток. Повторите через минуту.',
  503: 'На сервере не задан PANEL_SETUP_TOKEN. Задайте его в .env и перезапустите API либо создайте сессию владельца командой mint:owner-session.',
};

export default function SetupPage() {
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [orgName, setOrgName] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [tokenAccepted, setTokenAccepted] = useState(false);
  const [tokenErr, setTokenErr] = useState<string | null>(() =>
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('error') === 'setup_token_required'
      ? 'Вход через Steam без кода настройки не делает вас владельцем. Введите код ещё раз.'
      : null,
  );
  const [busy, setBusy] = useState(false);
  /* Две разные ошибки и два разных выхода из них: статус перечитывают кнопкой
     «Повторить», а неудачную отправку — самой кнопкой «Завершить настройку». */
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [submitErr, setSubmitErr] = useState<string | null>(null);

  const loadStatus = useCallback(() => {
    setStatusErr(null);
    apiFetch<SetupStatus>('/api/v1/setup/status')
      .then((s) => {
        if (s.setup_completed) {
          window.location.href = '/';
          return;
        }
        setStatus(s);
      })
      .catch(() => setStatusErr('Не удалось загрузить статус.'));
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  async function submitSetupToken() {
    if (!setupToken) return;
    setBusy(true);
    setTokenErr(null);
    try {
      const r = await apiResult<void>('/api/v1/setup/claim-token', {
        method: 'POST',
        json: { token: setupToken },
        discardBody: true,
      });
      if (!r.ok) {
        if (r.error.status === 410) {
          window.location.reload();
          return;
        }
        setTokenErr(SETUP_TOKEN_ERRORS[r.error.status] ?? `HTTP ${r.error.status}`);
        return;
      }
      setSetupToken('');
      setTokenAccepted(true);
    } catch (e) {
      setTokenErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function complete() {
    if (!orgName.trim()) return;
    setBusy(true);
    setSubmitErr(null);
    try {
      const r = await apiResult<void>('/api/v1/setup/complete', {
        method: 'POST',
        json: { organization_name: orgName.trim() },
        discardBody: true,
      });
      if (!r.ok) {
        if (r.error.status === 410) {
          window.location.href = '/';
          return;
        }
        if (r.error.status === 401) {
          window.location.href = '/login';
          return;
        }
        const body = r.error.jsonBody<{ error?: string } | null>();
        throw new Error(body?.error ?? `HTTP ${r.error.status}`);
      }
      window.location.href = '/';
    } catch (e) {
      setSubmitErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const statusBanner = statusErr ? (
    <InlineBanner
      tone="crit"
      title={statusErr}
      action={
        <Button size="sm" onClick={loadStatus}>
          Повторить
        </Button>
      }
    />
  ) : null;

  if (!status && !statusErr) {
    return (
      <main className="min-h-screen bg-bg px-6 py-16 text-ink">
        <PageContainer width="form">
          <PageHeader title="Настройка панели" />
          <Skeleton variant="card" label="Проверяем состояние панели" />
        </PageContainer>
      </main>
    );
  }

  if (!status?.first_owner_claimed) {
    return (
      <main className="min-h-screen bg-bg px-6 py-16 text-ink">
        <PageContainer width="form">
          <PageHeader
            title="Настройка панели"
            subtitle="Введите код настройки (PANEL_SETUP_TOKEN из .env панели), затем войдите через Steam: этот аккаунт станет Owner."
          />
          {statusBanner}
          {tokenErr ? <InlineBanner tone="crit" title={tokenErr} /> : null}
          <Card padding="none">
            <CardBody className="space-y-4">
              {tokenAccepted ? (
                <SteamLoginLink>Войти через Steam</SteamLoginLink>
              ) : (
                <>
                  <FieldRow label="Код настройки" required>
                    <TextInput
                      type="password"
                      autoComplete="off"
                      value={setupToken}
                      onChange={(e) => setSetupToken(e.target.value)}
                      maxLength={256}
                    />
                  </FieldRow>
                  <Button
                    variant="primary"
                    fullWidth
                    onClick={submitSetupToken}
                    disabled={!setupToken}
                    loading={busy}
                  >
                    Подтвердить код
                  </Button>
                </>
              )}
            </CardBody>
          </Card>
        </PageContainer>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-bg px-6 py-16 text-ink">
      <PageContainer width="form">
        <PageHeader
          title="Настройка панели"
          subtitle="Укажите название вашего сообщества или организации."
        />
        {statusBanner}
        {submitErr ? <InlineBanner tone="crit" title={submitErr} /> : null}

        <Card padding="none">
          <CardBody className="space-y-4">
            <FieldRow label="Название организации" required>
              <TextInput
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                placeholder="Мой Squad-сервер"
                maxLength={100}
              />
            </FieldRow>
            <Button
              variant="primary"
              fullWidth
              onClick={complete}
              disabled={!orgName.trim()}
              loading={busy}
            >
              Завершить настройку
            </Button>
          </CardBody>
        </Card>
      </PageContainer>
    </main>
  );
}
