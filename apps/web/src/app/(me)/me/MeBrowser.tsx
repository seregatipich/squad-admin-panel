'use client';

import { useCallback, useEffect, useState } from 'react';

import {
  Button,
  InlineBanner,
  PageContainer,
  PageHeader,
  Skeleton,
  StatTile,
} from '@/components/ui';
import { ApiError, apiResult } from '@/lib/api';
import { formatDateTimeRu } from '@/lib/format';
import { describeLoadError } from '@/lib/load-error';
import { daysUntil, errorMessage, type MeRole } from './me-vip';

/**
 * Text for a caught failure: an API answer is shown as the Russian text of its
 * error code, while a rejected `fetch` (a `TypeError` such as `Failed to fetch`)
 * carries no Russian text of its own.
 */
function failureText(err: unknown): string {
  if (err instanceof ApiError) {
    return errorMessage(err.jsonBody<{ error?: string } | null>()?.error);
  }
  return err instanceof Error && !(err instanceof TypeError) ? err.message : describeLoadError(err);
}

/** The status line under the role tile: until when the role holds, or that it is permanent. */
function roleHint(role: MeRole): string {
  if (!role.role_id) return 'Роль сейчас не назначена.';
  if (!role.role_expires_at) return 'Роль выдана бессрочно.';
  return `Действует до ${formatDateTimeRu(role.role_expires_at)} (осталось ${daysUntil(role.role_expires_at)} дн.)`;
}

/**
 * Self-service page for a logged-in player: their own role and when it runs out, read from
 * `GET /api/v1/me/role`, which takes no player id (the subject is the session's own player), so
 * the page cannot show anybody else's data. Reachable without panel access, hence it reuses no
 * `(dashboard)` section.
 */
export function MeBrowser({ displayName }: { displayName: string }) {
  const [role, setRole] = useState<MeRole | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiResult<MeRole>('/api/v1/me/role');
      if (!res.ok) throw res.error;
      setRole(res.data);
    } catch (err) {
      setError(failureText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <PageContainer width="reading">
      <PageHeader title="Мой VIP" subtitle={displayName} />

      {error ? (
        <InlineBanner
          tone="crit"
          title={error}
          action={
            <Button size="sm" onClick={() => void load()} disabled={loading}>
              Повторить
            </Button>
          }
        />
      ) : null}

      {loading && role === null ? (
        <Skeleton variant="card" label="Загружаем данные вашей роли" />
      ) : role ? (
        <StatTile label="Роль" value={role.role_name ?? 'Нет'} hint={roleHint(role)} />
      ) : null}
    </PageContainer>
  );
}
