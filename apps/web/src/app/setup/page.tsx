'use client';

import { type FormEvent, useEffect, useId, useState } from 'react';
import { SteamLoginLink } from '@/components/SteamLoginLink';
import { Button, Card, CardBody, FieldRow, InlineBanner, TextInput } from '@/components/ui';
import { browserApiClient } from '@/lib/browser-api';
import { navigateDocument } from '@/lib/document-navigation';
import { type ClaimOutcome, claimSetupToken } from '@/lib/setup-claim';

/** Address that starts the Steam login; after the claim it makes this account Owner. */
const STEAM_LOGIN_PATH = '/api/v1/auth/steam/login';

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'submitting' }
  | { readonly kind: 'done'; readonly outcome: ClaimOutcome };

function OutcomeBanner({ outcome }: { outcome: ClaimOutcome }) {
  switch (outcome.kind) {
    case 'accepted':
      return null;
    case 'rejected':
      return (
        <InlineBanner
          tone="crit"
          title="Код не подошёл, или владелец уже назначен"
          description="Проверьте PANEL_SETUP_TOKEN в .env бэкенда. Если владелец уже есть, войдите через Steam на странице входа."
          action={
            <a href="/login" className="text-xs text-accent no-underline hover:brightness-110">
              Ко входу
            </a>
          }
        />
      );
    case 'rate_limited':
      return (
        <InlineBanner
          tone="warn"
          title="Слишком много попыток"
          description="Подождите минуту и попробуйте снова."
        />
      );
    case 'network':
      return (
        <InlineBanner
          tone="warn"
          title="Сервер панели не ответил"
          description="Проверьте соединение и попробуйте ещё раз."
        />
      );
    case 'failed':
      return (
        <InlineBanner
          tone="crit"
          title="Не удалось проверить код"
          description={`Ответ сервера: HTTP ${outcome.status}. Попробуйте ещё раз.`}
        />
      );
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

/**
 * First run: the operator presents `PANEL_SETUP_TOKEN` (`POST /setup/claim-token`),
 * the backend sets a one-time claim cookie for 10 minutes, and the next Steam
 * login becomes `Owner`. The token lives only in component state and the POST
 * body: it is never logged, never put into a URL, and the field is cleared once
 * accepted.
 */
export default function SetupPage() {
  const tokenHint = useId();
  const [token, setToken] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  // Until hydration a native submit would send the form itself; keep it inert.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const accepted = phase.kind === 'done' && phase.outcome.kind === 'accepted';
  useEffect(() => {
    if (accepted) navigateDocument(STEAM_LOGIN_PATH);
  }, [accepted]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = token.trim();
    if (!value || phase.kind === 'submitting') return;
    setPhase({ kind: 'submitting' });
    const outcome = await claimSetupToken(browserApiClient(), value);
    if (outcome.kind === 'accepted') setToken('');
    setPhase({ kind: 'done', outcome });
  }

  const submitting = phase.kind === 'submitting';
  const rejected = phase.kind === 'done' && phase.outcome.kind === 'rejected';

  return (
    <main className="coord-grid flex min-h-screen items-center justify-center bg-bg px-6 py-16 text-ink">
      <div className="w-full max-w-sm space-y-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <span
            aria-hidden="true"
            className="flex size-10 items-center justify-center rounded-md bg-accent font-semibold text-bg"
          >
            S
          </span>
          <h1 className="text-lg font-medium text-ink">Настройка панели</h1>
          <p className="text-xs text-ink-3">
            Назначьте владельца: введите код настройки, затем войдите через Steam. Этот
            Steam-аккаунт станет Owner.
          </p>
        </div>

        <ol className="flex items-center justify-center gap-2 text-xs" aria-label="Шаги настройки">
          <li
            className={accepted ? 'text-ink-3' : 'font-medium text-ink'}
            aria-current={accepted ? undefined : 'step'}
          >
            1. Код настройки
          </li>
          <li aria-hidden="true" className="text-ink-3">
            →
          </li>
          <li
            className={accepted ? 'font-medium text-ink' : 'text-ink-3'}
            aria-current={accepted ? 'step' : undefined}
          >
            2. Вход через Steam
          </li>
        </ol>

        {phase.kind === 'done' ? <OutcomeBanner outcome={phase.outcome} /> : null}

        <Card padding="none">
          <CardBody className="space-y-4">
            {accepted ? (
              <output className="block space-y-3">
                <InlineBanner
                  tone="good"
                  title="Код принят"
                  description="Переходим ко входу через Steam. Код действует 10 минут."
                />
                <SteamLoginLink>Войти через Steam</SteamLoginLink>
              </output>
            ) : (
              <form method="post" onSubmit={submit} className="space-y-4" noValidate>
                <FieldRow
                  label="Код настройки"
                  required
                  hint={<span id={tokenHint}>Значение PANEL_SETUP_TOKEN из .env бэкенда.</span>}
                  error={rejected ? 'Код не подошёл' : undefined}
                >
                  <TextInput
                    name="token"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    aria-describedby={tokenHint}
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    maxLength={256}
                    disabled={!ready || submitting}
                  />
                </FieldRow>
                <Button
                  type="submit"
                  variant="primary"
                  fullWidth
                  disabled={!ready || !token.trim()}
                  loading={submitting}
                >
                  Подтвердить код
                </Button>
              </form>
            )}
          </CardBody>
        </Card>
      </div>
    </main>
  );
}
