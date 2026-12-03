'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { SteamLoginLink } from '@/components/SteamLoginLink';
import { ButtonLink, Card, InlineBanner } from '@/components/ui';
import { t } from '@/i18n/translate';
import { apiSend } from '@/lib/api';
import { consumeReturnTo, rememberReturnTo } from '@/lib/return-to';

export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [steamId, setSteamId] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errorCode = params.get('error');
    setError(errorCode);
    setSteamId(params.get('steam_id64'));
    // `next` comes from the proxy redirect or the 401 handler; only a validated same-origin
    // path is kept (sessionStorage), since the Steam callback always lands on `/`.
    const next = params.get('next');
    if (next) rememberReturnTo(next);
    // A failed logout leaves the session alive; bouncing to the dashboard would hide that.
    if (errorCode === 'logout_failed') return;
    void (async () => {
      try {
        await apiSend('/api/v1/me');
        window.location.href = consumeReturnTo() ?? '/dashboard';
      } catch {
        // Сбой проверки сессии не мешает войти: страница входа остаётся доступной.
      }
    })();
  }, []);

  return (
    // §2.H: карточка по центру экрана, `max-w-sm`, логотип и пояснение, кто может войти.
    <main className="coord-grid flex min-h-screen items-center justify-center bg-bg px-6 py-16 text-ink">
      <div className="w-full max-w-sm space-y-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <span
            aria-hidden="true"
            className="flex size-10 items-center justify-center rounded-md bg-accent font-semibold text-bg"
          >
            S
          </span>
          <h1 className="text-lg font-medium text-ink">{t('login.heading')}</h1>
        </div>

        {/* Не удалось проверить вход — состояние обратимое: можно повторить.
            Отказ в доступе обратимым не является и объявляется критическим. */}
        {error === 'auth_failed' && (
          <InlineBanner tone="warn" title={t('login.error.authFailed')} />
        )}
        {error === 'logout_failed' && (
          <InlineBanner tone="warn" title={t('login.error.logoutFailed')} />
        )}
        {error === 'not_authorized' && (
          <InlineBanner
            tone="crit"
            title={t('login.error.notAuthorized', { steamId: steamId ?? '—' })}
          />
        )}

        <Card>
          <div className="space-y-3">
            <SteamLoginLink>{t('login.steamButton')}</SteamLoginLink>
            <p className="text-center text-xs text-ink-3">
              {t('login.lead')} {t('login.whitelistPrompt')}{' '}
              <Link
                href="/public/whitelist"
                className="text-accent no-underline hover:brightness-110"
              >
                {t('login.whitelistLink')}
              </Link>
              .
            </p>
          </div>
        </Card>

        {/* Первый запуск: бэкенд не сообщает, назначен ли владелец (claim-token отвечает
            одинаковым 404), поэтому путь к настройке виден всегда. */}
        <InlineBanner
          tone="info"
          title="Панель ещё не настроена?"
          description="Владельца назначают один раз — кодом настройки с сервера."
          action={
            <ButtonLink href="/setup" size="sm">
              Назначить владельца
            </ButtonLink>
          }
        />
      </div>
    </main>
  );
}
