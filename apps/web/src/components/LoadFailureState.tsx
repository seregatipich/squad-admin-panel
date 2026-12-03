'use client';

import { Button, EmptyState, InlineBanner } from '@/components/ui';
import { LockIcon, ShieldIcon } from '@/components/ui/icons';
import type { LoadFailure } from '@/lib/data/access';
import { navigateDocument } from '@/lib/document-navigation';
import { backendErrorText } from '@/lib/error-texts';
import { rememberReturnTo } from '@/lib/return-to';

const STEAM_LOGIN_PATH = '/api/v1/auth/steam/login';

/** Russian wording of a backend 400 code the list filters can provoke. */
const INVALID_TEXT: Readonly<Record<string, string>> = {
  date_range_too_long: 'Период длиннее 366 дней. Сократите его.',
  invalid_date_range: 'Начало периода позже конца.',
  invalid_date: 'Дата вне допустимого диапазона (2020–2100).',
  invalid_cursor: 'Список устарел. Загрузите его заново.',
  invalid_event_type: 'Неизвестный тип события в фильтре.',
};

function loginAgain(): void {
  rememberReturnTo(`${window.location.pathname}${window.location.search}`);
  navigateDocument(STEAM_LOGIN_PATH);
}

/**
 * What a list shows instead of its rows when the read failed. Forbidden and
 * re-auth get their own calm state (lock, one explanation, at most one action);
 * an outage stays the red banner with «Повторить» and the request id.
 */
export function LoadFailureState({
  failure,
  subject,
  onRetry,
}: {
  failure: LoadFailure;
  /** What the list holds, in the accusative: «чат», «журнал событий», «список игроков». */
  subject: string;
  onRetry: () => void;
}) {
  switch (failure.kind) {
    case 'forbidden':
      return (
        <EmptyState
          icon={<LockIcon />}
          title="Нет доступа"
          description={`Чтобы видеть ${subject}, нужно право ${failure.permission ?? 'на этот раздел'}. Его выдаёт старший администратор или владелец.`}
        />
      );
    case 'reauth':
      return (
        <EmptyState
          icon={<ShieldIcon />}
          title="Подтвердите вход"
          description="Раздел требует входа через Steam не старше 15 минут. После входа вы вернётесь сюда."
          action={<Button onClick={loginAgain}>Войти через Steam</Button>}
        />
      );
    case 'unauthenticated':
      return (
        <EmptyState
          icon={<LockIcon />}
          title="Сессия закончилась"
          description="Войдите снова, чтобы продолжить."
          action={<Button onClick={loginAgain}>Войти через Steam</Button>}
        />
      );
    case 'invalid':
      return (
        <InlineBanner
          tone="warn"
          title="Фильтр не принят"
          description={INVALID_TEXT[failure.code] ?? backendErrorText(failure.code)}
          action={
            <Button size="sm" onClick={onRetry}>
              Повторить
            </Button>
          }
        />
      );
    case 'error':
      return (
        <InlineBanner
          tone="crit"
          title={`Не удалось загрузить ${subject}`}
          description={failure.message}
          code={failure.requestId ? `запрос ${failure.requestId}` : undefined}
          action={
            <Button size="sm" onClick={onRetry}>
              Повторить
            </Button>
          }
        />
      );
    default: {
      const exhaustive: never = failure;
      return exhaustive;
    }
  }
}
