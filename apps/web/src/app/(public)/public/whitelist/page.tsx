'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Button,
  Card,
  CardBody,
  EmptyState,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  Textarea,
  TextInput,
} from '@/components/ui';
import { apiFetch, apiResult, nullOnHttpError } from '@/lib/api';

type PortalState = 'loading' | 'open' | 'closed' | 'error';

/**
 * Ссылка входа — обычный `<a>`: `/api/v1/auth/steam/login` начинает
 * OpenID-обмен и требует полной навигации документа.
 */
const STEAM_LINK_CLASS =
  'inline-flex h-8 items-center justify-center rounded-ctl bg-accent px-3 text-xs font-medium text-bg no-underline transition-colors duration-150 hover:brightness-110 pointer-coarse:h-10 max-sm:h-10 max-sm:w-full';

/**
 * Public whitelist/VIP application portal. Reads the open/closed switch from `/api/v1/public/whitelist/settings` and, when open,
 * lets a Steam-signed-in player submit one pending application via `POST /api/v1/public/whitelist/applications`.
 * The SteamID64 comes from the Steam session (`/api/v1/me`), never typed in, so nobody can apply in someone else's name.
 */
export default function PublicWhitelistPage() {
  const [state, setState] = useState<PortalState>('loading');
  /** The signed-in player's SteamID64; `null` when there is no Steam session. */
  const [steamId64, setSteamId64] = useState<string | null>(null);
  const [body, setBody] = useState('');
  const [contact, setContact] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  const refresh = useCallback(async () => {
    setState('loading');
    try {
      const data = await apiFetch<{ enabled?: unknown } | null>(
        '/api/v1/public/whitelist/settings',
      );
      if (typeof data?.enabled !== 'boolean') {
        setState('error');
        return;
      }
      if (data.enabled) {
        const me = await apiFetch<{ steam_id64: string | null } | null>('/api/v1/me').catch(
          nullOnHttpError,
        );
        setSteamId64(me?.steam_id64 ?? null);
      }
      setState(data.enabled ? 'open' : 'closed');
    } catch {
      setState('error');
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!body.trim()) {
      setError('Опишите заявку.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiResult<void>('/api/v1/public/whitelist/applications', {
        method: 'POST',
        json: {
          body: body.trim(),
          contact: contact.trim() || undefined,
        },
        discardBody: true,
      });
      if (res.ok) {
        setSubmitted(true);
        setBody('');
        setContact('');
        return;
      }
      const status = res.error.status;
      if (status === 404) {
        setState('closed');
        return;
      }
      if (status === 401) {
        setSteamId64(null);
        setError('Сессия истекла — войдите через Steam ещё раз.');
        return;
      }
      if (status === 409) {
        setError(
          'Заявка с этим SteamID64 уже на рассмотрении. Если вы её не подавали, войдите через Steam и отправьте заявку снова.',
        );
        return;
      }
      if (status === 403) {
        setError('SteamID64 не совпадает с аккаунтом Steam, под которым вы вошли.');
        return;
      }
      if (status === 429) {
        setError('Слишком много заявок с этого адреса. Попробуйте позже.');
        return;
      }
      if (status === 400) {
        setError('Проверьте правильность заполнения полей.');
        return;
      }
      setError(`Не удалось отправить заявку: ${res.error.codeOrStatus()}`);
    } catch (err) {
      setError(`Ошибка сети: ${(err as Error).message}`);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Заявка на whitelist / VIP"
        subtitle="Оставьте заявку на добавление в whitelist."
        subtitleDetails="Заявку рассмотрят администраторы."
      />

      {state === 'loading' ? <Skeleton variant="card" label="Проверяем, открыт ли приём" /> : null}

      {state === 'error' ? (
        <InlineBanner
          tone="crit"
          title="Не удалось загрузить портал заявок."
          description="Попробуйте позже."
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {state === 'closed' ? (
        <Card padding="none">
          <EmptyState
            title="Приём заявок сейчас закрыт."
            description="Администрация закрыла набор. Загляните позже — форма появится здесь сама."
          />
        </Card>
      ) : null}

      {state === 'open' && submitted ? (
        <InlineBanner
          tone="good"
          title="Заявка отправлена."
          description="Спасибо! Мы свяжемся с вами после рассмотрения."
        />
      ) : null}

      {state === 'open' && !submitted && steamId64 === null ? (
        <Card padding="none">
          <CardBody>
            <div className="space-y-3">
              {error ? <InlineBanner tone="crit" title={error} /> : null}
              <p className="text-sm">
                Заявку можно подать только от своего Steam-аккаунта: войдите через Steam, чтобы
                подтвердить SteamID64. После входа вернитесь на эту страницу.
              </p>
              <a href="/api/v1/auth/steam/login" className={STEAM_LINK_CLASS}>
                Войти через Steam
              </a>
            </div>
          </CardBody>
        </Card>
      ) : null}

      {state === 'open' && !submitted && steamId64 !== null ? (
        <Card padding="none">
          <CardBody>
            <form onSubmit={submit} className="space-y-4">
              {error ? <InlineBanner tone="crit" title={error} /> : null}

              <FieldRow label="SteamID64 (из входа через Steam)">
                <TextInput value={steamId64} readOnly className="font-mono" />
              </FieldRow>

              <FieldRow label="Сообщение" required>
                <Textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={5}
                  maxLength={2000}
                  placeholder="Расскажите о себе: сколько играете, за что хотите whitelist…"
                />
              </FieldRow>

              <FieldRow label="Контакт (необязательно)">
                <TextInput
                  value={contact}
                  onChange={(e) => setContact(e.target.value)}
                  maxLength={128}
                  placeholder="Discord, Steam-профиль…"
                />
              </FieldRow>

              <p className="text-xs text-ink-3">
                После входа через Steam заявка будет подтверждённой: подать её от вашего имени никто
                не сможет. Войдя, вернитесь на эту страницу.{' '}
                {/* A plain <a>: the login is a full-page redirect to Steam, not a client route. */}
                {/* Ссылка в тексте: поля py-3 с -my-3 дают зону 40px (16 + 24), не раздвигая строки (W10). */}
                <a
                  href="/api/v1/auth/steam/login"
                  className="-my-3 inline-block py-3 text-accent-ink underline"
                >
                  Войти через Steam
                </a>
              </p>

              <Button type="submit" variant="primary" loading={submitting}>
                Отправить заявку
              </Button>
            </form>
          </CardBody>
        </Card>
      ) : null}
    </PageContainer>
  );
}
