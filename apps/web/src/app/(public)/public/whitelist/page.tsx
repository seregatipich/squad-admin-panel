'use client';

import { useState } from 'react';
import {
  Button,
  Card,
  CardBody,
  FieldRow,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  Textarea,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { applyForWhitelist, WHITELIST_MESSAGE_MAX } from '@/lib/data/whitelist';
import { navigateDocument } from '@/lib/document-navigation';
import { describeLoadError } from '@/lib/load-error';
import { loadMe } from '@/lib/load-me';
import { rememberReturnTo } from '@/lib/return-to';
import type { Me } from '@/lib/session-model';
import { usePolledResource } from '@/lib/use-polled-resource';
import { type ApplyFailure, classifyApplyFailure } from './apply-model';

const STEAM_LOGIN_PATH = '/api/v1/auth/steam/login';
const PAGE_PATH = '/public/whitelist';

/** The session's player, `null` without a session (`401`/`403`); other failures throw. */
async function loadPlayer(signal: AbortSignal): Promise<Me | null> {
  try {
    return await loadMe({ signal });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

function signInWithSteam(): void {
  rememberReturnTo(PAGE_PATH);
  navigateDocument(STEAM_LOGIN_PATH);
}

/**
 * `/public/whitelist` — a player's own whitelist application, `POST /whitelist`. The backend takes
 * the player from the Steam session, so there is nothing to type but an optional message; the
 * request is global (there is no public server list to pick from). Staff decide it in
 * `/settings/whitelist`. garnison-backend keeps no open/closed switch and no contact field.
 */
export default function PublicWhitelistPage() {
  const me = usePolledResource('public-whitelist:me', loadPlayer);
  const [expired, setExpired] = useState(false);

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Заявка в whitelist"
        subtitle="Whitelist даёт доступ на серверы, где он включён. Заявку рассматривают администраторы."
      />
      {me.loading ? (
        <Skeleton variant="card" label="Проверяем вход через Steam" />
      ) : me.data === undefined ? (
        <InlineBanner
          tone="crit"
          title="Не удалось проверить вход."
          description={describeLoadError(me.error)}
          action={
            <Button size="sm" onClick={() => void me.refresh()}>
              Повторить
            </Button>
          }
        />
      ) : me.data === null ? (
        <SignInCard expired={expired} />
      ) : (
        <ApplyForm
          player={me.data}
          onSignedOut={() => {
            setExpired(true);
            me.setData(null);
          }}
        />
      )}
    </PageContainer>
  );
}

function SignInCard({ expired }: { expired: boolean }) {
  return (
    <Card padding="none">
      <CardBody>
        <div className="space-y-3">
          {expired ? <InlineBanner tone="warn" title="Сессия истекла — войдите ещё раз." /> : null}
          <p className="text-sm">
            Заявку подают от своего Steam-аккаунта: войдите через Steam, и панель сама узнает ваш
            SteamID. Подать заявку от чужого имени нельзя.
          </p>
          <Button variant="primary" onClick={signInWithSteam}>
            Войти через Steam
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}

type FormStatus =
  | { readonly kind: 'editing'; readonly failure: ApplyFailure | null }
  | { readonly kind: 'submitting' }
  | { readonly kind: 'sent' };

function ApplyForm({ player, onSignedOut }: { player: Me; onSignedOut: () => void }) {
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<FormStatus>({ kind: 'editing', failure: null });

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus({ kind: 'submitting' });
    try {
      await applyForWhitelist({ message: message.trim() || null });
      setStatus({ kind: 'sent' });
    } catch (thrown) {
      const failure = classifyApplyFailure(thrown);
      if (failure.kind === 'signed-out') {
        onSignedOut();
        return;
      }
      setStatus({ kind: 'editing', failure });
    }
  }

  if (status.kind === 'sent') {
    return (
      <InlineBanner
        tone="good"
        title="Заявка отправлена."
        description="Администраторы рассмотрят её в панели. Когда заявку одобрят, whitelist заработает на серверах сам — повторно подавать не нужно."
      />
    );
  }
  const failure = status.kind === 'editing' ? status.failure : null;
  if (failure?.kind === 'settled') {
    return (
      <InlineBanner
        tone="info"
        title={
          failure.code === 'already_whitelisted'
            ? 'Вы уже в whitelist.'
            : 'Ваша заявка уже ждёт решения.'
        }
        description={
          failure.code === 'already_whitelisted'
            ? 'Новая заявка не нужна.'
            : 'Новую заявку можно подать, когда по этой примут решение.'
        }
      />
    );
  }
  const submitting = status.kind === 'submitting';

  return (
    <Card padding="none">
      <CardBody>
        <form onSubmit={submit} className="space-y-4">
          {failure?.kind === 'rate-limited' ? (
            <InlineBanner
              tone="warn"
              title="Слишком много попыток."
              description="Заявку можно отправлять не чаще 5 раз в час. Попробуйте позже — текст сообщения сохранён."
            />
          ) : failure?.kind === 'error' ? (
            <InlineBanner tone="crit" title={failure.message} />
          ) : null}
          <p className="text-sm">
            Вы вошли как <span className="font-medium">{player.canonical_name}</span>
            {player.steam_id64 ? (
              <>
                {' '}
                (SteamID <span className="font-mono">{player.steam_id64}</span>)
              </>
            ) : null}
            . Заявка общая — на все серверы.
          </p>
          <FieldRow
            label="Сообщение (необязательно)"
            hint={`${message.length}/${WHITELIST_MESSAGE_MAX}`}
          >
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={5}
              maxLength={WHITELIST_MESSAGE_MAX}
              disabled={submitting}
              placeholder="Расскажите о себе: сколько играете, в каком клане, кто может поручиться…"
            />
          </FieldRow>
          <Button type="submit" variant="primary" loading={submitting}>
            Отправить заявку
          </Button>
        </form>
      </CardBody>
    </Card>
  );
}
